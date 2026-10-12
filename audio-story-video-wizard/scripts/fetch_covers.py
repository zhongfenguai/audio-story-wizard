#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""真实书封抓取（豆瓣）—— 与「AI 意境书封」并列的第二条封面路线。

背景（2026-10-04 ep005 实做）：
  用户问「封面为什么不是书的真实封面」。技术上可行，但豆瓣这个源有三层坑，
  每一层都踩过，所以固化成脚本：

  1. **同一本书多个版本，尺寸差异极大**（108~1080 宽）。
     必须逐版探测、挑最大的那版 —— 小的（356x500）铺满 720 会明显糊。
     大图 typically 1080 宽，缩到 720 是**缩小**，不糊。
  2. **大图几乎都带腰封/宣传语**（"畅销百万册…"），直接铺满 → 画面全是字。
     要按版本裁掉腰封，但**裁切参数没有通用规律**：书封本体有的是竖版
     （《一句顶一万句》整张纯封面, 1080x1553，几乎不用裁），有的是方形
     （《尘埃落定》1080x1080，书名竖排在最右，铺满 3:4 必切书名 → 只能换书）。
     所以 build 要逐张传裁切框，且**必须抽帧目视复核**。
  3. **搜索词要带作者**，否则抓到同名书：搜「人生 路遥」拿到的是《人生路遥》
     （海波写的传记），不是路遥的《人生》。

用法：
  # 1. 探测候选版本，看哪版图最大（这一步决定后面能不能用）
  python fetch_covers.py probe "白鹿原" "一句顶一万句"

  # 2. 抓取 + 裁腰封 + 输出 864x1152（3:4，与代码里的 covers 规格一致）
  python fetch_covers.py build --out <目标目录> \
      "01:白鹿原:1080:920:0:0" \
      "02:一句顶一万句:full" \
      "03:平凡的世界:1080:1130:0:0"
  # 格式 <序号>:<书名>:<裁切W:H:X:Y>，full = 不裁（整张就是纯封面）

注意：
  - 裁切框是**原图坐标**，裁完再等比缩到覆盖 864x1152 并居中裁切。
  - 序号决定快闪顺序，**本集书封必须是最后一个**（末张定格）。
  - 浅色封面排前面；深色封面（如《活着》黑底）排中间，否则开场首帧近乎全黑。
