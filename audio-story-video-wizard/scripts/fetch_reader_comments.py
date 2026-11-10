#!/usr/bin/env python3
"""fetch_reader_comments.py — 豆瓣图书短评采集（仅 ep049 及更早旧集工具）。

2026-11-10 起新集不采读者评论：内容模型是「书中原句 + 连排」，本脚本不参与新集生产。


用途:抓一本书的热门短评(读者带着什么处境来读),给写作包做 READER_VOICE 素材。
与 WRITING_PACK_HOTLINES(书里哪句好)互补:本脚本收的是"读者说自己的那部分"。

用法:
    python3 fetch_reader_comments.py 围城                 # 按书名自动查 id,抓 3 页
    python3 fetch_reader_comments.py 围城 --pages 5       # 抓 5 页(每页 20 条)
    python3 fetch_reader_comments.py 围城 --min-chars 80  # 只保留 ≥80 字的
    python3 fetch_reader_comments.py --id 1008145         # 直接指定豆瓣 subject id

输出:脚本运行目录下 READER_VOICE_raw.md(按有用数排序,带星数/字数)。

判据约定(筛选分两级,机器只做粗筛):
  粗筛(脚本):字数下限 --min-chars(默认 60),丢一句话标签式的短评。
  细筛(人工):只留"读者说自己的处境/场景",丢掉书评腔
              (打分、推荐、比较版本优劣——"四星半""不如xx""后半部松散"这类)。

  🔴 细筛两条硬规矩(2026-10-08 ep009 踩出来的,别违反):
    1. **保留 ≥6 条**。首跑把 21 条砍到 3 条,导致稿子里只塞进一句读者素材,
       被判"说了很多只加一句"。宁可多留几条让写手挑。
    2. **别只按赞数挑头部**。判据是"句子里有没有'我们/我这辈子/我读的时候'"——
       有就是处境,要留,哪怕它看着像在讲道理(ep009 全库最高赞 1301 那条就是这种,
       首跑误判成书评腔丢了)。赞数低的短句(十几字)反而最好塞进字数预算。

  进稿写法(2026-10-08 用户裁决):
    **不带归属语**("有人读完写道""还有人写"一律不要),化进旁白当讲书人自己的感慨说。
    化的时候:繁体转简体、称谓统一、删掉纯讲道理的部分,再进稿。
    `glm script` 会自动拦归属语并判 error —— 别跟机检对着写。

反爬:带 UA + Referer,页间 sleep 2s;无登录态一般可翻 3~5 页,翻不动自动停。
"""
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36")
HEADERS = {"User-Agent": UA, "Referer": "https://book.douban.com/"}


def http_get(url: str) -> str:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read().decode("utf-8", "ignore")


def search_subject(name: str):
    """书名 -> (id, title, author, year),只取图书类型。"""
    url = "https://book.douban.com/j/subject_suggest?q=" + urllib.parse.quote(name)
    data = json.loads(http_get(url))
    for it in data:
        if it.get("type") == "b":
            return it["id"], it["title"], it.get("author_name", ""), it.get("year", "")
    return None


def parse_comments(page_html: str):
    items = re.findall(r'<li class="comment-item".*?</li>', page_html, re.S)
    out = []
    for it in items:
        vote = re.search(r'vote-count">(\d+)', it)
        text = re.search(r'<span class="short">(.*?)</span>', it, re.S)
        star = re.search(r'class="user-stars allstar(\d+)', it)
        if not text:
            continue
        txt = html.unescape(re.sub(r"<[^>]+>", "", text.group(1))).strip()
        out.append({
            "votes": int(vote.group(1)) if vote else 0,
            "stars": (int(star.group(1)) // 10) if star else 0,
            "chars": len(txt),
            "text": txt,
        })
    return out


def fetch_comments(subject_id: str, pages: int):
    all_c = []
    for p in range(pages):
        start = p * 20
        url = (f"https://book.douban.com/subject/{subject_id}/comments/"
               f"?start={start}&limit=20&status=P&sort=new_score")
        try:
            s = http_get(url)
        except Exception as e:
            print(f"[warn] 第 {p+1} 页抓取失败({e}),停止翻页", file=sys.stderr)
            break
        got = parse_comments(s)
        if not got:
            print(f"[info] 第 {p+1} 页无数据(未登录态翻页上限),已抓 {p} 页", file=sys.stderr)
            break
        all_c.extend(got)
        print(f"[info] 第 {p+1} 页:{len(got)} 条,累计 {len(all_c)} 条", file=sys.stderr)
        time.sleep(2)
    return all_c


BOOKISH = re.compile(
    r"(推荐|四星|三星|五星|不如|译本|版本|装帧|再版|重版|豆瓣|短评|打分|刷分|书评)")

# 书评腔打分:评分语言一眼识别,给人工细筛做参考标记,不自动删
def is_reviewish(text: str) -> bool:
    return bool(BOOKISH.search(text[:60]))


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        sys.exit(1)
    pages, min_chars, subject = 3, 60, None
    name = None
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--pages":
            pages = int(args[i + 1]); i += 2
        elif a == "--min-chars":
            min_chars = int(args[i + 1]); i += 2
        elif a == "--id":
            subject = args[i + 1]; i += 2
        else:
            name = a; i += 1

    if subject is None:
        found = search_subject(name)
        if not found:
            print(f"[error] 豆瓣搜不到书:{name}", file=sys.stderr)
            sys.exit(2)
        subject, title, author, year = found
        print(f"[info] 命中:{title} / {author} / {year}年 / subject {subject}", file=sys.stderr)
    else:
        title = name or f"subject-{subject}"
        author = ""

    comments = fetch_comments(subject, pages)
    kept = [c for c in comments if c["chars"] >= min_chars]
    kept.sort(key=lambda c: (-c["votes"], -c["chars"]))
    for c in kept:
        c["reviewish"] = is_reviewish(c["text"])

    out_name = "READER_VOICE_raw.md"
    with open(out_name, "w", encoding="utf-8") as f:
        f.write(f"# READER_VOICE_raw — {title}(豆瓣短评粗筛稿)\n\n")
        f.write(f"- 来源:book.douban.com/subject/{subject}/comments(热门序,未登录态)\n")
        f.write(f"- 抓取 {len(comments)} 条,粗筛(≥{min_chars} 字)后 {len(kept)} 条,按有用数排序\n")
        f.write(f"- ⚠️标记[书评腔]=疑似打分/评版本,细筛时优先丢;只留「读者说自己的处境」\n")
        f.write(f"- 🔴 细筛**保留 ≥6 条**;判据是句中有没有「我们/我这辈子/我读的时候」,"
                f"不只看赞数(首跑只留 3 条,把最高赞那条丢了)\n")
        f.write(f"- 🔴 进稿**不带归属语**(不要写「有人读完写道」「还有人写」),"
                f"当讲书人自己的感慨说;`glm script` 会拦\n\n")
        for n, c in enumerate(kept, 1):
            flag = " [书评腔?]" if c["reviewish"] else ""
            f.write(f"## {n}. 有用 {c['votes']} · {c['stars']}星 · {c['chars']} 字{flag}\n\n")
            f.write(c["text"] + "\n\n")
    print(f"[done] {out_name}:粗筛 {len(kept)}/{len(comments)} 条 → {out_name}", file=sys.stderr)


if __name__ == "__main__":
    main()
