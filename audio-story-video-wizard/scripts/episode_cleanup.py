#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""分期清理 —— 把**已出片**集的「过程垃圾」交还磁盘。

为什么要有它：episodes/ 八集吃掉 1.8G，实测可分成三块（2026-10-09 演练数据）：
  · preview.mp4 与母片**逐字节重复** 192M  ← 七集都存了两份，纯冗余
  · 进片素材 visual/clips 约 730M        ← 片子已定版后，只有重剪才用得到
  · 渲染缓存 .cache/assemble 约 155M     ← 可重建，代价是重跑编码
真正「下载后没选上」的候选池只有 ep010 一集（303M，且它还没定版 —— 按纪律跳过）。
当年把这几类混着叫「素材垃圾」，一清就会发现大头的性质完全不同，所以分级是必须的。

三条纪律（照 personal-files-safety 与产线惯例）：
  1. **只清已完成的集** —— 判据 `renders/<stem>.mp4` 存在（= 跑过 `glm render`）。
     还在做的集（有 preview 没母片）一律跳过：它的候选池可能还在挑，删了要重下。
  2. **默认 dry-run**；真要删加 `--apply`，且**走废纸篓**（`~/.Trash/glm-clean-<时间戳>/`
     保留相对路径），删错能捞回来。
  3. **白名单写死在前缀匹配里**：共享资产（voice-cache / sfx）、素材台账、Chrome profile、
     每集的剧本·音频·字幕·封面·母片 —— 参数怎么传都不动。

分级（默认只做 T1 + T2）：

  T1 过程垃圾  候选池 `_*`、`_unused`/`clips_unused`、`renders/_diag`、`_sfx-compare`、
              `frames`、`filtergraph.txt`、`AB-*.mp4`                → 无损，删
  T2 重复副本  `preview.mp4` 与母片 md5 相同 → 删（`--relink` 改成符号链接，两条路径仍在）
  T3 需点头    进片素材 `clips/`、老集 `ai/`·`images/`、`.cache/assemble` → 加 `--clips` 才动
  T4 只报告    benchmarks / voice-auditions / douyin `out·deep`        → 从不删

⚠️ ep < 10 的老集没有台账（入库时改了中文名、没记来源 id）：它们的 `clips_unused`
   删掉就真没了。所以老集的上限只到 T2，`clips_unused` 归 T3 由人点头。

用法：
  python3 scripts/episode_cleanup.py                      # 看一眼（只读）
  python3 scripts/episode_cleanup.py --apply              # 清 T1 + T2
  python3 scripts/episode_cleanup.py --apply --relink     # preview 改成符号链接
  python3 scripts/episode_cleanup.py --apply --clips      # 连 T3 一起
  python3 scripts/episode_cleanup.py --only ep003,ep004   # 只处理点名的集（缺省=全部）
  python3 scripts/episode_cleanup.py --json               # 机器可读
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve()
SKILL_ROOT = HERE.parent.parent          # audio-story-video-wizard/
PROJ_ROOT = SKILL_ROOT.parent            # <repo>/
EPISODES_DEFAULT = PROJ_ROOT / "episodes"
TRASH_ROOT = Path.home() / ".Trash"

EP_RE = re.compile(r"^ep(\d+)$", re.IGNORECASE)
LEDGER_EPOCH_EP = 10                      # 与 cli/lib/assets.mjs 的 LEDGER_EPOCH_EP 同一个数

# 前缀白名单：命中即「永不列为删除项」。防御性——以下路径连 T3 都不许碰。
WHITELIST_PREFIXES = [
    SKILL_ROOT / "assets",
    SKILL_ROOT / "references",
    SKILL_ROOT / "cli",
    SKILL_ROOT / "tests",
    SKILL_ROOT / "episodes",
    PROJ_ROOT / "douyin-autopublish" / "profile",
    PROJ_ROOT / "douyin-autopublish" / "lib",
    PROJ_ROOT / "douyin-autopublish" / "bin",
]

