#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Mixkit 实拍视频抓取 —— 第三条素材源，**免 API key**。

为什么补这条（2026-10-11）：
  Agent 执行环境的网络出口在境外机房，实测 **Pixabay API 与网页都回 403**（数据中心 IP
  被挡，`.pixabay_key` 本身有效），Pexels / Coverr 要 key（401），Wikimedia / archive.org
  握手超时。于是 `build_pool.sh` 这条路在 Agent 侧整条断掉，只能等用户本机跑。
  Mixkit 不需要 key：素材索引是页面公开展示的 Algolia 只读 search 凭证，
  下载走 `assets.mixkit.co` 直链。**本环境实测 2.4 MB/s，可以当场建池。**

🔴 id → 直链只能取自索引，**不许按 id 拼路径**（2026-10-11 实测 202 条）：
  `overviewData.video_1080_url` 里并存**三种路径风格** ——
  `.../<id>-1080.mp4`（1913 条，老式）、`active_storage/video_items/<id>/<ts>/<id>-video-1080.mp4`（109 条）、
  以及无扩展名的哈希路径 `https://assets.mixkit.co/<token>`（130 条，看着像受限，实际就是真 mp4）。
  三种**逐字取用都 206 可下**（探到 45~126MB 真身）；但**自己拼 `videos/<id>/<id>-1080.mp4` 会 403**
  —— runbook §4 说旧式路径失效，失效的是「拼出来的路径」不是「索引里的值」。
  所以本脚本一律用该字段原值，另外仍用 `Range: bytes=0-0` 探一次总字节数兜底（<1MB 当拒收）。

分辨率档位：索引只给 360/720/1080/2160 四组链接。**本脚本只取 1080**（`--max-height`
的上限同理）—— 2160 一条 100~165MB，建池阶段是白烧（见 runbook「先 360 选片再下 1080」）。

授权：`licenseType == "free"` 才是 Mixkit Stock Video Free License（商用免署名、可修改）。
出现受限授权的**直接丢**（runbook §4 同一条），`--allow-restricted` 才放行。

用法：
  python fetch_mixkit.py search "turquoise sea" --limit 200 --min-duration 12
  python fetch_mixkit.py fetch 100014 2890 -o ../assets/pool/sea --episode pool
  python fetch_mixkit.py fetch <id...> -o ../assets/pool/sea --dry-run   # 只出合格清单，不下

注意（与前两个 fetch 脚本同口径）：
  - 高度门槛默认 1080（style-pack 第 3 层第 1 条），低于门槛的 search 不列、fetch 不下。
  - 色域前置默认开：先按 `tags` 粗筛暖橙，再拉缩略图实测色相，判不过就跳过。
    阈值不在本脚本，走 `glm color --json`（唯一出处 `project.mjs::COLOR_BASELINE`）。
  - 台账源 id 写 **`mixkit_<id>`** 而不是裸数字：Mixkit 的 itemId 和 Pixabay 的 id 都是整数，
    会撞 `asset_ledger.row_of_source` 的按 id 判重 —— 撞上了跨集查重就把两条不同素材当一条。
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

from asset_ledger import (MIN_HEIGHT_DEFAULT, LEDGER_DEFAULT, append_ledger,
                          episode_col, episode_of)
from color_gate import precheck
from media_download import download

# 页面公开展示的只读 search 凭证（每个访客的 HTML 里都带，见文件头）
APP_ID = "ZKRSER95J1"
SEARCH_KEY = os.environ.get("MIXKIT_SEARCH_KEY", "")
INDEX = "mixkit_prod_v4"
API = "https://%s-dsn.algolia.net/1/indexes/%s/query" % (APP_ID, INDEX)

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "Chrome/120.0 Safari/537.36")
MIN_REAL_BYTES = 1_000_000  # 小于这个数的「直链」是空壳/拒收（旧格式返 111B）


def _req(url, headers=None, data=None):
    h = {"User-Agent": UA}
    h.update(headers or {})
    return urllib.request.Request(url, data=data, headers=h)


def _algolia(params, retrieve=None):
    body = {"params": params}
    if retrieve:
        body["attributesToRetrieve"] = retrieve
    with urllib.request.urlopen(_req(
            API, {"X-Algolia-Application-Id": APP_ID,
                  "X-Algolia-API-Key": SEARCH_KEY,
                  "Content-Type": "application/json"},
            json.dumps(body).encode()), timeout=40) as r:
        return json.load(r)


