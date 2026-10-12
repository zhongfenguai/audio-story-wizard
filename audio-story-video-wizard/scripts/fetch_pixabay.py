#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Pixabay 实拍视频抓取 —— 与 Pexels 并列的免费素材源（第一个备胎）。

背景（2026-10-07）：
  1. **Mixkit 锁死 720p** 后，高清免费源剩两家。Pexels 是主力（分辨率全、
     检索好），Pixabay 是备胎：large 档最高 **4K**（3840x2160，但部分视频
     缺这一档），medium 档 **1080p 全量都有** —— 也已远超 Mixkit 的 720p。
  2. LICENSE.md 台账 2026-10-03 就写了「要更多源再试 Pixabay API（需免费
     key）」，本脚本即此条的实现。
  3. 授权：Pixabay Content License 免费商用、无需署名、可修改；不得把
     原素材作为图库内容再分发（与我们「剪进成片」的用法不冲突）。
     **下载当场自动记台账**（默认 `references/素材台账.md`，--ledger 可覆盖）。

用法（与 fetch_pexels.py 同构）：
  # 0. key 三选一（解析顺序同 volc_tts.py）：
  #    --api-key  >  环境变量 PIXABAY_API_KEY  >  仓库根 .pixabay_key  >  ~/.pixabay_key
  #    本机已落在 audio-story-video-wizard/.pixabay_key（2026-10-08），平时不用再 export。
  #    key 在 https://pixabay.com/api/docs/ 页面顶部，登录即见
  export PIXABAY_API_KEY=xxxx   # 只在临时换 key 时用

  # 1. 搜候选
  python fetch_pixabay.py search "rice terrace farmer" --min-duration 12

  # 2. 按 id 下载最高可用档（默认要求 ≥1080 高；large 4K 缺则 medium 1080p）
  #    🔴 本脚本只用于**建池/补池**（落 assets/pool/<pack>/，经 build_pool.sh 调）——
  #    每集取素材的唯一入口是 `glm pool`（2026-10-10 起 `glm check` 会判 clips
  #    是否都来自池子，直抓到某集 visual/clips/ 会被拦，见 POOL_EPOCH_EP）。
  python fetch_pixabay.py fetch 88773 123456 -o ../assets/pool/sea --episode pool \
      --ledger ../assets/pool/sea/POOL.md

  # 3. 抽帧联系表（必做的人工筛片步骤）
  python fetch_pixabay.py sheet clips/pixabay_88773.mp4

注意：
  - 限流 **100 次/60 秒**（按 key 计），响应头 X-RateLimit-* 可查。
    文档要求结果缓存 24h、禁止系统性批量下载 —— 逐集手挑完全够用。
  - **高度门槛 --min-height 默认 1080**（style-pack.md 第 3 层第 1 条）：
    large 档缺失会静默落到 medium，medium 里混着 720p —— 没有门槛就是
    ep008/ep009 全 720p 的来路。低于门槛的 search 不列、fetch 不下，
    确要用（比如题材只有这一条）加 `--allow-low-res`。
  - 没有服务端 orientation 参数，横竖版在本脚本客户端过滤（--orientation）。
    默认横版不是因为横版更好，是因为横版能裁出竖屏内容区 —— 竖屏 3:4 是从
    源帧**高度**上取的，所以真正卡画质的是高度门槛，不是朝向。
  - 台账默认写 `references/素材台账.md`（可用 --ledger 覆盖）。跨集复用同一个
    id 会被 `glm check` 的素材审计挑出来。**同一个 id 只记一行**（`asset_ledger.py`
    判重）—— 重复写会被 check 判成"本集用了两遍"直接阻塞出片。
  - **色域前置（2026-10-09，默认开）**：`search` 按暖橙标签粗筛（`--allow-warm` 列出来），
    `fetch` 下载前拉**缩略图**（那条视频的真实帧，187KB / 2.2s）实测色相/明度/饱和，
    判不过就跳过 —— 素材 CDN 实测 ~100KB/s，下完才被 `glm check` 判红等于带宽白烧。
    放行：`--allow-offcolor`（照样下）/ `--no-color-gate`（全关）。
    判据阈值不在本脚本，走 `node cli/glm.mjs color --json`（唯一出处 `COLOR_BASELINE`）。
    `search --check-color` 逐条测，用来现场筛搜索词。
  - 挑片教训沿用：**必须抽帧亲眼确认地域与调性**；欧美素材为主的问题
    Pixabay 同样存在。