# 每集内部「留下」的顶层项：作品组成部分，任何档位都不动。
KEEP_TOP = {"audio", "subtitles", "review", "writing-pack"}  # writing-pack 仅保护 ep041–049 旧集快照

TIER_ORDER = ["T1", "T2", "T2.5", "T3", "T4"]
TIER_LABEL = {
    "T1": "过程垃圾",
    "T2": "重复副本",
    "T2.5": "淘汰候选",
    "T3": "需点头",
    "T4": "只报告",
}


def human(n: int) -> str:
    for unit in ("B", "K", "M", "G"):
        if n < 1024 or unit == "G":
            return f"{n:.0f}{unit}" if unit == "B" else f"{n/1:.1f}{unit}"
        n /= 1024.0
    return f"{n:.1f}G"


def rel(p: Path) -> Path:
    """相对项目根；不在项目内时退回「去掉根目录的绝对路径」（--episodes 指到别处也能跑）。"""
    try:
        return p.relative_to(PROJ_ROOT)
    except ValueError:
        return Path(*p.parts[1:]) if len(p.parts) > 1 else Path(p.name)


def ep_of(p: Path) -> str:
    for part in reversed(p.parts):
        if EP_RE.match(part):
            return part
    return "?"


def du(path: Path) -> int:
    """目录或文件的字节数（软/硬链接不重复计）。"""
    try:
        if path.is_symlink():
            return 0
        if path.is_file():
            return path.stat().st_size
    except OSError:
        return 0
    total = 0
    for root, dirs, files in os.walk(path, followlinks=False):
        for f in files:
            fp = Path(root) / f
            try:
                if not fp.is_symlink():
                    total += fp.stat().st_size
            except OSError:
                pass
    return total


def md5(path: Path, chunk: int = 1 << 20) -> str | None:
    try:
        h = hashlib.md5()
        with open(path, "rb") as fp:
            while True:
                b = fp.read(chunk)
                if not b:
                    break
                h.update(b)
        return h.hexdigest()
    except OSError:
        return None


def sha256_file(path: Path, chunk: int = 1 << 20) -> str | None:
    """与 cache.mjs::hashFile、materials.json 同口径，链接化判据用它而非 md5。"""
    try:
        h = hashlib.sha256()
        with open(path, "rb") as fp:
            while True:
                b = fp.read(chunk)
                if not b:
                    break
                h.update(b)
        return h.hexdigest()
    except OSError:
        return None


def whitelisted(p: Path) -> bool:
    rp = p.resolve()
    for w in WHITELIST_PREFIXES:
        try:
            rp.relative_to(w.resolve())
            return True
        except ValueError:
            continue
    return False


class Item:
    __slots__ = ("tier", "path", "size", "reason", "action", "pending")

    def __init__(self, tier, path: Path, size: int, reason: str, action: str = "del",
                 pending: bool = False):
        self.tier = tier
        self.path = path
        self.size = size
        self.reason = reason
        self.action = action        # del | link
        self.pending = pending      # True = 属于「还没定版」的集，只预估不动手


def _selected_image_files(ep_dir: Path):
    """materials.json 里 status=selected 且落在 visual/images 下的文件。

    返回 None = 没有 materials.json（老集，沿用旧 T3）；返回空 set = 有台账但当前未选图。
    """
    mf = ep_dir / "visual" / "materials.json"
    if not mf.exists():
        return None
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except Exception:
        return None
    root = (ep_dir / "visual" / "images").resolve()
    out = set()
    for entry in data.get("assets", []):
        if entry.get("status") != "selected" or not entry.get("file"):
            continue
        try:
            path = (ep_dir / entry["file"]).resolve()
            path.relative_to(root)
        except (ValueError, OSError):
            continue
        out.add(path)
    return out


