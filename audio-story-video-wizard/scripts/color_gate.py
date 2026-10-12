#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""选材端色域前置判据 —— 抓素材的两个 fetch 脚本共用。

为什么要有这个文件（2026-10-09）：
  色域基线的判据原来**只在成品端**（`glm check` ⑤b 逐段素材实测）。而基线自己写的原则是
  「主杠杆是选材，判据拦在素材层」（见 `project.mjs::COLOR_BASELINE` 注释）。
  实测素材 CDN 约 100KB/s，一条 1080 要下 1~3 分钟 —— 下完才被 check 判红，带宽和时间全白烧。
  图库 API 每条都带 `thumbnail`（那条视频的真实帧，187KB / 2.2s），所以**下载前先测缩略图**。

🔴 分工（单一真相源，别在这里加阈值）：
  - 色相窗口 / 明度下限 / 饱和区间：**只有** `cli/lib/project.mjs::COLOR_BASELINE` 一份。
    本文件只调 `node cli/glm.mjs color --json`，读它返回的 `ok` 与 `reasons`，不自己比大小。
  - 暖橙标签过滤：**只有本文件一份**（`WARM_TAGS`），依据是 2026-10-09 抓 15 条海素材的实测
    （只按「海」搜，捞回来一半是日落；`calm sea horizon` 的第 1 条就是日落）。
    它是**前置粗筛**，不是判据 —— 缩略图测出色相合格但正文是日落的情况仍然有，
    最终把关的还是 `glm check`。
  - 缩略图测的到底是首帧，不是全片：所以这里判不过只说明"大概率偏色"，判过了也不等于全片合格。
"""
import json
import os
import subprocess
import tempfile
import urllib.request

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "Chrome/120.0 Safari/537.36")

GLM = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                    "..", "cli", "glm.mjs"))

# 标签里出现这些词 = 大概率暖橙（日落/日出/黄昏那一挂）。实测见文件头。
WARM_TAGS = ("sun", "sunset", "sunrise", "dawn", "dusk", "evening", "twilight",
             "golden hour", "sunny")

THUMB_CACHE = os.path.join(tempfile.gettempdir(), "glm-thumb-color")


def is_warm(tags):
    """tags 是逗号分隔字符串（Pixabay）或列表（Pexels）。命中暖橙词返回命中的那个词。"""
    if not tags:
        return None
    if isinstance(tags, (list, tuple)):
        words = [str(t).strip().lower() for t in tags]
    else:
        words = [w.strip().lower() for w in str(tags).replace(";", ",").split(",")]
    for w in WARM_TAGS:
        if w in words or any(w in x for x in words if len(w) > 5):
            return w
    return None


def thumb_path(url, key):
    """缩略图落到本地缓存，返回路径（已存在就不重下）。失败返回 None。

    传本地已存在的文件路径也直接放行 —— 判据只对"色相怎么测"负责，不负责文件从哪来。
    """
    if os.path.exists(url):
        return url
    os.makedirs(THUMB_CACHE, exist_ok=True)
    ext = os.path.splitext(url.split("?")[0])[1] or ".jpg"
    p = os.path.join(THUMB_CACHE, "%s%s" % ("".join(c for c in str(key) if c.isalnum()), ext))
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return p
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=45) as r:
            blob = r.read()
    except Exception as e:
        print("  ⚠ 缩略图拉取失败（%s）—— 这条跳过色域前置，由 glm check 兜底" % e)
        return None
    with open(p, "wb") as fp:
        fp.write(blob)
    return p


def measure(path):
    """跑 `glm color --json`，返回 {ok, reasons, hue, value, sat} 或 None（测不了）。

    ⚠️ 路径必须在 `--json` **之前**：`parseArgs` 会把 `--flag 后面那个非 -- 令牌`当它的值
    （`color --json <路径>` 会解析成 json=<路径>、位置参数为空 → 直接报用法）。
    """
    if not path:  # thumb_path 拉失败返回 None（网络超时等），别让 subprocess 拿 None 崩掉
        return None
    try:
        res = subprocess.run(["node", GLM, "color", path, "--json"],
                             capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.SubprocessError) as e:
        print("  ⚠ 调 glm color 失败（%s）—— 前置判据不可用，由 glm check 兜底" % e)
        return None
    if res.returncode != 0 or not res.stdout.strip():
        print("  ⚠ glm color 没有输出（node 缺失？）—— 由 glm check 兜底：%s"
              % (res.stderr or "").strip()[:160])
        return None
    rows = json.loads(res.stdout.strip().splitlines()[-1])
    return rows[0] if rows else None


def precheck(tags, thumb_url, key, label=""):
    """两条前置粗筛 → (ok, 说明)。

    ok=False 时调用方**默认不下载**（`--allow-offcolor` / `--allow-warm` 才放行）。
    测不了缩略图按放行处理 —— 前置只是省带宽，硬判据永远是 `glm check`。
    """
    warm = is_warm(tags)
    if warm:
        return False, "标签命中暖橙词 `%s`（2026-10-09 实测：搜海不带 sunset 也会捞到日落）" % warm
    if not thumb_url:
        return True, "无缩略图，未做色域前置"
    p = thumb_path(thumb_url, key)
    if not p:
        return True, "缩略图拉不下来，未做色域前置"
    m = measure(p)
    if not m:
        return True, "缩略图测色失败，未做色域前置"
    if m.get("hue") is None:
        return True, "缩略图过暗/测不出色相，未做色域前置（%s）" % label
    if not m.get("ok"):
        return False, "缩略图 hue %.0f° 明度 %.2f 饱和 %.2f —— %s" % (
            m["hue"], m["value"], m["sat"], "；".join(m.get("reasons") or []))
    return True, "缩略图 hue %.0f° 明度 %.2f 饱和 %.2f ✓" % (
        m["hue"], m["value"], m["sat"])