def _hit_1080(hit):
    """索引 hit → (直链, 时长, 页 URL, 缩略图, tags)；没有 1080 档时直链为 None。"""
    od = hit.get("overviewData") or {}
    url = od.get("video_1080_url")
    slug = od.get("urlSlug") or ""
    return (url, hit.get("duration") or od.get("duration"),
            ("https://mixkit.co/free-stock-video/%s/" % slug) if slug else "",
            od.get("large_thumbnail_url") or od.get("small_thumbnail_url") or "",
            hit.get("tags") or [])


def _probe(url):
    """只读响应头和一个字节，服务端忽略 Range 时也不会下载整条视频。"""
    with urllib.request.urlopen(_req(
            url, {"Referer": "https://mixkit.co/", "Range": "bytes=0-0"}),
            timeout=30) as r:
        cr = r.headers.get("Content-Range") or ""
        r.read(1)
        total = int(cr.split("/")[-1]) if "/" in cr else int(r.headers.get("Content-Length") or 0)
        return getattr(r, "status", 200), total


def lookup(item_id):
    """按 id 反查视频记录。
    🔴 必须锁 `objectID:"video-<id>"`：这个索引**混装** video / sfx 等条目且 itemId 会撞
    （实测 itemId=2894 同时有一条 sfx 和一条 video），走 `numericFilters=itemId=` 会先命中
    音效那条 —— 它没有 video_1080_url，于是被误判成「没有 1080 档」而整条跳过。
    """
    hits = _algolia('filters=objectID%%3A%%22video-%d%%22&hitsPerPage=1' % item_id,
                    ["itemId", "title", "duration", "orientation",
                     "licenseType", "overviewData", "tags"]).get("hits", [])
    return hits[0] if hits else None


def search(args):
    rows, pg, seen = [], 0, set()
    while len(rows) < args.limit:
        d = _algolia(
            "query=%s&numericFilters=duration%%3E%%3D%d&hitsPerPage=1000&page=%d"
            % (urllib.parse.quote(args.query), args.min_duration, pg),
            ["itemId", "title", "duration", "orientation", "licenseType",
             "overviewData", "tags"])
        hits = d.get("hits", [])
        for h in hits:
            if h["itemId"] in seen:
                continue
            seen.add(h["itemId"])
            rows.append(h)
            if len(rows) >= args.limit:
                break
        pg += 1
        if not hits or pg >= min(d.get("nbPages", 1), 5):
            break
    if not rows:
        sys.exit("0 命中（query=%r min-duration=%ds）" % (args.query, args.min_duration))

    kept, no_1080, warm, restricted = [], 0, 0, 0
    for h in rows:
        url, dur, page, thumb, tags = _hit_1080(h)
        if not url:
            no_1080 += 1
            continue
        if h.get("licenseType") != "free" and not args.allow_restricted:
            restricted += 1
            continue
        w = warm_hit(tags) if not args.no_color_gate else None
        if w and not args.allow_warm:
            warm += 1
            continue
        kept.append((h, url, dur, page, thumb, tags))

    print("# query=%r 命中 %d，过 1080/授权/暖橙粗筛后 %d（无 1080 %d、受限授权 %d、暖橙标签 %d）"
          % (args.query, len(rows), len(kept), no_1080, restricted, warm))
    print("%-9s %-6s %-8s %s" % ("id", "时长", "朝向", "标题"))
    for h, url, dur, page, thumb, tags in kept:
        print("%-9d %-5ds %-8s %s" % (h["itemId"], dur or 0,
                                      h.get("orientation") or "?", (h.get("title") or "")[:52]))
    if args.check_color:
        print("逐条缩略图测色（前置判据，硬判据仍是 glm check）:")
        for h, url, dur, page, thumb, tags in kept:
            ok, note = precheck(tags, thumb, h["itemId"], label="mixkit_%d" % h["itemId"])
            print("  %s %-9d %s" % ("✓" if ok else "✗", h["itemId"], note))
    print("\n下一步: python fetch_mixkit.py fetch <id...> -o <目录> --episode pool")


def warm_hit(tags):
    """暖橙标签粗筛（唯一出处在 color_gate.WARM_TAGS，这里只做适配）。"""
    from color_gate import is_warm
    return is_warm(tags)


def _norm_episode(s):
    s = (s or "").strip().lower()
    if not s:
        return ""
    m = re.fullmatch(r"(?:ep)?0*(\d+)", s)
    return "ep%03d" % int(m.group(1)) if m else s