def _current_preview_version(ep_dir: Path) -> str:
    """**已采用封面**所属的预览版本；读不到返回空串（调用方据此保守处理）。

    为什么取封面的 `preview_version` 而不是 `preview-build.json` 的 `version`：
    封面候选组是「从某一版预览里挑帧」的产物，真正决定哪组还有用是**封面绑定在哪一版**。
    重跑 `glm assemble` 会让 build version 前进，但若没重出封面，旧候选组其实仍是
    当前封面那一版的取帧证据 —— 按 build 版本比对会把它误删。

    优先读 `renders/cover_manifest.json`（存在且带 preview_version）；
    缺失时退回构建记录（还没出封面的集，用最新预览版本最保守）。
    """
    try:
        cover = json.loads((ep_dir / "renders" / "cover_manifest.json").read_text(encoding="utf-8"))
        pv = cover.get("preview_version")
        if isinstance(pv, str) and pv:
            return pv
    except Exception:
        pass
    try:
        record = json.loads((ep_dir / ".cache" / "preview-build.json").read_text(encoding="utf-8"))
    except Exception:
        return ""
    version = record.get("version")
    return version if isinstance(version, str) else ""


def scan_episode(ep_dir: Path, eps_root: Path) -> tuple[list[Item], dict, list[tuple[str, str]]]:
    """扫一集，返回 (可清项, 统计, 跳过原因)。"""
    items: list[Item] = []
    name = ep_dir.name
    m = EP_RE.match(name)
    ep_num = int(m.group(1)) if m else 999
    stem = name
    renders = ep_dir / "renders"
    master = renders / f"{stem}.mp4"
    preview = renders / "preview.mp4"
    done = master.exists()
    legacy = ep_num < LEDGER_EPOCH_EP

    stats = {"dir": str(rel(ep_dir)), "done": done, "legacy": legacy,
             "master_mb": round(du(master) / 1048576, 1) if master.exists() else 0}
    # 固定保留清单：只用于「让你看见什么没被动」，删除侧永远不列它们
    kept = [f"{n}/" for n in sorted(KEEP_TOP) if (ep_dir / n).exists()]
    kept += [f for f in ("episode.yaml", "SCRIPT.md", "PROJECT_STATE.json") if (ep_dir / f).exists()]
    if master.exists():
        kept.append(f"renders/{stem}.mp4")
    if renders.is_dir():
        covers = sorted(p.name for p in renders.glob("cover_*") if p.is_file())
        if covers:
            kept.append(f"renders/cover_*×{len(covers)}")
    stats["kept"] = kept
    skipped: list[tuple[str, str]] = []
    if not done:
        skipped.append((name, f"未完成（没有 renders/{stem}.mp4）—— 候选池可能还在挑，整集跳过"))

    def add(tier, p: Path, reason, action="del"):
        if not p.exists() and not p.is_symlink():
            return
        if whitelisted(p):
            skipped.append((str(rel(p)), "命中白名单"))
            return
        # 未定版的集照扫不误，但标 pending —— 报告里单独一栏，永不参与 --apply
        items.append(Item(tier, p, du(p), reason, action, pending=not done))

    # ---------- T1 过程垃圾 ----------
    if (ep_dir / "visual").is_dir():
        for p in sorted((ep_dir / "visual").iterdir()):
            if p.name.startswith("_") and p.is_dir():
                add("T1", p, "候选池/未用目录（新流程已入台账，可按 id 重下）")
        for unused in (ep_dir / "visual" / "clips_unused", ep_dir / "visual" / "clips" / "_unused"):
            if unused.exists():
                if legacy:
                    add("T3", unused, "老集「没选上」的素材：无台账、删了不可恢复 —— 要清得点头")
                else:
                    add("T1", unused, "未选中的备用素材（台账里有源 id）")

    for p in (renders / "_diag", renders / "_sfx-compare", renders / "frames"):
        add("T1", p, "诊断/中间帧产物")
    for p in (renders / "filtergraph.txt",):
        add("T1", p, "调试用滤镜图")
    # 2026-10-26：原先只认 `AB-*.mp4`，但全仓库实际命名是 `ep0NN-bgm*.mp4` /
    # `preview-bgm*.mp4` / `*-flash*.mp4`（`AB-*.mp4` 一个都不存在），规则从未命中过。
    # 这类片的结论都已写进 episode.yaml（BGM 曲目/gain、快闪参数），留着只是占盘。
    if renders.is_dir():
        seen_ab: set[Path] = set()
        for pattern in ("AB-*.mp4", "*-bgm*.mp4", "preview-bgm*.mp4", "*-gain*.mp4",
                        "*-flash*.mp4"):
            for p in sorted(renders.glob(pattern)):
                if p in seen_ab or p.name == "preview.mp4":
                    continue
                if p.name == f"{stem}.mp4":
                    continue
                seen_ab.add(p)
                add("T1", p, "AB/调参对照片（结论已写进 episode.yaml）")
        # renders/prev/：BGM/开场迁移前的人工备份母带（ep033/034/035 各留一份，合计 118M）。
        # 结论已落进 episode.yaml，回滚只可能用到上一版，不必长期留全量。
        # 归 T2.5 而不是 T1 —— 它是人手放的「后悔药」，删不删由人决定。
        add("T2.5", renders / "prev", "迁移前旧版母带备份（结论已进 episode.yaml；保留最新一集即可）")

    # ---------- T2.5 淘汰候选（L1；review 内部只清这几个子目录）----------
    for rel_dir in ('review/materials/candidates', 'review/materials/previous-candidates',
                    'review/materials/rejected-by-visual-review'):
        add("T2.5", ep_dir / rel_dir, "候选/淘汰素材（L1，已定版后可清；需 --candidates）")
    # 2026-10-26：review/cover-candidates 此前完全没被覆盖（KEEP_TOP 把整个 review/ 锁死），
    # 实测全量已堆到 53M。只清**非当前版本**的组：目录名 = preview_version 前 16 位，
    # 与 .cache/preview-build.json 的 version 一致的那组是封面取帧的证据，必须留。
    current_cover_version = _current_preview_version(ep_dir)
    cover_cand = ep_dir / "review" / "cover-candidates"
    if cover_cand.is_dir():
        for group in sorted(p for p in cover_cand.iterdir() if p.is_dir()):
            if current_cover_version and group.name == current_cover_version[:16]:
                skipped.append((str(rel(group)), "当前预览版本的封面候选（取帧证据），不清理"))
                continue
            add("T2.5", group, "旧预览版本的封面候选（封面已按当前版本定稿；需 --candidates）")
    # BGM 试听：源曲都在 assets/bgm/candidates，make_audition.py 可完整重建。
    add("T2.5", ep_dir / "review" / "bgm-audition",
        "BGM 试听片段（源曲在 assets/bgm，可由 make_audition.py 重建；需 --candidates）")

    # ---------- T2 重复副本 ----------
    if done and preview.exists() and not preview.is_symlink():
        if md5(preview) and md5(preview) == md5(master):
            add("T2", preview, f"与母片 {stem}.mp4 逐字节相同（copyFileSync 的副本）", "del")
    # 老集没走 T1 的也允许 T2（上面 add 已按 done 过滤）

    # ---------- T3 需点头 ----------
    add("T3", ep_dir / "visual" / "clips", "进片素材（重剪才用得到；重抓 1~3 分钟/条）")
    add("T3", ep_dir / "visual" / "ai", "老流程的 AI 生图（画面一律实拍的铁律之前）")
    # 🔴 visual/images 不再整目录归 T3：ep026+ 的 materials.json selected.file 直接指向这里，
    # 整目录删掉等于删当前进片图，无法重剪（2026-10-24 存储治理方案已记该缺陷）。
    # 有 selected 记录 → T4 只报告、永不删；没有台账的老集才沿用旧 T3。
    images_dir = ep_dir / "visual" / "images"
    if images_dir.exists():
        mf = ep_dir / "visual" / "materials.json"
        selected = _selected_image_files(ep_dir)
        if selected:
            skipped.append((str(rel(images_dir)),
                            f"当前进片图 {len(selected)} 张（materials.json selected），不清理"))
        elif ep_num >= 26 or mf.exists():
            # ep026+ 起 visual/images 就是当前进片图（materials.json 可能缺失，见存储治理方案）；
            # 一律保守保留，只有建账前的老集才允许 T3 清理。
            skipped.append((str(rel(images_dir)),
                            "新流程进片图目录（ep≥26），按保守策略不清理"))
        else:
            add("T3", images_dir, "老流程的 AI 生图/配图（无当前选用记录）")
    for p in (ep_dir / "visual" / "prompts.json", ep_dir / "visual" / "prompts.md",
              ep_dir / "visual" / "template.md"):
        add("T3", p, "老流程的提示词/模板（已不再使用）")
    add("T3", ep_dir / ".cache" / "assemble", "渲染中间缓存（可重建，但要重跑编码）")

    return items, stats, skipped