"""
import argparse
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

from asset_ledger import (LEDGER_DEFAULT, MIN_HEIGHT_DEFAULT, append_ledger,
                          episode_col, episode_of, row_of_source)
from color_gate import is_warm, precheck
from media_download import download

API = "https://pixabay.com/api/videos/"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "Chrome/120.0 Safari/537.36")

# 档位从高到低：large 缺失时 URL 为空串（文档明示），medium 全量兜底
QUALITIES = ["large", "medium"]  # small/tiny 都低于 Mixkit 720p，不考虑

# key 解析顺序与 volc_tts.py 同构（2026-10-08 起）：--api-key > 环境变量 > 仓库根
# .pixabay_key > ~/.pixabay_key。落文件是为了**不依赖 shell 配置被 source**——
# 抓素材的 agent 未必跑在交互式 shell 里，export 写在 .zshrc 里它读不到。
KEY_CANDIDATES = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".pixabay_key"),
    os.path.expanduser("~/.pixabay_key"),
]


def _api_key(args):
    if args.api_key and args.api_key.strip():
        return args.api_key.strip()
    env = os.environ.get("PIXABAY_API_KEY")
    if env and env.strip():
        return env.strip()
    for p in KEY_CANDIDATES:
        p = os.path.normpath(p)
        if os.path.exists(p):
            s = open(p).read().strip()
            if s:
                return s
    sys.exit("缺 API key：--api-key / 环境变量 PIXABAY_API_KEY / .pixabay_key 三者之一\n"
             "  （key 在 https://pixabay.com/api/docs/ 登录后页面顶部即见）")


# 🔴 API 全局限流（2026-10-09 加）。Pixabay 免费 key 约 **100 请求/60s**，而 `fetch`
# 是**按 id 逐个查元数据**（1 次/条）—— 抓池子时 100+ 次会在几秒内发完 → 服务端直接
# **403 Forbidden**（实测：45 条候选的 fetch 当场 403，密集 search+判色也触发过）。
# 403 不是封号，等约 1 分钟自动恢复；但会让整批 fetch 白跑。
# 这里做全局限流，默认 **0.7s/次 ≈ 85 req/min**，留 15% 余量。
# 下载正文**不走这里**（走 _download），所以限流不影响带宽利用。
_API_MIN_INTERVAL = float(os.environ.get("PIXABAY_API_MIN_INTERVAL", "0.7"))
_last_api_call = [0.0]
# 编排：`fetch` 的第一段现在是**多线程**的（判色并发，见 fetch()），而限流状态是全局的 ——
# 不加锁的话两个线程会同时读到旧时间戳、同时放行，限流形同虚设（→ 403）。
_api_gate = threading.Lock()


def _get(url):
    # 只在「等待 + 记时间戳」这短短一段持锁：urlopen 在锁**外**，所以请求本身是并发的。
    # sleep 持锁是有意为之 —— 它正是把并发请求排成 ≤85 req/min 的那个闸门。
    with _api_gate:
        dt = time.time() - _last_api_call[0]
        if dt < _API_MIN_INTERVAL:
            time.sleep(_API_MIN_INTERVAL - dt)
        _last_api_call[0] = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def _download(url, out):
    """完整后提交正式文件，失败保留断点续传文件。"""
    return download(url, out, headers={"User-Agent": UA})


def pick_file(video, min_height=0, max_height=0):
    """挑高度在 [min_height, max_height] 内**最高**的档；max_height=0 表示不限上限。

    `--max-height` 是给**慢链路 / 建素材池**用的（2026-10-09）。此前 fetch 永远挑
    「≥门槛里的最高档」，于是 **4K 源被优先选中** —— ep010 那两条 85.1MB / 83.8MB
    就是这么烧掉的，而内容区只有 720×960（1080p 源裁出来还要再缩），4K 是纯浪费。

    上限只做**优先**、不做硬拒：若所有档都超上限（这条素材只有 4K），仍退回最高档，
    否则这条就白搜了（调用方会打 ⚠）。

    返回 (file dict | None, 是否只有低于 min_height 的档)。低清时仍把最高档带回来，
    是为了让调用方能报出「它其实只有 720p」这种有用的拒绝理由。
    """
    cands = []
    for q in QUALITIES:
        f = video.get("videos", {}).get(q) or {}
        if f.get("url"):
            cands.append(f)
    if not cands:
        return None, False
    cands.sort(key=lambda f: f["height"], reverse=True)   # 高 → 低
    pool = [f for f in cands if f["height"] >= min_height] if min_height else list(cands)
    if pool:
        if max_height:
            capped = [f for f in pool if f["height"] <= max_height]
            if capped:
                return capped[0], False
        return pool[0], False
    return cands[0], True


def search(args):
    key = _api_key(args)
    params = {
        "key": key, "q": args.query, "video_type": "film",
        "per_page": args.limit, "safesearch": "true",
        "min_duration": args.min_duration,
    }
    data = json.loads(_get(API + "?" + urllib.parse.urlencode(params)))
    rows = []
    low_res = 0
    warm = 0
    for v in data.get("hits", []):
        f, below = pick_file(v, args.min_height, args.max_height)
        if not f:
            continue
        if below:
            low_res += 1
            if not args.allow_low_res:
                continue
        # 色域前置（2026-10-09）：默认按暖橙标签粗筛 + 缩略图测色，`--no-color-gate` 关掉。
        # 为什么默认开：实测素材 CDN ~100KB/s，一条 1080 要 1~3 分钟，下完才被 glm check
        # 判红 = 带宽白烧；缩略图 187KB / 2.2s 就能判。
        hit = is_warm(v.get("tags", ""))
        if hit and not args.no_color_gate and not args.allow_warm:
            warm += 1
            continue
        if args.orientation == "landscape" and f["width"] < f["height"]:
            continue
        if args.orientation == "portrait" and f["width"] > f["height"]:
            continue
        rows.append((v, f))
    if not rows:
        sys.exit("0 命中（min-duration=%ds，min-height=%dpx；被高度门槛挡掉 %d 条、"
                 "被暖橙标签挡掉 %d 条；确要用加 --allow-low-res / --allow-warm）"
                 % (args.min_duration, args.min_height, low_res, warm))
    print("%-8s %-6s %-11s %-24s %s" % ("id", "时长", "最高档", "标签", ""))
    for v, f in rows:
        q = "4K" if f["width"] >= 3840 else ("%dx%d" % (f["width"], f["height"]))
        flag = "  ⚠低于门槛" if f["height"] < args.min_height else ""
        if is_warm(v.get("tags", "")):
            flag += "  ⚠暖橙标签"
        print("%-8d %-5ds %-11s %-24s %s%s" % (
            v["id"], v["duration"], q, v.get("tags", "")[:22], v["pageURL"], flag))
    if warm:
        print("\n被暖橙标签筛掉 %d 条（--allow-warm 列出来看）。" % warm)
    if args.check_color:
        print("逐条缩略图测色（前置判据，硬判据仍是 glm check）:")
        for v, f in rows:
            ok, note = precheck(v.get("tags", ""), (f.get("thumbnail") or ""),
                                 v["id"], label="pixabay_%d" % v["id"])
            print("  %s %-8d %s" % ("✓" if ok else "✗", v["id"], note))
    print("\n下一步: python fetch_pixabay.py fetch <id...> -o <目录>")


def _norm_episode(s):
    """把 --episode 的输入统一成 `epNNN`（接受 `11` / `ep11` / `ep011` / `EP011`）。"""
    s = (s or "").strip().lower()
    if not s:
        return ""
    m = re.fullmatch(r"(?:ep)?0*(\d+)", s)
    return "ep%03d" % int(m.group(1)) if m else s


def fetch(args):
    key = _api_key(args)
    os.makedirs(args.out, exist_ok=True)
    # 入库集口径（2026-10-09 补）：显式 --episode 优先，否则从 -o 路径里的 epNNN 段推。
    # 两者都拿不到 → 台账第 7 列写空 → glm check 的跨集查重把「未填」误判成「来自别集」
    # → 报假警。ep010 实测：素材下到 visual/_sea_candidates（候选池）就是这种，
    # 当时只能事后手工回填 10 行。**别再依赖「下对目录」这个隐含前提。**
    ep = _norm_episode(args.episode) or episode_of(args.out)
    if not ep:
        print("⚠ 入库集推不出：--episode 没给，-o 目录 %s 里也没有 epNNN 段。\n"
              "  台账「入库集」列会留空 → glm check 跨集查重会报假警。\n"
              "  修法二选一：把素材下到 episodes/epNNN/visual/clips，或显式 --episode epNNN。"
              % args.out)

    # ---- 第一段：收集待下载清单（**并发**，2026-10-09 改）----
    # 这一段全是小请求（元数据 1 次 + 缩略图判色 1 次/条），但它才是**真瓶颈**：
    # 实测单条判色 ~8s（拉 187KB 缩略图 + 测色），串行 800 条要 110 分钟；
    # 而 API 被内置限流串在 0.7s/条（Pixabay 100 请求/60s 的硬约束）。
    # 两者**可以重叠** —— API 排队等额度时，别的线程在判色。于是并发后总耗时收敛到
    # max(API 串行, 判色并行)，比串行快数倍。这段**不吃带宽**（正文下载在第二段）。
    todo = []      # 待下载：盘上还没有的
    relog = []     # 已在盘上、但台账缺行：只补账，不重下

    def _collect_one(vid):
        """跑完一条的 元数据→档位→朝向→判色，返回 (kind, payload, msg)。"""
        warns = []
        out_i = os.path.join(args.out, "pixabay_%d.mp4" % vid)

        def done(kind, payload, tail=''):
            return kind, payload, '\n'.join(warns + ([tail] if tail else []))

        on_disk = (os.path.exists(out_i) and not args.force
                   and os.path.getsize(out_i) > 0)
        # 已下好**且已入账** → 跳过，一个 API 都不调（断点续传的常态路径，省额度）
        if on_disk and row_of_source(args.ledger, vid):
            return done('skip', None, "已存在，跳过: %s（--force 重下）" % out_i)
        # 走到这里只有两种：① 从没下过 ② 下了但没入账（上次被杀在收尾段之前）。
        # ② 必须补账 —— 素材进 clips/ 会撞 ep010 起的「没入账」阻塞判据。
        try:
            data = json.loads(_get(API + "?key=%s&id=%d" % (key, vid)))
        except Exception as e:
            return done('skip', None, "跳过 %d：元数据请求失败（%s）" % (vid, str(e)[:60]))
        hits = data.get("hits", [])
        if not hits:
            return done('skip', None, "跳过 %d：查无此视频" % vid)
        v = hits[0]
        f, below = pick_file(v, args.min_height, args.max_height)
        if not f:
            return done('skip', None, "跳过 %d：没有可用档位" % vid)
        if args.max_height and f["height"] > args.max_height:
            warns.append("  ⚠ %d 只有 %dx%d（超 --max-height %d）—— 退而取之，体积可能偏大"
                         % (vid, f["width"], f["height"], args.max_height))
        if below:
            if not args.allow_low_res:
                return done('skip', None,
                            "跳过 %d：%dx%d 低于高度门槛 %dpx（style-pack 第 3 层第 1 条；"
                            "确要用加 --allow-low-res）"
                            % (vid, f["width"], f["height"], args.min_height))
            warns.append("  ⚠ %d 最高只有 %dx%d，低于门槛 %dpx（--allow-low-res 放行）"
                         % (vid, f["width"], f["height"], args.min_height))
        if (args.orientation == "landscape") != (f["width"] >= f["height"]):
            warns.append("  ⚠ %d 是 %s，与 --orientation %s 不符（竖屏源裁 3:4 会用到全部宽度，"
                         "横向余量那条说法不成立）"
                         % (vid, "竖版" if f["height"] > f["width"] else "横版",
                            args.orientation))
        # 色域前置：缩略图（真实帧）先判，判不过就别下 1~3 分钟的正文。
        # 已在盘上的补账项不判色 —— 文件都下完了，判色改变不了任何事。
        if not on_disk and not args.no_color_gate:
            ok, note = precheck(v.get("tags", ""), (f.get("thumbnail") or ""),
                                vid, label="pixabay_%d" % vid)
            if not ok:
                if not args.allow_offcolor:
                    return done('skip', None,
                                "跳过 %d：%s（确要用加 --allow-offcolor 绕过前置；"
                                "硬判据仍是 glm check）" % (vid, note))
                warns.append("  ⚠ 色域前置没通过但放行：%s" % note)
            else:
                warns.append("  色域前置 %s" % note)
        if args.dry_run:
            # 只筛不下的出口：合格 id 打到 stdout（`OK <id>`），
            # 供慢链路先出清单、再拿清单去本机下载。判色只拉缩略图，不吃带宽。
            return done('ok', None, "OK %d" % vid)
        if on_disk:
            return done('relog', (vid, v, f, out_i))
        if os.path.exists(out_i):
            # 只剩 0 字节空壳（非空的已被 on_disk 归为 relog）。旧版整读进内存被中断
            # 会留下这种壳：文件名在、内容 0 字节。只判「存在」会当成「已下好」跳过，
            # 0 字节 mp4 进 assemble 必炸，而且是**静默**的（2026-10-09 ep010 踩到）。
            warns.append("  0 字节空壳（上次中断残留），重下: %s" % out_i)
        return done('todo', (vid, v, f, out_i))

    # 并发度独立于 --jobs（那段是**带宽**并发，这段是**小请求**并发，两者不该互相牵连）。
    cjobs = max(1, int(os.environ.get("PIXABAY_COLLECT_JOBS", "8")))
    print("收集 %d 条（判色并发 %d；API 仍受 %.1fs/次 限流）..."
          % (len(args.ids), cjobs, _API_MIN_INTERVAL))
    with ThreadPoolExecutor(max_workers=cjobs) as ex:
        # ex.map 保序：输出与传入 id 顺序一致，日志可读、`OK <id>` 可 grep
        for kind, payload, msg in ex.map(_collect_one, args.ids):
            if msg:
                print(msg)
            if kind == 'todo':
                todo.append(payload)
            elif kind == 'relog':
                relog.append(payload)

    if not todo and not relog:
        if args.dry_run:
            print("\n（--dry-run：只判色、没下任何文件。上面 `OK <id>` 那些行就是合格清单）")
        else:
            print("\n没有要下载的文件。")
        return

    # ---- 第二段：并发下载（唯一吃带宽的环节）----
    jobs = max(1, args.jobs)
    print("\n下载 %d 个文件（--jobs %d）..." % (len(todo), jobs))
    got = {}

    def _one(item):
        vid_i, _v, f_i, out_i = item
        n_i, _dt = _download(f_i["url"], out_i)
        return vid_i, n_i

    t_all = time.time()
    with ThreadPoolExecutor(max_workers=jobs) as ex:
        for fu in as_completed([ex.submit(_one, t) for t in todo]):
            vid_i, n_i = fu.result()
            got[vid_i] = n_i
            print("  ✓ pixabay_%d.mp4  %.1f MB" % (vid_i, n_i / 1048576.0))
    wall = time.time() - t_all
    total = sum(got.values())
    # 每次都把实测吞吐打出来 —— 抓一集就是一次测量，不必再专门去测网速。
    print("  合计 %.1f MB / %.1fs → 聚合 %.0f KB/s"
          % (total / 1048576.0, wall, total / 1024.0 / max(wall, 0.01)))

    # ---- 第三段：串行收尾（探时长 + 记台账）----
    # 台账是 open(path, "a") 追加写，**绝不能并发**：两个线程同时 append 会把行写串，
    # 台账一乱，跨集查重（glm check 的素材审计）就失效了。
    if relog:
        print("\n补记台账 %d 条（已在盘上、此前未入账）..." % len(relog))
    for vid, v, f, out in todo + relog:
        dur = probe_duration(out)
        print("  pixabay_%d.mp4 实测时长 %ss（低于单段时长门槛会被 assemble 告警）"
              % (vid, dur))
        wrote, dup = append_ledger(args.ledger, "pixabay_%d.mp4" % vid, vid,
                                   f["width"], f["height"], dur, f["url"],
                                   v["pageURL"], ep)
        if dup:
            from asset_ledger import episode_col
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
    ap.add_argument("--api-key", help="或环境变量 PIXABAY_API_KEY")
    sub = ap.add_subparsers(dest="cmd", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--min-height", type=int, default=MIN_HEIGHT_DEFAULT,
                        help="高度门槛，默认 %d（style-pack 第 3 层第 1 条）"
                             % MIN_HEIGHT_DEFAULT)
    common.add_argument("--max-height", type=int, default=0,
                        help="高度上限，0 = 不限（保持现行为）。用来**拒收 4K** —— "
                             "fetch 原本挑「≥门槛里的最高档」，4K 源会被优先选中"
                             "（ep010 两条 85MB 白烧）。建池子/慢链路建议 --max-height 1080。"
                             "只做优先，不做硬拒：全档都超上限时仍退回最高档并打 ⚠")
    common.add_argument("--allow-low-res", action="store_true",
                        help="放行低于门槛的素材（会打 ⚠，台账照记）")
    common.add_argument("--allow-warm", action="store_true",
                        help="search：连暖橙标签（sunset/dusk…）的一起列出来")
    common.add_argument("--allow-offcolor", action="store_true",
                        help="fetch：色域前置判不过也照下（会打 ⚠，glm check 仍然拦）")
    common.add_argument("--no-color-gate", action="store_true",
                        help="完全关掉色域前置（标签 + 缩略图测色都不做）")

    p = sub.add_parser("search", parents=[common], help="搜候选（1 次 API 请求）")
    p.add_argument("--check-color", action="store_true",
                   help="逐条拉缩略图测色相（前置判据；默认只按标签粗筛，不额外花请求）")
    p.add_argument("query")
    p.add_argument("--orientation", default="landscape",
                   choices=["landscape", "portrait"],
                   help="客户端过滤。默认横版只是裁竖屏内容区的取法，画质卡的是 --min-height")
    p.add_argument("--min-duration", type=int, default=12,
                   help="成片单段 ≥10s，留余量默认 12")
    p.add_argument("--limit", type=int, default=20)
    p.set_defaults(fn=search)

    p = sub.add_parser("fetch", parents=[common], help="按 id 下载最高可用档（≥门槛）")
    p.add_argument("ids", nargs="+", type=int)
    p.add_argument("-o", "--out", default=".")
    p.add_argument("--episode", default=None,
                   help="入库集（如 ep011 或 11）；缺省从 -o 路径里的 epNNN 段推。"
                        "两者都拿不到 → 台账「入库集」列留空 → glm check 跨集查重报假警")
    p.add_argument("--orientation", default="landscape",
                   choices=["landscape", "portrait"],
                   help="期望朝向；实际下到的档与之不符时打 ⚠（真正的过滤在 search）")
    p.add_argument("--ledger", default=LEDGER_DEFAULT,
                   help="全局台账，默认 %(default)s")
    p.add_argument("--jobs", type=int, default=4,
                   help="并发下载数，默认 %(default)s（1 = 退回串行）。"
                        "收益取决于链路怎么限速，跑完会打印实测聚合吞吐 —— "
                        "见 references/素材源速度调研.md")
    p.add_argument("--force", action="store_true")
    p.add_argument("--dry-run", action="store_true",
                   help="只跑前置判色、**不下载** —— 慢链路 / Agent 环境下先筛出「合格清单」，"
                        "再把清单丢到本机下载。输出 `OK <id>` 行（可 grep 提取）。")
    p.set_defaults(fn=fetch)

    p = sub.add_parser("sheet", help="抽帧联系表（必做的人工筛片步骤）")
    p.add_argument("path")
    p.set_defaults(fn=sheet)

    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
