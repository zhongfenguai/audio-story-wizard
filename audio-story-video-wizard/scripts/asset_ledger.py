#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""素材抓取脚本的公共约定 —— 高度门槛 + 全局台账（fetch_pexels/fetch_pixabay 共用）。

为什么要公共化（2026-10-08）：
  1. **高度门槛**：3:4 竖屏内容区是从源帧**高度**上取的，横屏 720p 裁完只能取中缝
     再放大，画质天花板不是调色能救的。门槛定 1080，见 `references/style-pack.md`
     第 3 层第 1 条。
     ⚠️ 本注释 2026-10-08 前写过「三个源里只有 Mixkit 拿不出 1080」—— **是错的**，
     害下一集去要 Pexels key。实测：Mixkit 的 1080 按素材逐条分，分类页 JSON-LD 的
     `VideoObject.contentUrl` 指到 `-1080.mp4` 就有真 1920x1080（ep010 扫 40 个分类
     捞到 257 条）。查法见 runbook §4，别因为这条旧注释绕道。
  2. **全局台账**：以前 --ledger 是可选的、且逐集各写各的，结果 ep008/ep009 那批
     素材连来源 id 都没留下，跨集复用同一个 id 根本查不出来。改成默认就写，
     落在仓库里唯一一份 markdown，`glm check` 的素材审计读的就是它。
"""
import os
import re

# 与 style-pack.md 第 3 层第 1 条同一个数
MIN_HEIGHT_DEFAULT = 1080

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEDGER_DEFAULT = os.path.join(_ROOT, "references", "素材台账.md")

HEADER = """# 素材台账（实拍视频入库记录）

> 由 `scripts/fetch_pexels.py` / `scripts/fetch_pixabay.py` 下载时自动追加，
> 手工入库（Mixkit 等）也照同一格式补一行。列宽不要改，`glm check` 按 `|` 切。
>
> 用途只有一件：**跨集查重复用**。两件事别混：**单号内复用一条 = 画面辨识度**问题
> （不构成平台同质化 —— 官方定义要「长期 + 高度重合 + 未形成独立新作品」三要件同时成立）；
> **两个号共用素材源 = 真红线**（矩阵号规则，见 `多账号发布.md`）。

| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |
|---|---|---|---|---|---|---|
"""


def append_ledger(path, filename, source_id, width, height, duration, link, page, episode=""):
    """记一行台账；**同一个源 id 只留一行**。返回 (实际路径, 已存在的那一行 | None)。

    为什么必须判重（待办 #20，2026-10-09 ep010 实案）：`glm check` 的跨集查重是按台账行数的 ——
    同一 id 写两行 = 「本集出现 2 次」= 直接撞「每个素材全片只用一次」那条**阻塞**判据，
    出片被拦住，只能手工删行。追加式写入不判重，等于每集都要人记得清台账。
    """
    dup = row_of_source(path, source_id)
    if dup:
        return path, dup
    is_new = not os.path.exists(path)
    line = "| %s | %s | %dx%d | %ss | `%s` | %s | %s |" % (
        filename, source_id, width, height, duration, link, page, episode)
    d = os.path.dirname(path)
    if d:
        os.makedirs(d, exist_ok=True)
    with open(path, "a", encoding="utf-8") as fp:
        if is_new:
            fp.write(HEADER)
        fp.write(line + "\n")
    return path, None


def source_id_col(line):
    """台账行 → 源 id 字符串（拿不到返回 None）；glm check 的跨集复用判据用。"""
    cells = _cells(line)
    if cells is None:
        return None
    return cells[1].strip("`")


def episode_col(line):
    """台账行 → 入库集（拿不到返回 None）。重复记账时用它说清"哪一集已经用过了"。"""
    cells = _cells(line)
    if cells is None:
        return None
    return cells[6] or None


def _cells(line):
    """台账行 → 7 列；表头/分隔行/说明段返回 None。"""
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    if len(cells) < 7 or cells[0].startswith("---") or cells[0] in ("文件", ""):
        return None
    return cells


def row_of_source(path, source_id):
    """台账里已有该源 id → 返回那一行原文，否则 None（用于拒绝重复入账）。"""
    if not os.path.exists(path):
        return None
    want = str(source_id).strip()
    with open(path, encoding="utf-8") as fp:
        for line in fp:
            if source_id_col(line) == want:
                return line.rstrip("\n")
    return None


def episode_of(out_dir):
    """从下载目录名反推入库集（…/episodes/ep007/visual/clips → ep007）。"""
    for part in reversed(os.path.normpath(out_dir).split(os.sep)):
        if re.fullmatch(r"ep\d+", part):
            return part
    return ""