def scan_shared() -> list[Item]:
    """T4：只报告不删（参考资料 / 抓来的对标 / 调试留档）。"""
    out: list[Item] = []
    dop = PROJ_ROOT / "douyin-autopublish" / "out"
    for p, why in (
        (PROJ_ROOT / "benchmarks", "对标样例（供选题参考）"),
        (PROJ_ROOT / "voice-auditions", "音色试听样本"),
        (dop / "deep", "抓取的对标作品（研究用，删了就没了）"),
        (dop / "bench", "发布链路压测留档"),
        (dop / "bench2", "发布链路压测留档"),
        (dop / "backup", "发布链路备份"),
    ):
        if p.exists():
            out.append(Item("T4", p, du(p), why, "keep"))
    if dop.is_dir():
        shots = [f for f in dop.iterdir()
                 if f.is_file() and f.suffix.lower() in (".png", ".jpg", ".jpeg")]
        if shots:
            out.append(Item("T4", dop, sum(du(f) for f in shots),
                            f"out/ 下散落的 {len(shots)} 张调试截图（表单自动化过程留档）", "keep"))
    return out


def trash(path: Path, stamp: str) -> Path:
    dest = TRASH_ROOT / f"glm-clean-{stamp}" / rel(path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(path), str(dest))
    return dest


