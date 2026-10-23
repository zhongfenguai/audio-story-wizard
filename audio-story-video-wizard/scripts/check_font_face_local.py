#!/usr/bin/env python3
"""补 `lint` 抓不到的字体坑:`src: local(...)` 到底能不能解析。

为什么需要这个脚本(实测坑,2026-09):

    @font-face { font-family: "Songti SC"; src: local("Songti SC"); }

HyperFrames `lint` 只检查"有没有 @font-face 声明",这条写法**能过 lint**,渲染时浏览器却
静默 fallback 到 serif/monospace —— 成片排版全错,而 lint / check 一声不吭。

根因是 CSS Fonts 规范:local() 的实参只与字体的 **full name(全称)** 和
**PostScript 名** 比对,**不比对族名(family)**。
"Songti SC" 只是族名,该字体在 macOS 上的全称是 "Songti SC Regular",
PostScript 名是 "STSongti-SC-Regular" —— 所以 local("Songti SC") 匹配不到任何东西。

正确的写法(至少一项命中全称或 PostScript 名):

    @font-face { font-family: "Songti SC"; font-weight: 400;
      src: local("STSongti-SC-Regular"), local("Songti SC Regular"); }

用法:

    python3 scripts/check_font_face_local.py <项目目录|HTML/CSS 文件...> [--json]
    python3 scripts/check_font_face_local.py comp/ --font-json fonts.json   # 注入字体库(测试用)

退出码:0 = 可解析 / 有 url() 兜底 / 字体库不可用(输出里标 skipped);
        1 = 存在"声明了但解析不到且无兜底"的 local();2 = 用法错误。
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys
from pathlib import Path

FONT_SUFFIXES = (".ttf", ".ttc", ".otf", ".otc")
DEFAULT_FONT_DIRS = (
    "/System/Library/Fonts",
    "/System/Library/Fonts/Supplemental",
    "/Library/Fonts",
    "~/Library/Fonts",
    "/usr/share/fonts",
    "/usr/local/share/fonts",
    "~/.fonts",
    "~/.local/share/fonts",
)
SCAN_SUFFIXES = (".html", ".htm", ".css")
SKIP_DIRS = {"node_modules", ".git", "renders", "snapshots", ".hf"}

FONT_FACE_RE = re.compile(r"@font-face\s*\{(.*?)\}", re.DOTALL | re.IGNORECASE)
LOCAL_RE = re.compile(r"""local\(\s*(?:"([^"]*)"|'([^']*)'|([^)]+?))\s*\)""", re.IGNORECASE)
URL_RE = re.compile(r"""url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]+?))\s*\)""", re.IGNORECASE)


def normalize(name: str) -> str:
    """local() 的名称匹配大小写不敏感。"""
    return name.strip().casefold()


def parse_font_faces(css_text: str, source: str = "<string>") -> list[dict]:
    """抽出每个 @font-face 的族名、local() 名列表、url() 列表。"""
    faces = []
    for block in FONT_FACE_RE.findall(css_text):
        family_match = re.search(r"font-family\s*:([^;}]*)", block, re.IGNORECASE)
        src_match = re.search(r"\bsrc\s*:([^;}]*)", block, re.IGNORECASE)
        if not src_match:
            continue
        src = src_match.group(1)
        locals_ = [next((g for g in m.groups() if g is not None), "").strip()
                   for m in LOCAL_RE.finditer(src)]
        urls = [next((g for g in m.groups() if g is not None), "").strip()
                for m in URL_RE.finditer(src)]
        faces.append({
            "source": source,
            "family": family_match.group(1).strip().strip("\"'") if family_match else "",
            "locals": [n for n in locals_ if n],
            "urls": [u for u in urls if u],
        })
    return faces