def fetch(args):
    os.makedirs(args.out, exist_ok=True)
    ep = _norm_episode(args.episode) or episode_of(args.out)
    if not ep:
        print("⚠ 入库集推不出：--episode 没给，-o 目录里也没有 epNNN 段 → 台账第 7 列留空，"
              "glm check 跨集查重会报假警。")

    # ---- 第一段：逐条解析 + 前置判色（都是小请求）----
    todo, relog, skip = [], [], []

    def _one(vid):
        out = os.path.join(args.out, "mixkit_%d.mp4" % vid)
        on_disk = os.path.exists(out) and os.path.getsize(out) > 0 and not args.force
        hit = lookup(vid)
        if not hit:
            return ("skip", vid, "索引里查不到 itemId=%d" % vid)
        url, dur, page, thumb, tags = _hit_1080(hit)
        if not url:
            return ("skip", vid, "没有 1080 档（video_1080_url 为空）")
        if hit.get("licenseType") != "free" and not args.allow_restricted:
            return ("skip", vid, "授权不是 free（licenseType=%s），--allow-restricted 才放行"
                    % hit.get("licenseType"))
        if not args.no_color_gate and not args.allow_offcolor:
            w = warm_hit(tags)
            if w:
                return ("skip", vid, "暖橙标签命中 `%s`（日落/黄昏那一挂）" % w)
            ok, note = precheck(tags, thumb, vid, label="mixkit_%d" % vid)
            if not ok:
                return ("skip", vid, "色域前置：%s" % note)
        if on_disk:
            return ("relog", (vid, url, dur, page), "盘上已有，只补账: %s" % os.path.basename(out))
        return ("todo", (vid, url, dur, page, hit.get("title") or ""), "")

    with ThreadPoolExecutor(max_workers=6) as ex:
        for kind, payload, msg in [f.result() for f in
                                   [ex.submit(_one, v) for v in args.ids]]:
            if kind == "skip":
                skip.append(payload)
                print("  ✗ 跳过 mixkit_%d：%s" % (payload, msg))
            elif kind == "relog":
                relog.append(payload)
                print("  ○ %s" % msg)
            else:
                todo.append(payload)
                print("  ✓ OK %d  %s" % (payload[0], payload[4][:44]))

    if args.dry_run:
        print("\n--dry-run：合格 %d 条（上面 `OK <id>` 行可 grep），未下载。"
              "\n把清单丢到本机下载: python fetch_mixkit.py fetch %s -o %s --episode %s"
              % (len(todo), " ".join(str(t[0]) for t in todo[:20]), args.out, ep or "pool"))
        return

    if not todo and not relog:
        print("\n没有要下载的。")
        return

    # ---- 第二段：并发下载正文 ----
    jobs = max(1, args.jobs)
    completed = set()
    failures = 0
    if todo:
        print("\n下载 %d 个（--jobs %d）..." % (len(todo), jobs))

        def _dl(item):
            vid_i, url_i, _d, _p, _t = item
            out_i = os.path.join(args.out, "mixkit_%d.mp4" % vid_i)
            st, tot = _probe(url_i)
            if st not in (200, 206) or tot < MIN_REAL_BYTES:
                return (vid_i, 0, "直链拒收/空壳（HTTP %s，%dB）" % (st, tot))
            n_i = _download(url_i, out_i)
            return (vid_i, n_i, "")

        t_all = time.time()
        got = 0
        with ThreadPoolExecutor(max_workers=jobs) as ex:
            futures = {ex.submit(_dl, item): item[0] for item in todo}
            for future in as_completed(futures):
                try:
                    vid_i, n_i, err = future.result()
                except Exception as exc:
                    print("  ✗ mixkit_%d 下载失败：%s" % (futures[future], exc))
                    failures += 1
                    continue
                if err:
                    print("  ✗ mixkit_%d %s" % (vid_i, err))
                    failures += 1
                    continue
                got += n_i
                completed.add(vid_i)
                print("  ✓ mixkit_%d.mp4  %.1f MB" % (vid_i, n_i / 1048576.0))
        wall = time.time() - t_all
        print("  合计 %.1f MB / %.1fs → 聚合 %.0f KB/s"
              % (got / 1048576.0, wall, got / 1024.0 / max(wall, 0.01)))

    # ---- 第三段：串行入账（台账是 append 写，并发会把行写串，见 asset_ledger）----
    rows = [(t[0], t[1], t[3]) for t in todo if t[0] in completed] + [(t[0], t[1], t[3]) for t in relog]
    for vid, url, page in rows:
        out = os.path.join(args.out, "mixkit_%d.mp4" % vid)
        w, h, dur = probe_dims(out) if os.path.exists(out) else (0, 0, "")
        if not w or not h:
            print("  ✗ mixkit_%d 媒体信息无法验证，未写台账" % vid)
            failures += 1
            continue
        if h and h < args.min_height:
            print("  ⚠ mixkit_%d 实测 %dx%d，低于高度门槛 %dpx" % (vid, w, h, args.min_height))
            failures += 1
            continue
        wrote, dup = append_ledger(args.ledger, "mixkit_%d.mp4" % vid,
                                   "mixkit_%d" % vid, w, h,
                                   dur or probe_duration(out) or "?", url, page, ep)
        if dup:
            print("  台账已有 mixkit_%d（入库集 %s）—— 未重复记账" % (vid, episode_col(dup) or "(未填)"))
        else:
            print("  已记台账 → %s" % wrote)
    print("\n入库前必做（runbook §4 / style-pack 第 3 层）:\n"
          "  1. sheet 抽帧亲眼看地域/调性（色相判不出画面里有没有人）\n"
          "  2. md5 去重必须为空\n"
          "  3. glm check —— 段数/分辨率/台账跨集复用一起体检")
    return 1 if failures else 0


