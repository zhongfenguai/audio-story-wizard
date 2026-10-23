#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""素材下载前测量缩略图；色域规则直接复用当前项目的 glm color。"""
import json
import os
import subprocess
import tempfile
import urllib.request

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "Chrome/120.0 Safari/537.36")

GLM = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                    "..", "cli", "glm.mjs"))

THUMB_CACHE = os.path.join(tempfile.gettempdir(), "glm-thumb-color")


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


def precheck(thumb_url, key, label=""):
    """按本集调色板测缩略图；测量不可用时留给成品检查，不按标签推断颜色。"""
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