def collect_faces(paths: list[str]) -> list[dict]:
    files: list[Path] = []
    for raw in paths:
        path = Path(raw).expanduser()
        if path.is_dir():
            for suffix in SCAN_SUFFIXES:
                files += [Path(p) for p in glob.glob(str(path / "**" / f"*{suffix}"), recursive=True)]
        elif path.is_file():
            files.append(path)
        else:
            raise FileNotFoundError(raw)
    faces = []
    for path in sorted(set(files)):
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        faces += parse_font_faces(text, str(path))
    return faces


def _entries_from_fonttools(path: Path) -> list[dict]:
    from fontTools.ttLib import TTCollection, TTFont  # 可选依赖,装在就快很多

    entries = []
    if path.suffix.lower() in (".ttc", ".otc"):
        collection = TTCollection(str(path), lazy=True)
        fonts, closer = collection.fonts, collection.close
    else:
        fonts, closer = [TTFont(str(path), lazy=True)], None
    try:
        for font in fonts:
            try:
                name_table = font["name"]
            except Exception:
                continue
            record: dict[int, list[str]] = {}
            for name in name_table.names:
                if name.nameID not in (1, 4, 6):
                    continue
                try:
                    value = name.toUnicode()
                except Exception:
                    continue
                record.setdefault(name.nameID, []).append(value)
            entries.append({
                "family": sorted(set(record.get(1, []))),
                "full": sorted(set(record.get(4, []))),
                "ps": sorted(set(record.get(6, []))),
            })
    finally:
        if closer:
            closer()
        else:
            for font in fonts:
                try:
                    font.close()
                except Exception:
                    pass
    return entries


def _entries_from_system_profiler() -> list[dict]:
    """兜底:只信 PostScript 名(system_profiler 的 family/fullname 是本机语言化的)。"""
    import subprocess

    raw = subprocess.run(
        ["system_profiler", "SPFontsDataType", "-json"],
        capture_output=True, text=True, check=True,
    ).stdout
    entries = []
    for item in json.loads(raw).get("SPFontsDataType", []):
        for face in item.get("typefaces", []) or []:
            ps = face.get("_name")
            if ps:
                families = [face.get("family", "")]
                unique_name = face.get("unique", "").split(";")[0].strip()
                if unique_name:
                    families.append(unique_name)
                    for w in ("Regular", "Bold", "Light", "Black", "Medium", "Thin", "Heavy", "Ultralight"):
                        if unique_name.endswith(" " + w):
                            families.append(unique_name[:-len(w)-1].strip())
                entries.append({"family": [f for f in families if f], "full": [unique_name] if unique_name else [], "ps": [ps]})
    return entries


def load_font_database(font_dirs=None) -> tuple[list[dict] | None, str]:
    """返回 (字体条目列表, 来源说明);都不可用时返回 (None, 原因)。"""
    dirs = font_dirs or DEFAULT_FONT_DIRS
    paths: list[Path] = []
    for raw in dirs:
        base = Path(raw).expanduser()
        if not base.is_dir():
            continue
        for suffix in FONT_SUFFIXES:
            paths += [Path(p) for p in glob.glob(str(base / "**" / f"*{suffix}"), recursive=True)]
    if paths:
        try:
            entries = []
            for path in sorted(set(paths)):
                entries += _entries_from_fonttools(path)
            if entries:
                return entries, f"fontTools 扫描 {len(paths)} 个字体文件"
        except ImportError:
            pass
        except Exception:
            pass
    if sys.platform == "darwin":
        try:
            entries = _entries_from_system_profiler()
            if entries:
                return entries, "system_profiler(仅 PostScript 名可用)"
        except Exception:
            pass
    return None, "未找到可用字体库(缺 fontTools 且 system_profiler 不可用)"


def _suggestion_rank(name: str) -> tuple:
    """建议顺序:常规体在前,纯 ASCII 名优先(本地化全称能否命中取决于浏览器语言)。"""
    lowered = name.casefold()
    return (0 if "regular" in lowered else 1,
            0 if name.isascii() else 1,
            lowered)


