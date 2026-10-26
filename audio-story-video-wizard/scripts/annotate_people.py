#!/usr/bin/env python3
"""池级人物标注 —— C6b(对标账号A对照收尾)的数据底座。

跑 macOS Vision(编译自 scripts/people.swift)给素材池图片标"画面里有几个人",
结果写 `assets/pool/<pack>/PEOPLE.json`(`{ "<文件名>": 人物数 }`)。
`glm check` 的 C6b 与 `glm pool` 的人物配额都读这份标注(pool.mjs::peopleIndex)。

用法:
    python3 scripts/annotate_people.py                # 全部包,只补缺(人工补标不会被覆盖)
    python3 scripts/annotate_people.py example_pack          # 指定包
    python3 scripts/annotate_people.py --refresh ...  # 强制重测(会覆盖人工补标,慎用)

纪律:
  - 默认**只增不改**:文件已有标注就跳过 —— 人工补标(Vision 漏检的远景背影)不会被冲掉;
  - Vision 检不出、文件删掉的键保留不动(人工补标可能晚于换包);
  - 检测失败的文件记 -1(与"确认 0 人"区分,便于统计补标缺口)。
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
POOL = ROOT / "assets" / "pool"
BIN = ROOT / "scripts" / "bin" / "people"
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}
BATCH = 40
SKIP_SHEETS = "_sheet"  # 联络表拼图不是素材


def ensure_bin() -> None:
    if BIN.exists():
        return
    src = ROOT / "scripts" / "people.swift"
    BIN.parent.mkdir(parents=True, exist_ok=True)
    if shutil.which("swiftc") is None:
        sys.exit("缺 swiftc(Xcode Command Line Tools)—— 先 xcode-select --install 再重跑")
    subprocess.run(["swiftc", "-O", "-o", str(BIN), str(src)], check=True)


def detect(files: list[Path]) -> dict[str, int]:
    out: dict[str, int] = {}
    for i in range(0, len(files), BATCH):
        batch = [str(f) for f in files[i:i + BATCH]]
        proc = subprocess.run([str(BIN), *batch], capture_output=True, text=True)
        if proc.returncode != 0:
            print(f"  ⚠ 批次 {i // BATCH} 检测失败: {proc.stderr.strip()[:120]}", file=sys.stderr)
            continue
        try:
            out.update({k: int(v) for k, v in json.loads(proc.stdout or "{}").items()})
        except json.JSONDecodeError:
            print(f"  ⚠ 批次 {i // BATCH} 输出不可解析", file=sys.stderr)
    return out


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    refresh = "--refresh" in sys.argv
    packs = args or sorted(p.name for p in POOL.iterdir() if p.is_dir())
    ensure_bin()
    total_new = 0
    for pack in packs:
        pack_dir = POOL / pack
        if not pack_dir.is_dir():
            print(f"跳过 {pack}: 不是池目录")
            continue
        people_file = pack_dir / "PEOPLE.json"
        try:
            existing: dict[str, int] = json.loads(people_file.read_text()) if people_file.exists() else {}
        except json.JSONDecodeError:
            print(f"  ⚠ {people_file} 不可解析,按空表处理(原文件保留为 PEOPLE.json.bak)", file=sys.stderr)
            shutil.copy2(people_file, people_file.with_suffix(".json.bak"))
            existing = {}
        images = sorted(f for f in pack_dir.iterdir()
                        if f.is_file() and f.suffix.lower() in IMAGE_EXT and SKIP_SHEETS not in f.name)
        todo = images if refresh else [f for f in images if f.name not in existing]
        if not todo:
            print(f"{pack}: {len(images)} 张,已全标注(用 --refresh 重测)")
            continue
        detected = detect(todo)
        missing = [f.name for f in todo if f.name not in detected]
        merged = dict(existing)
        for f in todo:
            merged[f.name] = detected.get(f.name, -1)
        people_file.write_text(json.dumps(merged, ensure_ascii=False, indent=0) + "\n")
        have_people = sum(1 for v in merged.values() if v and v > 0)
        total_new += len(todo) - len(missing)
        print(f"{pack}: 新标 {len(todo) - len(missing)} 张(失败 {len(missing)} 记 -1)"
              f" · 全包 {len(merged)} 条,含人物 {have_people} 张")
    print(f"完成:新标注 {total_new} 张")
    return 0


if __name__ == "__main__":
    sys.exit(main())
