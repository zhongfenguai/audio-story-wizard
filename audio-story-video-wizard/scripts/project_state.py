#!/usr/bin/env python3
"""初始化、校验或摘要 audio-story-video-wizard 的项目状态。"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path


STAGES = (
    "START",
    "BRIEF",
    "BENCHMARKS",
    "WRITING_PACK",
    "SCRIPT",
    "VOICE",
    "VISUAL",
    "SUBTITLE",
    "PREVIEW",
    "FINAL_RENDER",
    "FEEDBACK",
)

STATUSES = ("未开始", "进行中", "待确认", "已确认", "需要返工", "已跳过")

PROJECT_DIRS = (
    "writing-pack",
    "audio",
    "visual",
    "subtitles",
    "review",
    "renders",
)

# 硬门控的机器可执行版本:进入某个阶段之前,必须先"已确认"(或"已跳过")的阶段。
# 对应 SKILL.md 的 6 道硬门控 —— 前 4 道在这里被脚本强制,不靠 Agent 自觉。
# 第 5 道(花钱)与第 6 道(发布)不改变阶段,由 SKILL.md 约束。
ENTRY_GATES = {
    "SCRIPT": "BRIEF",              # 选题/时长/书目未确认,不动笔 —— 方向错了后面全白干
    "VOICE": "SCRIPT",              # 文案未定稿,不做正式配音
    "PREVIEW": "VISUAL",            # 画面与字幕样式未确认,不做全量合成
    "FINAL_RENDER": "PREVIEW",      # 预览未经用户验收,不渲染成片
}

CONFIRMED_STATUSES = ("已确认", "已跳过")

REQUIRED_KEYS = (
    "schema_version",
    "project_id",
    "title",
    "project_root",
    "host",
    "current_stage",
    "stage_status",
    "pending_request",
    "next_stage",
    "decisions",
    "artifacts",
    "stage_history",
    "created_at",
    "updated_at",
)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_state(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ValueError(f"state file does not exist: {path}") from None
    except json.JSONDecodeError as exc:
        raise ValueError(f"invalid JSON at line {exc.lineno}, column {exc.colno}") from exc


def save_state(path: Path, data: dict) -> None:
    """同目录原子替换，避免中断留下半份状态文件。"""
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix=".state-", delete=False) as fp:
            temp_path = Path(fp.name)
            fp.write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
        os.replace(temp_path, path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def confirmed_stages(data: dict) -> set[str]:
    """每阶段只认最后一次状态，返工记录会撤销旧确认。"""
    latest = {entry["stage"]: entry["status"] for entry in data.get("stage_history", [])}
    if data.get("stage_status") == "需要返工":
        latest[data["current_stage"]] = "需要返工"
    return {stage for stage, status in latest.items() if status in CONFIRMED_STATUSES}


def validate_state(data: dict, path: Path | None = None) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["state root must be an object"]

    for key in REQUIRED_KEYS:
        if key not in data:
            errors.append(f"missing required key: {key}")

    if data.get("schema_version") != 1:
        errors.append("schema_version must be 1")
    if data.get("current_stage") not in STAGES:
        errors.append(f"unknown current_stage: {data.get('current_stage')!r}")
    if data.get("stage_status") not in STATUSES:
        errors.append(f"unknown stage_status: {data.get('stage_status')!r}")

    next_stage = data.get("next_stage")
    if next_stage is not None and next_stage not in STAGES:
        errors.append(f"unknown next_stage: {next_stage!r}")

    for key in ("decisions", "artifacts"):
        if key in data and not isinstance(data[key], dict):
            errors.append(f"{key} must be an object")
    if "stage_history" in data and not isinstance(data["stage_history"], list):
        errors.append("stage_history must be an array")
    elif isinstance(data.get("stage_history"), list):
        for i, entry in enumerate(data["stage_history"]):
            if not isinstance(entry, dict) or entry.get("stage") not in STAGES or entry.get("status") not in STATUSES:
                errors.append(f"invalid stage_history entry: {i}")

    host = data.get("host")
    if not isinstance(host, dict):
        errors.append("host must be an object")
    else:
        name = host.get("name")
        if not isinstance(name, str) or not name.strip():
            errors.append("host.name must be a non-empty string")
        capabilities = host.get("capabilities")
        if not isinstance(capabilities, dict):
            errors.append("host.capabilities must be an object")
        elif any(not isinstance(value, bool) for value in capabilities.values()):
            errors.append("all host capability values must be booleans")

    root_value = data.get("project_root")
    if isinstance(root_value, str):
        root = Path(root_value)
        if not root.is_absolute():
            errors.append("project_root must be absolute")
        if path is not None and root.resolve() != path.parent.resolve():
            errors.append("project_root does not match the state file directory")
    else:
        errors.append("project_root must be a string")

    return errors


def command_init(args: argparse.Namespace) -> int:
    root = Path(args.project_root).expanduser().resolve()
    state_path = root / "PROJECT_STATE.json"
    if state_path.exists():
        print(f"Refusing to overwrite existing state: {state_path}", file=sys.stderr)
        return 2

    root.mkdir(parents=True, exist_ok=True)
    for relative in PROJECT_DIRS:
        (root / relative).mkdir(parents=True, exist_ok=True)

    timestamp = now_iso()
    capabilities = {
        "local_files": False,
        "shell": False,
        "network_api": False,
        "vision": False,
        "tts_cli": False,
        "assembly": False,
        "web_search": False,
        "browser_cdp": False,
        "ocr_text": False,
        "asr": False,
    }
    data = {
        "schema_version": 1,
        "project_id": args.project_id or str(uuid.uuid4()),
        "title": args.title,
        "project_root": str(root),
        "host": {"name": args.host, "capabilities": capabilities},
        "current_stage": "START",
        "stage_status": "进行中",
        "pending_request": "确认项目根目录,以及这是新项目还是恢复项目。",
        "next_stage": "BRIEF",
        "decisions": {},
        "artifacts": {},
        "stage_history": [],
        "created_at": timestamp,
        "updated_at": timestamp,
    }
    state_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(state_path)
    return 0


def command_validate(args: argparse.Namespace) -> int:
    path = Path(args.state_file).expanduser().resolve()
    try:
        data = load_state(path)
    except ValueError as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    errors = validate_state(data, path)
    if errors:
        for error in errors:
            print(f"INVALID: {error}", file=sys.stderr)
        return 1
    print("VALID")
    return 0


def command_summary(args: argparse.Namespace) -> int:
    path = Path(args.state_file).expanduser().resolve()
    try:
        data = load_state(path)
    except ValueError as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    errors = validate_state(data, path)
    if errors:
        for error in errors:
            print(f"INVALID: {error}", file=sys.stderr)
        return 1
    print(f"Project: {data['title']}")
    print(f"Stage: {data['current_stage']} ({data['stage_status']})")
    print(f"Pending: {data['pending_request']}")
    print(f"Next: {data['next_stage']}")
    return 0


def command_stages(args: argparse.Namespace) -> int:
    """把阶段/状态/门控表输出成 JSON,供 L1 CLI 复用(单一事实源)。"""
    print(json.dumps(
        {"stages": list(STAGES), "statuses": list(STATUSES),
         "entry_gates": ENTRY_GATES, "project_dirs": list(PROJECT_DIRS)},
        ensure_ascii=False, indent=2,
    ))
    return 0


def command_capabilities(args: argparse.Namespace) -> int:
    """写回宿主能力实测结果。只写布尔,不碰密钥。"""
    path = Path(args.state_file).expanduser().resolve()
    try:
        data = load_state(path)
    except ValueError as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    errors = validate_state(data, path)
    if errors:
        for error in errors:
            print(f"INVALID: {error}", file=sys.stderr)
        return 1

    capabilities = data["host"]["capabilities"]
    for pair in args.set:
        if "=" not in pair:
            print(f"INVALID: --set 需要 key=true|false,收到 {pair!r}", file=sys.stderr)
            return 1
        key, value = pair.split("=", 1)
        normalized = value.strip().lower()
        if normalized not in ("true", "false"):
            print(f"INVALID: 能力值必须是 true/false,收到 {value!r}", file=sys.stderr)
            return 1
        capabilities[key.strip()] = (normalized == "true")

    data["updated_at"] = now_iso()
    save_state(path, data)
    print(json.dumps(capabilities, ensure_ascii=False, sort_keys=True))
    return 0


def command_advance(args: argparse.Namespace) -> int:
    """推进阶段,并强制执行 ENTRY_GATES 里的硬门控。"""
    path = Path(args.state_file).expanduser().resolve()
    try:
        data = load_state(path)
    except ValueError as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    errors = validate_state(data, path)
    if errors:
        for error in errors:
            print(f"INVALID: {error}", file=sys.stderr)
        return 1

    target = args.to
    if target not in STAGES:
        print(f"INVALID: unknown stage {target!r}", file=sys.stderr)
        return 1
    if args.closing_status is not None and args.closing_status not in STATUSES:
        print(f"INVALID: unknown status {args.closing_status!r}", file=sys.stderr)
        return 1

    current = data["current_stage"]
    preview_version = None
    # 机检、人工确认与进入母片阶段共用同一个预览版本校验入口。
    confirms_current = current == "PREVIEW" and args.closing_status in CONFIRMED_STATUSES
    confirms_target = target == "PREVIEW" and args.status in CONFIRMED_STATUSES and not (
        target == current and args.closing_status is not None)
    confirms_preview = confirms_current or confirms_target
    script_version = None
    confirms_script = args.closing_status in CONFIRMED_STATUSES and (
        current == "SCRIPT" or (target == "SCRIPT" and args.status in CONFIRMED_STATUSES))
    if confirms_script or target == "VOICE":
        contract = Path(__file__).resolve().parent.parent / "cli/lib/writing-contract.mjs"
        mode = "approve" if target == "VOICE" and not confirms_script else "check"
        try:
            result = subprocess.run(["node", str(contract), str(path.parent), mode],
                                    capture_output=True, text=True, timeout=120)
        except (OSError, subprocess.TimeoutExpired) as exc:
            print(f"GATE BLOCKED: 无法校验写作版本: {exc}", file=sys.stderr)
            return 3
        if result.returncode != 0:
            print(f"GATE BLOCKED: {result.stderr.strip()}", file=sys.stderr)
            return 3
        script_version = result.stdout.strip()
    if confirms_preview or target == "FINAL_RENDER":
        contract = Path(__file__).resolve().parent.parent / "cli/lib/artifact-contract.mjs"
        try:
            result = subprocess.run(["node", str(contract), str(path.parent)],
                                    capture_output=True, text=True, timeout=120)
        except (OSError, subprocess.TimeoutExpired) as exc:
            print(f"GATE BLOCKED: 无法校验预览版本: {exc}", file=sys.stderr)
            return 3
        if result.returncode != 0:
            print(f"GATE BLOCKED: {result.stderr.strip()}", file=sys.stderr)
            return 3
        preview_version = result.stdout.strip()
    if args.closing_status is not None:
        data.setdefault("stage_history", []).append({
            "stage": current,
            "status": args.closing_status,
            "at": now_iso(),
            "note": args.note or "",
            **({"artifact_version": preview_version} if confirms_current else
               {"artifact_version": script_version} if confirms_script else {}),
        })
        data["stage_status"] = args.closing_status

    # 回退或返工意味着目标阶段及其下游需要重新验证；保留历史作为审计记录。
    if STAGES.index(target) < STAGES.index(current) or args.status == "需要返工":
        for stage in STAGES[STAGES.index(target):]:
            data["stage_history"].append({
                "stage": stage, "status": "需要返工", "at": now_iso(),
                "note": args.note or f"{target} 返工，需重新验证",
            })
    if confirms_target:
        data["stage_history"].append({"stage": target, "status": args.status, "at": now_iso(),
                                      "note": args.note or "", "artifact_version": preview_version})
    confirmed = confirmed_stages(data)
    required = ENTRY_GATES.get(target)
    if required and required not in confirmed:
        print(
            f"GATE BLOCKED: 进入 {target} 需要 {required} 处于已确认/已跳过,当前未满足。",
            file=sys.stderr,
        )
        print(
            f"  先进入 {required}，确认后在该阶段执行 --closing-status 已确认。",
            file=sys.stderr,
        )
        return 3

    if target == "FINAL_RENDER":
        confirmation = next((entry for entry in reversed(data["stage_history"])
                             if entry["stage"] == "PREVIEW"), {})
        if confirmation.get("artifact_version") != preview_version:
            print("GATE BLOCKED: 当前预览尚未人工验收，请在 PREVIEW 重新确认。", file=sys.stderr)
            return 3

    data["current_stage"] = target
    data["stage_status"] = args.closing_status if target == current and args.closing_status else args.status
    data["pending_request"] = args.pending if args.pending is not None else (
        "" if data["stage_status"] in CONFIRMED_STATUSES else f"完成并确认 {target} 阶段产物。"
    )
    index = STAGES.index(target)
    data["next_stage"] = STAGES[index + 1] if index + 1 < len(STAGES) else None
    data["updated_at"] = now_iso()

    new_errors = validate_state(data, path)
    if new_errors:
        for error in new_errors:
            print(f"INVALID: {error}", file=sys.stderr)
        return 1
    save_state(path, data)
    print(f"{current} -> {target} ({data['stage_status']})")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    init_parser = subparsers.add_parser("init", help="initialize a new project state")
    init_parser.add_argument("project_root")
    init_parser.add_argument("--title", required=True)
    init_parser.add_argument("--host", required=True, help="宿主名称,任意非空字符串,如 zcode / codex / claude-code / chat-only")
    init_parser.add_argument("--project-id")
    init_parser.set_defaults(func=command_init)

    validate_parser = subparsers.add_parser("validate", help="validate an existing state file")
    validate_parser.add_argument("state_file")
    validate_parser.set_defaults(func=command_validate)

    summary_parser = subparsers.add_parser("summary", help="print the current stage and pending request")
    summary_parser.add_argument("state_file")
    summary_parser.set_defaults(func=command_summary)

    stages_parser = subparsers.add_parser("stages", help="print stages/statuses/gates as JSON")
    stages_parser.set_defaults(func=command_stages)

    caps_parser = subparsers.add_parser("capabilities", help="write back measured host capabilities")
    caps_parser.add_argument("state_file")
    caps_parser.add_argument("--set", action="append", default=[], metavar="KEY=true|false")
    caps_parser.set_defaults(func=command_capabilities)

    advance_parser = subparsers.add_parser("advance", help="move to a stage, enforcing hard gates")
    advance_parser.add_argument("state_file")
    advance_parser.add_argument("--to", required=True, help="目标阶段")
    advance_parser.add_argument("--closing-status", choices=STATUSES, help="离开当前阶段时记录的状态")
    advance_parser.add_argument("--status", default="进行中", choices=STATUSES, help="进入目标阶段后的状态")
    advance_parser.add_argument("--note", default="")
    advance_parser.add_argument("--pending", help="覆盖 pending_request")
    advance_parser.set_defaults(func=command_advance)

    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
