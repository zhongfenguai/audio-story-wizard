#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Pexels 实拍视频抓取 —— 替代 Mixkit 的第二条素材源。

背景（2026-10-07，起因是「视频不够高清」）：
  1. **Mixkit 免费版锁死 720p**：1080 直链 2026-10-04 起 403（见 LICENSE.md 台账）。
     而成片要把 16:9 横版裁成 3:4 竖版内容区，720p 横版裁完有效像素只剩
     约 540x720 —— 糊是双重的。**换源目标：1080p 起步，优先 4K**，裁完仍有
     1080x1440 以上。
  2. **Pexels 网页抓取被反爬挡**（2026-10-03 实测，5KB challenge 页），但
     **官方 API 是正路**：免费 key 即可，返回各分辨率 mp4 直链，等于把
     Mixkit「分类页抓 id → 直链下载」的流程官方化了。
  3. 授权：Pexels License 免费商用、无需署名、可修改；禁止单独转售原素材。
     与 Mixkit 同级，**下载当场自动记台账**（默认 `references/素材台账.md`，
     --ledger 可覆盖）。

用法：
  # 0. key 二选一：环境变量 PEXELS_API_KEY，或 --api-key
  export PEXELS_API_KEY=xxxx

  # 1. 搜候选（不下载），看时长/分辨率/作者，挑 id
  python fetch_pexels.py search "rice field farmer" --min-duration 12

  # 2. 按 id 下载最高分辨率版本（默认 ≤4K 宽、≥1080 高）
  python fetch_pexels.py fetch 3253594 5746401 -o ../episodes/ep007/visual/clips

  # 3.（可选）下载完抽帧联系表，抽帧亲眼看 —— 分类名会骗人，地域更会
  python fetch_pexels.py sheet ../episodes/ep007/visual/clips/pexels_3253594.mp4

  # 只想留本集那一份台账时再覆盖路径
  python fetch_pexels.py fetch 3253594 -o clips --ledger ../episodes/ep007/素材台账.md

注意：
  - **高度门槛 --min-height 默认 1080**（style-pack 第 3 层第 1 条）：竖屏 3:4
    内容区是从源帧**高度**取的，横屏 720p 裁完只能取中缝再放大 —— 这是画质
    天花板，调色救不了。低于门槛的 search 不列、fetch 不下；
    确要用（题材只有这一条）加 `--allow-low-res`（会打 ⚠，台账照记）。
  - 免费 key 限额 200 次/小时、20000 次/月。search/fetch 各算 1 次 API 请求，
    下载文件本身不算。每集 5 段的量绰绰有余。
  - **色域前置（2026-10-09，默认开）**：`fetch` 下载前拉该视频的 `image`（真实帧缩略图）
    实测色相/明度/饱和，判不过就跳过 —— 实测素材 CDN ~100KB/s，下完才被 `glm check`
    判红等于带宽白烧。放行 `--allow-offcolor`，全关 `--no-color-gate`，
    `search --check-color` 逐条测。阈值不在本脚本，走 `glm color --json`
    （唯一出处 `project.mjs::COLOR_BASELINE`）。⚠️ Pexels 的对象**没有 tags**，
    所以暖橙标签粗筛这一路用不上，只有缩略图实测。
  - 挑片教训沿用 Mixkit 那条：**slug/作者只是参考，必须抽帧亲眼确认地域与调性**
    （ep004 的东南亚红顶房、ep006 的白人面孔都是这么否掉的）。
  - 搜中国乡土/城市题材时搜索词用英文命中率更高（rice terrace、rainy street），
    Pexels 以欧美摄影师为主，本土题材命中率低是已知短板，兜底走 AI 生视频。