# ---------------- 池内重复链接化（2026-10-26 存储治理） ----------------

def pool_index() -> dict[str, list[Path]]:
    """素材池文件名 → 候选路径列表。取自 assets/pool/*/，只索引文件。

    ⚠️ 必须是多重映射：不同 pack 之间会出现同名文件（当前池内已有
    COLOR.json / POOL.md / PEOPLE.json / CANDIDATES.txt 重名）。
    旧实现用 setdefault 取字母序第一个，其余同名文件被静默丢弃 ——
    当工程副本恰与「第二个」pack 的同名文件相同时，会误报「没有可链接项」。
    """
    idx: dict[str, list[Path]] = {}
    pool = SKILL_ROOT / "assets" / "pool"
    if not pool.is_dir():
        return idx
    for pack in sorted(pool.iterdir()):
        if not pack.is_dir():
            continue
        for f in sorted(pack.iterdir()):
            if f.is_file():
                idx.setdefault(f.name, []).append(f)
    return idx


def link_candidates(eps_root: Path, only: set[str]) -> list[tuple[Path, Path, str]]:
    """找出「与池内原件逐字节相同」的进片素材，返回 (工程内副本, 池内原件, sha256)。

    只处理 visual/images 与 visual/clips。内容一致才链接，池内没有或内容不同一律跳过。
    用 sha256 而非 md5，与 cache.mjs / materials.json 的口径一致。
    链接化不改变 previewInputs 指纹：treeFiles/statSync 跟随链接，读到的仍同一份内容。
    """
    idx = pool_index()
    if not idx:
        return []
    out: list[tuple[Path, Path, str]] = []
    for ep_dir in sorted(p for p in eps_root.iterdir() if p.is_dir() and EP_RE.match(p.name)):
        if only and ep_dir.name not in only:
            continue
        # 只处理已出片的集：未定版的集还会重跑 assemble，把它从「工程自持快照」
        # 变成「池引用」会让池的改动直接波及正在迭代的集。已出片的集不再 assemble，
        # 池依赖只影响低频率的重发路径。
        if not (ep_dir / "renders" / f"{ep_dir.name}.mp4").exists():
            continue
        for sub in ("images", "clips"):
            d = ep_dir / "visual" / sub
            if not d.is_dir():
                continue
            for f in sorted(d.iterdir()):
                if not f.is_file() or f.is_symlink():
                    continue
                dst_sig = sha256_file(f)
                if not dst_sig:
                    continue
                # 同名候选逐个比对，取第一个内容相同者（B1：不能只看字母序第一个）
                for src in idx.get(f.name, []):
                    if sha256_file(src) == dst_sig:
                        out.append((f, src, dst_sig))
                        break
    return out