"""
import argparse
import io
import json
import os
import sys
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "Chrome/120.0 Safari/537.36")
SUGGEST = "https://book.douban.com/j/subject_suggest?q="
OUT_W, OUT_H = 864, 1152


def _req(url):
    return urllib.request.Request(
        url, headers={"User-Agent": UA, "Referer": "https://book.douban.com/"})


def suggest(q):
    """豆瓣书籍联想搜索。返回候选列表（title/author_name/year/id/pic）。

    不带 Referer 也能过，但带上更稳。返回 200 + JSON。
    """
    url = SUGGEST + urllib.parse.quote(q)
    with urllib.request.urlopen(_req(url), timeout=25) as r:
        return json.loads(r.read().decode())


def big_url(pic):
    """把 pic 的小图直链换成大图。

    豆瓣直链形如 .../view/subject/s/public/s8865866.jpg
    把 /s/ 换 /l/ 拿最大的；实测 /m/ /l/ /raw/ 有同样的封顶值（356x500），
    真正的差别在**版本**（同一本书不同版本 108~1080 宽）而不是尺寸档位。
    """
    return pic.replace("/s/public/", "/l/public/")


def fetch_size(pic):
    """下载并返回 (宽, 高, 字节数)；失败返回 None。用于挑最大版本。"""
    try:
        with urllib.request.urlopen(_req(big_url(pic)), timeout=25) as r:
            data = r.read()
        from PIL import Image
        im = Image.open(io.BytesIO(data))
        return (im.size[0], im.size[1], len(data))
    except Exception:
        return None


def cmd_probe(args):
    """列出每本书所有候选版本与尺寸，挑最大的。"""
    for q in args.queries:
        print("=" * 72)
        print(f"### {q}")
        try:
            cands = suggest(q)
        except Exception as e:
            print(f"  搜索失败: {e}")
            continue
        if not cands:
            print("  无结果（换个搜索词：书名 + 作者，或加出版社）")
            continue
        rows = []
        for d in cands[:6]:
            sz = fetch_size(d["pic"])
            rows.append((sz, d))
        rows.sort(key=lambda t: (t[0][0] * t[0][1]) if t[0] else 0, reverse=True)
        for sz, d in rows:
            mark = ""
            if sz and sz[0] >= 800:
                mark = "  ← 可用（大图）"
            elif sz:
                mark = "  偏小，铺满会糊"
            print(f"  {str(sz):18} {d.get('title')} | {d.get('author_name')} "
                  f"| {d.get('year')} | id={d['id']}{mark}")
        print("  提示：铺满 720 宽的内容区，源图建议 >=1080 宽（缩小不糊）。"
              "\n  挑定版本后，用 build 子命令传原图裁切框。")


def _norm(im, crop):
    """裁腰封 → 等比缩到覆盖 864x1152 → 居中裁切（不变形）。"""
    from PIL import Image
    if crop != "full":
        w, h, x, y = (int(v) for v in crop.split(":"))
        im = im.crop((x, y, x + w, y + h))
    scale = max(OUT_W / im.width, OUT_H / im.height)
    nw, nh = max(OUT_W, round(im.width * scale)), max(OUT_H, round(im.height * scale))
    im = im.resize((nw, nh), Image.LANCZOS)
    left, top = (nw - OUT_W) // 2, (nh - OUT_H) // 2
    return im.crop((left, top, left + OUT_W, top + OUT_H))


def cmd_build(args):
    """抓最大版本 → 裁 → 输出 864x1152。"""
    from PIL import Image
    os.makedirs(args.out, exist_ok=True)
    for spec in args.items:
        parts = spec.split(":")
        if len(parts) < 3:
            print(f"✗ 格式错：{spec}（应为 <序号>:<书名>:<裁切W:H:X:Y|full>）")
            continue
        idx, name = parts[0], parts[1]
        crop = ":".join(parts[2:])
        cands = suggest(name)
        if not cands:
            print(f"✗ {name}：搜不到")
            continue
        best, best_sz = None, (0, 0, 0)
        for d in cands[:6]:
            sz = fetch_size(d["pic"])
            if sz and sz[0] * sz[1] > best_sz[0] * best_sz[1]:
                best, best_sz = d, sz
        if not best:
            print(f"✗ {name}：候选图全部下载失败")
            continue
        with urllib.request.urlopen(_req(big_url(best["pic"])), timeout=30) as r:
            im = Image.open(io.BytesIO(r.read())).convert("RGB")
        out = os.path.join(args.out, f"{idx}_{name}.jpg")
        _norm(im, crop).save(out, quality=94)
        flag = "缩" if best_sz[0] >= OUT_W else "⚠放大"
        print(f"✓ {os.path.basename(out)}  源 {best_sz[0]}x{best_sz[1]}({flag}) "
              f"← {best.get('title')}/{best.get('author_name')} 裁={crop}")


def main():
    ap = argparse.ArgumentParser(description="豆瓣真实书封抓取")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p1 = sub.add_parser("probe", help="探测候选版本与尺寸")
    p1.add_argument("queries", nargs="+")
    p1.set_defaults(func=cmd_probe)
    p2 = sub.add_parser("build", help="抓取并处理成 864x1152")
    p2.add_argument("--out", required=True, help="输出目录（assets/covers）")
    p2.add_argument("items", nargs="+",
                    help="<序号>:<书名>:<裁切W:H:X:Y|full>，序号即快闪顺序，本集书封放最后")
    p2.set_defaults(func=cmd_build)
    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