"""
import argparse
import json
import os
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

API = "https://api.pexels.com/videos/"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "Chrome/120.0 Safari/537.36")

# 下载文件时才需要 UA；API 请求只需要 Authorization
MAX_WIDTH = 4096  # 4K 封顶，再大的源下载慢且成片用不到


def _api_key(args):
    key = args.api_key or os.environ.get("PEXELS_API_KEY")
    if not key:
        sys.exit("缺 API key：export PEXELS_API_KEY=xxx 或 --api-key xxx\n"
                 "  （https://www.pexels.com/api/ 注册即得，免费）")
    return key


def _get(url, key=None):
    headers = {"User-Agent": UA}
    if key:
        headers["Authorization"] = key
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def _download(url, out):
    """完整后提交正式文件，失败保留断点续传文件。"""
    return download(url, out, headers={"User-Agent": UA})


def pick_file(video, orientation="landscape", min_height=0):
    """挑该视频清晰度最高的 mp4 文件。

    规则：只取 video/mp4、宽度 ≤ MAX_WIDTH；**按高度排序**，
    orientation=landscape 时先在同朝向里挑。
    （2026-10-08 纠正：旧注释把「选横版」当成了画质保证，方向反了 ——
    竖屏内容区是从源帧高度上取的，横版只是让 kenburns 左右有得摇，
    真正卡画质的是高度，所以门槛按高度算、排序也按高度。）
    返回 (file dict | None, 是否只有低于门槛的档)。
    """
    files = [f for f in video.get("video_files", [])
             if f.get("file_type") == "video/mp4" and f.get("width")
             and f["width"] <= MAX_WIDTH]
    if not files:
        return None, False
    if orientation == "landscape":
        horiz = [f for f in files if f["width"] >= f["height"]]
        files = horiz or files
    elif orientation == "portrait":
        vert = [f for f in files if f["height"] > f["width"]]
        files = vert or files
    files.sort(key=lambda f: f["height"], reverse=True)
    if min_height:
        ok = [f for f in files if f["height"] >= min_height]
        if ok:
            return ok[0], False
        return files[0], True
    return files[0], False


def search(args):
    key = _api_key(args)
    q = urllib.parse.urlencode({
        "query": args.query, "per_page": args.limit,
        "orientation": args.orientation, "size": "large",
        "duration": "medium" if args.min_duration < 20 else "long",
    })
    data = json.loads(_get(API + "search?" + q, key))
    rows = []
    low_res = 0
    for v in data.get("videos", []):
        f, below = pick_file(v, args.orientation, args.min_height)
        if not f or v["duration"] < args.min_duration:
            continue
        if below:
            low_res += 1
            if not args.allow_low_res:
                continue
        rows.append((v, f))
    if not rows:
        sys.exit("0 命中（min-duration=%ds，min-height=%dpx；被高度门槛挡掉 %d 条，"
                 "确要用加 --allow-low-res）"
                 % (args.min_duration, args.min_height, low_res))
    print("%-10s %-6s %-11s %-28s %s" % ("id", "时长", "最高分辨率", "作者", "标题/链接"))
    for v, f in rows:
        flag = "  ⚠低于门槛" if f["height"] < args.min_height else ""
        print("%-10d %-5ds %dx%-5d %-28s %s%s" % (
            v["id"], v["duration"], f["width"], f["height"],
            v["user"]["name"][:26], v["url"], flag))
    if args.check_color:
        # Pexels 的视频对象没有 tags，暖橙粗筛在这里用不上，只能靠缩略图实测。
        print("逐条缩略图测色（前置判据，硬判据仍是 glm check）:")
        for v, f in rows:
            ok, note = precheck(None, v.get("image") or "", v["id"],
                                label="pexels_%d" % v["id"])
            print("  %s %-10d %s" % ("✓" if ok else "✗", v["id"], note))
    print("\n下一步: python fetch_pexels.py fetch <id...> -o <目录>")


def fetch(args):
    key = _api_key(args)
    os.makedirs(args.out, exist_ok=True)
    ep = episode_of(args.out)

    # ---- 第一段：串行收集待下载清单 ----
    # 全是小请求（元数据 1 次 + 色域前置缩略图 1 次/条），几秒跑完；
    # 整条链路里唯一吃带宽的是第二段的正文下载。
    todo = []
    for vid in args.ids:
        data = json.loads(_get(API + "videos/%d" % vid, key))
        f, below = pick_file(data, args.orientation, args.min_height)
        if not f:
            print("跳过 %d：没有可用的 mp4 文件" % vid)
            continue
        if below:
            if not args.allow_low_res:
                print("跳过 %d：最高只有 %dx%d，低于高度门槛 %dpx"
                      "（style-pack 第 3 层第 1 条；确要用加 --allow-low-res）"
                      % (vid, f["width"], f["height"], args.min_height))
                continue
            print("  ⚠ %d 最高只有 %dx%d，低于门槛 %dpx（--allow-low-res 放行）"
                  % (vid, f["width"], f["height"], args.min_height))
        out = os.path.join(args.out, "pexels_%d.mp4" % vid)
        if os.path.exists(out) and not args.force:
            if os.path.getsize(out) == 0:
                # 旧版（整读进内存）被中断留下的空壳：文件名在、内容为 0 字节。
                # 只判「存在」会把它当成「已下好」跳过 —— 0 字节 mp4 进 assemble 必炸。
                print("  0 字节空壳（上次中断残留），重下: %s" % out)
            else:
                print("已存在，跳过: %s（--force 重下）" % out)
                continue
        # 色域前置（2026-10-09）：先用缩略图判色相，判不过就别下 1~3 分钟的正文。
        if not args.no_color_gate:
            ok, note = precheck(None, data.get("image") or "", vid,
                                label="pexels_%d" % vid)
            if not ok:
                if not args.allow_offcolor:
                    print("跳过 %d：%s（确要用加 --allow-offcolor 绕过前置；"
                          "硬判据仍是 glm check）" % (vid, note))
                    continue
                print("  ⚠ 色域前置没通过但放行：%s" % note)
            else:
                print("  色域前置 %s" % note)
        todo.append((vid, data, f, out))

    if not todo:
        print("\n没有要下载的文件。")
        return

    # ---- 第二段：并发下载（唯一吃带宽的环节）----
    jobs = max(1, args.jobs)
    print("\n下载 %d 个文件（--jobs %d）..." % (len(todo), jobs))
    got = {}

    def _one(item):
        vid_i, _data, f_i, out_i = item
        n_i, _dt = _download(f_i["link"], out_i)
        return vid_i, n_i

    t_all = time.time()
    with ThreadPoolExecutor(max_workers=jobs) as ex:
        for fu in as_completed([ex.submit(_one, t) for t in todo]):
            vid_i, n_i = fu.result()
            got[vid_i] = n_i
            print("  ✓ pexels_%d.mp4  %.1f MB" % (vid_i, n_i / 1048576.0))
    wall = time.time() - t_all
    total = sum(got.values())
    # 每次都把实测吞吐打出来 —— 抓一集就是一次测量，不必再专门去测网速。
    print("  合计 %.1f MB / %.1fs → 聚合 %.0f KB/s"
          % (total / 1048576.0, wall, total / 1024.0 / max(wall, 0.01)))

    # ---- 第三段：串行收尾（探时长 + 记台账）----
    # 台账是 open(path, "a") 追加写，**绝不能并发**：两个线程同时 append 会把行写串，
    # 台账一乱，跨集查重（glm check 的素材审计）就失效了。
    for vid, data, f, out in todo:
        dur = probe_duration(out)
        print("  pexels_%d.mp4 实测时长 %ss（低于单段时长门槛会被 assemble 告警）"
              % (vid, dur))
        wrote, dup = append_ledger(args.ledger, "pexels_%d.mp4" % vid, vid,
                                   f["width"], f["height"], dur, f["link"],
                                   data["url"], ep)
        if dup:
            print("  ⚠ 台账已有源 id %d（入库集 %s）—— 未重复记账。同一素材再下一集用，"
                  "glm check 会按同质化提醒你；重复写一行反而会被「本集出现 2 次」拦住。"
                  % (vid, episode_col(dup) or "(未填)"))
        else:
            print("  已记台账 → %s" % wrote)
    print("\n入库前必做（沿用 runbook §4 / style-pack 第 3 层）:\n"
          "  1. sheet 抽帧亲眼看地域/调性\n"
          "  2. md5 clips/*.mp4 | awk '{print $NF}' | sort | uniq -d   # 去重必须为空\n"
          "  3. glm check —— 段数/分辨率/台账跨集复用一起体检")


def probe_duration(path):
    """ffmpeg -i 的 Duration 行。这类调用必定非零退出，别看退出码。"""
    try:
        info = subprocess.run(["ffmpeg", "-i", path], capture_output=True,
                              text=True).stderr
        import re
        m = re.search(r"Duration: (\d+):(\d+):(\d+\.?\d*)", info)
        if m:
            h, mnt, s = m.groups()
            return "%.1f" % (int(h) * 3600 + int(mnt) * 60 + float(s))
    except FileNotFoundError:
        return "?"
    return "?"


def sheet(args):
    """抽帧联系表，fps=1/8 与 runbook 一致。"""
    out = args.path.rsplit(".", 1)[0] + "_sheet.png"
    subprocess.run(["ffmpeg", "-y", "-i", args.path,
                    "-vf", "fps=1/8,scale=320:-1,tile=3x1", out], check=True)
    print("联系表 → %s（肉眼确认地域与调性再入库）" % out)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("用法")[0])
    ap.add_argument("--api-key", help="或环境变量 PEXELS_API_KEY")
    sub = ap.add_subparsers(dest="cmd", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--min-height", type=int, default=MIN_HEIGHT_DEFAULT,
                        help="高度门槛，默认 %d（style-pack 第 3 层第 1 条）"
                             % MIN_HEIGHT_DEFAULT)
    common.add_argument("--allow-low-res", action="store_true",
                        help="放行低于门槛的素材（会打 ⚠，台账照记）")
    common.add_argument("--allow-offcolor", action="store_true",
                        help="fetch：色域前置判不过也照下（会打 ⚠，glm check 仍然拦）")
    common.add_argument("--no-color-gate", action="store_true",
                        help="完全关掉色域前置（缩略图测色不做）")

    p = sub.add_parser("search", parents=[common], help="搜候选（1 次 API 请求）")
    p.add_argument("--check-color", action="store_true",
                   help="逐条拉缩略图测色相（默认不花这些请求）")
    p.add_argument("query")
    p.add_argument("--orientation", default="landscape",
                   choices=["landscape", "portrait", "square"])
    p.add_argument("--min-duration", type=int, default=12,
                   help="成片单段 ≥10s，留余量默认 12")
    p.add_argument("--limit", type=int, default=15)
    p.set_defaults(fn=search)

    p = sub.add_parser("fetch", parents=[common],
                       help="按 id 下载最高分辨率版本（≥门槛）")
    p.add_argument("ids", nargs="+", type=int)
    p.add_argument("-o", "--out", default=".")
    p.add_argument("--orientation", default="landscape",
                   choices=["landscape", "portrait", "square"])
    p.add_argument("--ledger", default=LEDGER_DEFAULT,
                   help="全局台账，默认 %(default)s")
    p.add_argument("--jobs", type=int, default=4,
                   help="并发下载数，默认 %(default)s（1 = 退回串行）。"
                        "收益取决于链路怎么限速，跑完会打印实测聚合吞吐 —— "
                        "见 references/素材源速度调研.md")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=fetch)

    p = sub.add_parser("sheet", help="抽帧联系表（必做的人工筛片步骤）")
    p.add_argument("path")
    p.set_defaults(fn=sheet)

    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
