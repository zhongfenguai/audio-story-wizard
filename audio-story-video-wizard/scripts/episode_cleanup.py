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
KEEP_TOP = {"audio", "subtitles", "review", "writing-pack"}

TIER_ORDER = ["T1", "T2", "T3", "T4"]
TIER_LABEL = {
    "T1": "过程垃圾",
    "T2": "重复副本",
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
    if renders.is_dir():
        for p in renders.glob("AB-*.mp4"):
            add("T1", p, "AB 对照片（结论已写进 episode.yaml）")

    # ---------- T2 重复副本 ----------
    if done and preview.exists() and not preview.is_symlink():
        if md5(preview) and md5(preview) == md5(master):
            add("T2", preview, f"与母片 {stem}.mp4 逐字节相同（copyFileSync 的副本）", "del")
    # 老集没走 T1 的也允许 T2（上面 add 已按 done 过滤）

    # ---------- T3 需点头 ----------
    add("T3", ep_dir / "visual" / "clips", "进片素材（重剪才用得到；重抓 1~3 分钟/条）")
    for p in (ep_dir / "visual" / "ai", ep_dir / "visual" / "images"):
        add("T3", p, "老流程的 AI 生图/配图（画面一律实拍的铁律之前）")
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


def main() -> int:
    ap = argparse.ArgumentParser(description="已出片集的过程垃圾清理（默认 dry-run）")
    ap.add_argument("--episodes", default=str(EPISODES_DEFAULT), help="分集根目录")
    ap.add_argument("--only", default="", help="只处理点名的集（逗号分隔，如 ep003,ep004）；缺省=全部")
    ap.add_argument("--apply", action="store_true", help="真的删（走废纸篓）")
    ap.add_argument("--clips", action="store_true", help="连 T3（进片素材等）一起")
    ap.add_argument("--relink", action="store_true", help="删 preview 后建软链指向母片")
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

    tiers_on = {"T1", "T2"} | ({"T3"} if args.clips else set())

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