def run_link(eps_root: Path, only: set[str], apply: bool) -> int:
    """把池内重复的进片素材替换成指向池原件的软链。默认 dry-run。"""
    pairs = link_candidates(eps_root, only)
    total = sum(du(f) for f, _, _ in pairs)
    print("=" * 74)
    print(f"  池内重复链接化  （{'执行' if apply else '演练 / 未改动任何文件'}）")
    print("=" * 74)
    if not pairs:
        print("\n没有与素材池逐字节相同的进片素材，无需链接化。")
        return 0
    by_ep: dict[str, list[tuple[Path, Path, str]]] = {}
    for f, src, sig in pairs:
        by_ep.setdefault(f.parent.parent.parent.name, []).append((f, src, sig))
    for ep, items in sorted(by_ep.items()):
        size = sum(du(f) for f, _, _ in items)
        print(f"\n  {ep}  {len(items)} 项  {human(size)}")
        for f, src, _ in items:
            print(f"    · {rel(f)}  →  pool/{src.parent.name}/{src.name}")
    if not apply:
        print(f"\n共 {len(pairs)} 项，可省 {human(total)}。加 --apply --link 执行。")
        print("提示：链接化后这些集对池内对应文件的删除/改名变得敏感 ——")
        print("      池内原件一旦被动，这些集的指纹会变化并需要重新 assemble 才能重发。")
        return 0
    failed = 0
    for f, src, want_sig in pairs:
        tmp = f.with_name(f.name + ".linktmp")
        bak = f.with_name(f.name + ".linkbak")
        try:
            # 先建临时软链，再原子替换：直接 unlink 后 symlink，
            # 中途失败（磁盘满/权限/相对路径异常）会把这个素材彻底丢掉。
            tmp.unlink(missing_ok=True)
            os.symlink(os.path.relpath(src, f.parent), tmp)
            # B2：比对与建链之间池内原件可能被换掉，替换前再核一次内容。
            if sha256_file(src) != want_sig:
                tmp.unlink(missing_ok=True)
                failed += 1
                print(f"  ✗ {rel(f)} —— 池内原件已被改动，跳过（不链接）", file=sys.stderr)
                continue
            # 原副本先改名暂存而非直接覆盖，替换后复验失败可回滚。
            bak.unlink(missing_ok=True)
            os.rename(f, bak)
            os.replace(tmp, f)
            if sha256_file(f) != want_sig:
                # 复验不符：回滚到原副本，绝不留一个内容已变的链接
                f.unlink(missing_ok=True)
                os.rename(bak, f)
                failed += 1
                print(f"  ✗ {rel(f)} —— 链接后内容不符，已回滚", file=sys.stderr)
                continue
            bak.unlink(missing_ok=True)
        except Exception as e:            # noqa: BLE001 —— 单条失败不中断
            failed += 1
            tmp.unlink(missing_ok=True)
            if bak.exists() and not f.exists():
                os.rename(bak, f)
            print(f"  ✗ {rel(f)} —— {e}", file=sys.stderr)
    print(f"\n完成：链接化 {len(pairs) - failed} 项，释放 {human(total)}，失败 {failed} 项。")
    print("回退：删掉这些软链，再从池内复制同名文件回来即可。")
    print("      若目录里残留 *.linktmp / *.linkbak（中断造成），可直接删除。")
    return 0 if failed == 0 else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="已出片集的过程垃圾清理（默认 dry-run）")
    ap.add_argument("--episodes", default=str(EPISODES_DEFAULT), help="分集根目录")
    ap.add_argument("--only", default="", help="只处理点名的集（逗号分隔，如 ep003,ep004）；缺省=全部")
    ap.add_argument("--apply", action="store_true", help="真的删（走废纸篓）")
    ap.add_argument("--clips", action="store_true", help="连 T3（进片素材等）一起")
    ap.add_argument("--candidates", action="store_true", help="连 T2.5（review/materials 候选与淘汰素材）一起")
    ap.add_argument("--relink", action="store_true", help="删 preview 后建软链指向母片")
    ap.add_argument("--link", action="store_true",
                    help="只做池内重复链接化：visual/images 与 visual/clips 中与素材池逐字节相同的文件改成软链")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    args = ap.parse_args()

    eps_root = Path(args.episodes).resolve()
    if not eps_root.is_dir():
        print(f"找不到分集目录：{eps_root}", file=sys.stderr)
        return 2

    only = {s.strip() for s in (args.only or "").split(",") if s.strip()}
    if only:
        present = {p.name for p in eps_root.iterdir()
                   if p.is_dir() and EP_RE.match(p.name)}
        unknown = sorted(only - present)
        if unknown:
            print(f"--only 里有不存在的集：{'、'.join(unknown)}"
                  f"（可选：{'、'.join(sorted(present))}）", file=sys.stderr)
            return 2

    # --link 是独立动作（只做链接化，不参与删除分档），先分流。
    if args.link:
        return run_link(eps_root, only, args.apply)

    tiers_on = {"T1", "T2"} | ({"T2.5"} if args.candidates else set()) | ({"T3"} if args.clips else set())

    all_items: list[Item] = []
    stats_rows = []
    all_skipped: list[tuple[str, str]] = []
    for ep in sorted(eps_root.iterdir()):
        if not ep.is_dir() or not EP_RE.match(ep.name) or ep.name.startswith("."):
            continue
        if only and ep.name not in only:
            continue
        items, st, sk = scan_episode(ep, eps_root)
        all_items.extend(items)
        stats_rows.append(st)
        all_skipped.extend(sk)

    shared = scan_shared()

    ready = [i for i in all_items if not i.pending]
    pending = [i for i in all_items if i.pending]
    doable = [i for i in ready if i.tier in tiers_on]
    holding = [i for i in ready if i.tier not in tiers_on]
    total_do = sum(i.size for i in doable)
    total_hold = sum(i.size for i in holding)
    total_pending = sum(i.size for i in pending)
    total_t4 = sum(i.size for i in shared)

    if args.json:
        print(json.dumps({
            "do": [{"tier": i.tier, "path": str(rel(i.path)),
                    "mb": round(i.size / 1048576, 1), "reason": i.reason} for i in doable],
            "hold": [{"tier": i.tier, "path": str(rel(i.path)),
                      "mb": round(i.size / 1048576, 1)} for i in holding],
            "pending": [{"tier": i.tier, "path": str(rel(i.path)),
                         "mb": round(i.size / 1048576, 1)} for i in pending],
            "report": [{"path": str(rel(i.path)),
                        "mb": round(i.size / 1048576, 1), "note": i.reason} for i in shared],
            "total_do_mb": round(total_do / 1048576, 1),
            "total_hold_mb": round(total_hold / 1048576, 1),
            "total_pending_mb": round(total_pending / 1048576, 1),
        }, ensure_ascii=False, indent=2))
        return 0

    # ---------------- 打印 ----------------
    print("=" * 74)
    print(f"  分集产物清理  {'（演练 / 未删除任何东西）' if not args.apply else '（真删 → 废纸篓）'}")
    if only:
        print(f"  范围：{'、'.join(sorted(only))}（其余集不动）")
    print("=" * 74)

    print("\n【各集状态】")
    for r in stats_rows:
        flag = "已完成" if r["done"] else "进行中"
        era = "存量(ep<10)" if r["legacy"] else "新流程"
        print(f"  {r['dir']:<18} {flag:<6} {era:<12} 母片 {r['master_mb']}M")
        if r["kept"]:
            print(f"      保留：{' · '.join(r['kept'])}")

    for tier in TIER_ORDER:
        rows = [i for i in doable if i.tier == tier] if tier in tiers_on else \
               [i for i in holding if i.tier == tier]
        if tier == "T4":
            rows = shared
        if not rows:
            continue
        on = tier in tiers_on
        tag = "将清理" if on and args.apply else ("待清理" if on else "本次不动")
        print(f"\n【{tier} {TIER_LABEL[tier]}】{tag} · {len(rows)} 项 · {human(sum(r.size for r in rows))}")
        for i in sorted(rows, key=lambda x: -x.size):
            mark = "→" if on else "·"
            print(f"  {mark} {human(i.size):>7}  {rel(i.path)}")
            print(f"      {i.reason}")

    if all_skipped:
        print(f"\n【跳过 / 保护】{len(all_skipped)} 项")
        for p, why in all_skipped[:12]:
            print(f"  · {p} —— {why}")
        if len(all_skipped) > 12:
            print(f"  …… 另有 {len(all_skipped) - 12} 项")

    if pending:
        by_ep: dict[str, int] = {}
        for i in pending:
            key = ep_of(i.path)
            by_ep[key] = by_ep.get(key, 0) + i.size
        print(f"\n【未定版集 · 只预估】{human(total_pending)}（"
              + "、".join(f"{k} {human(v)}" for k, v in sorted(by_ep.items())) + "）")
        print("  说明：这些集还没有 renders/<集>.mp4（片子未定版），候选池可能还在挑 —— "
              "本脚本一律跳过，定版后再跑就自动纳入。")

    print("\n" + "=" * 74)
    print(f"  本次可回收：{human(total_do)}   （T3 未开：{human(total_hold)}）")
    print(f"  未定版集预售：{human(total_pending)}   （定版后自动可清）")
    print(f"  参考目录留置：{human(total_t4)}（T4，从不删）")
    print("=" * 74)

    if not args.apply:
        print("\n演练完成，没有动任何文件。确认清单后加 --apply 执行（删除进废纸篓，可恢复）。")
        return 0

    # ---------------- 执行 ----------------
    if not doable:
        print("\n没有可清项。")
        return 0

    stamp = time.strftime("%Y%m%d-%H%M%S")
    print(f"\n开始清理 → 废纸篓 {TRASH_ROOT / ('glm-clean-' + stamp)}")
    failed = 0
    for i in sorted(doable, key=lambda x: -x.size):
        try:
            if i.tier == "T2" and args.relink:
                stem = i.path.parent.parent.name
                i.path.unlink()
                os.symlink(f"{stem}.mp4", i.path)
                print(f"  ✓ 软链 {rel(i.path)} → {stem}.mp4")
            else:
                trash(i.path, stamp)
                print(f"  ✓ {rel(i.path)}  ({human(i.size)})")
        except Exception as e:            # noqa: BLE001 —— 单条失败不打断其余
            failed += 1
            print(f"  ✗ {rel(i.path)} —— {e}", file=sys.stderr)

    print(f"\n完成：回收 {human(total_do)}，失败 {failed} 项。")
    print(f"后悔药：把 {TRASH_ROOT / ('glm-clean-' + stamp)} 里的内容移回原位即可。")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