def _download(url, out):
    """完整后提交正式文件，失败保留断点续传文件。"""
    return download(url, out, headers={"User-Agent": UA, "Referer": "https://mixkit.co/"})[0]


def probe_duration(path):
    try:
        info = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                               "format=duration", "-of", "csv=p=0", path],
                              capture_output=True, text=True).stdout.strip()
        return "%.1f" % float(info) if info else "?"
    except (FileNotFoundError, ValueError):
        return "?"


def probe_dims(path):
    """(宽, 高, 时长) —— 台账的分辨率/时长以实测为准，索引给的档位名不算证据。"""
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                              "stream=width,height:format=duration", "-of",
                              "csv=p=0", path], capture_output=True, text=True).stdout
        w = h = 0
        dur = ""
        for line in out.strip().splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
                w, h = int(parts[0]), int(parts[1])
            elif len(parts) == 1 and parts[0]:
                try:
                    dur = "%.1f" % float(parts[0])
                except ValueError:
                    pass
        return w, h, dur
    except FileNotFoundError:
        return 0, 0, ""


def sheet(args):
    out = args.path.rsplit(".", 1)[0] + "_sheet.png"
    subprocess.run(["ffmpeg", "-y", "-i", args.path,
                    "-vf", "fps=1/8,scale=320:-1,tile=3x1", out], check=True)
    print("联系表 → %s（肉眼确认地域与调性再入库）" % out)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("为什么补这条")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--min-height", type=int, default=MIN_HEIGHT_DEFAULT,
                        help="高度门槛，默认 %d（入账时用于告警）" % MIN_HEIGHT_DEFAULT)
    common.add_argument("--max-height", type=int, default=0,
                        help="兼容 build_pool.sh 的参数位；Mixkit 只取 1080 档，本值不参与")
    common.add_argument("--allow-warm", action="store_true",
                        help="search：连暖橙标签的一起列出来")
    common.add_argument("--allow-offcolor", action="store_true",
                        help="fetch：色域前置判不过也照下（会打 ⚠，glm check 仍然拦）")
    common.add_argument("--allow-restricted", action="store_true",
                        help="放行 licenseType 不是 free 的素材（默认直接丢）")
    common.add_argument("--no-color-gate", action="store_true",
                        help="完全关掉色域前置")

    p = sub.add_parser("search", parents=[common], help="搜候选（不下载）")
    p.add_argument("query")
    p.add_argument("--min-duration", type=int, default=12)
    p.add_argument("--limit", type=int, default=200)
    p.add_argument("--check-color", action="store_true",
                   help="逐条拉缩略图测色相（默认只按标签粗筛）")
    p.set_defaults(fn=search)

    p = sub.add_parser("fetch", parents=[common], help="按 itemId 下载 1080 档并入账")
    p.add_argument("ids", nargs="+", type=int)
    p.add_argument("-o", "--out", default=".")
    p.add_argument("--episode", default=None,
                   help="入库集（ep011 / 11 / pool）；缺省从 -o 路径推")
    p.add_argument("--ledger", default=LEDGER_DEFAULT, help="默认 %(default)s")
    p.add_argument("--jobs", type=int, default=4)
    p.add_argument("--force", action="store_true")
    p.add_argument("--dry-run", action="store_true",
                   help="只跑前置判色、不下载，输出 `OK <id>` 行")
    p.set_defaults(fn=fetch)

    p = sub.add_parser("sheet", help="抽帧联系表（必做的人工筛片步骤）")
    p.add_argument("path")
    p.set_defaults(fn=sheet)

    args = ap.parse_args()
    return args.fn(args) or 0


if __name__ == "__main__":
    sys.exit(main())