def build_index(fonts: list[dict]) -> tuple[set[str], dict[str, list[str]]]:
    """返回 (local() 可命中的键集合, 族名 -> 该族的全称/PostScript 名建议)。"""
    keys: set[str] = set()
    suggestions: dict[str, set[str]] = {}
    for font in fonts:
        for name in list(font.get("full") or []) + list(font.get("ps") or []):
            keys.add(normalize(name))
        for family in font.get("family") or []:
            if family:
                bucket = suggestions.setdefault(normalize(family), set())
                bucket.update(n for n in list(font.get("ps") or []) + list(font.get("full") or []) if n)
    ordered = {family: sorted(names, key=_suggestion_rank) for family, names in suggestions.items()}
    return keys, ordered


def check_faces(faces: list[dict], keys: set[str], suggestions: dict[str, list[str]]) -> list[dict]:
    findings = []
    for face in faces:
        if not face["locals"]:
            continue
        if any(normalize(name) in keys for name in face["locals"]):
            continue
        severity = "warn" if face["urls"] else "error"
        family_only = [name for name in face["locals"] if normalize(name) in suggestions]
        hints = []
        for name in family_only:
            options = suggestions[normalize(name)][:3]
            if options:
                hints.append(f'"{name}" 是族名,改成全称/PostScript 名,例如 ' +
                             " / ".join(f'local("{o}")' for o in options))
        findings.append({
            "severity": severity,
            "source": face["source"],
            "family": face["family"],
            "locals": face["locals"],
            "has_url_fallback": bool(face["urls"]),
            "family_only": family_only,
            "message": (
                f'@font-face "{face["family"]}" 的 local() 全部解析不到'
                + ("(有 url() 兜底,仅告警)" if face["urls"] else "(无兜底,渲染会静默 fallback)")
            ),
            "hints": hints,
        })
    return findings


def _fonts_from_json(path: str) -> list[dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    entries = data["fonts"] if isinstance(data, dict) else data
    normalized = []
    for entry in entries:
        normalized.append({
            key: ([entry[key]] if isinstance(entry.get(key), str) else list(entry.get(key) or []))
            for key in ("family", "full", "ps")
        })
    return normalized


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="校验 @font-face 的 local() 能否真正解析")
    parser.add_argument("paths", nargs="+", help="项目目录或 HTML/CSS 文件")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    parser.add_argument("--font-json", help="注入字体库 JSON(测试用,绕过本机字体)")
    args = parser.parse_args(argv)

    try:
        faces = collect_faces(args.paths)
    except FileNotFoundError as error:
        print(f"路径不存在:{error}", file=sys.stderr)
        return 2

    if args.font_json:
        fonts, source = _fonts_from_json(args.font_json), f"注入字体库 {args.font_json}"
    else:
        fonts, source = load_font_database()

    if fonts is None:
        payload = {"ok": True, "skipped": True, "reason": source, "faces": len(faces), "findings": []}
        print(json.dumps(payload, ensure_ascii=False, indent=2) if args.json
              else f"SKIP: {source};跳过字体校验({len(faces)} 个 @font-face 未检查)")
        return 0

    keys, suggestions = build_index(fonts)
    findings = check_faces(faces, keys, suggestions)
    errors = [f for f in findings if f["severity"] == "error"]
    payload = {
        "ok": not errors, "skipped": False, "font_source": source,
        "faces": len(faces), "findings": findings,
    }

    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(f"字体库:{source};检查 {len(faces)} 个 @font-face")
        if not faces:
            print("未发现 @font-face,无需校验")
        elif not findings:
            print("OK:所有 local() 都能解析到实际字体")
        for finding in findings:
            print(f"[{finding['severity']}] {finding['source']} :: {finding['message']}")
            for hint in finding["hints"]:
                print(f"        - {hint}")
        if errors:
            print(f"FAIL:{len(errors)} 处 local() 解析不到且无兜底(lint 不会报这个)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
