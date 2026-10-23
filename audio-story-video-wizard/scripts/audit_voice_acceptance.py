#!/usr/bin/env python3
"""只读巡检分集配音的生成版本、内容验收与音频指纹。

用法：python3 scripts/audit_voice_acceptance.py [工作区目录]
退出码始终为 0；过期产物需要执行 glm voice 后重新验证下游。
"""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
CHECKER = SKILL_DIR / 'scripts' / 'voice_content.py'


def file_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main():
    root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
    episodes = sorted(root.glob('ep*/')) + sorted(root.glob('episodes/*/'))
    if not episodes:
        print(f'没找到分集目录（找的是 {root}/ep*/ 或 {root}/episodes/*/）')
        return 0
    current = file_hash(CHECKER)
    print(f'当前判据 {CHECKER.name} {current[:16]}')
    print()
    print(f"{'分集':<8}{'验收报告':<20}{'状态':<8}{'人工确认'}")
    print('-' * 56)
    stale = []
    for episode in episodes:
        reports = list((episode / 'audio').glob('*.mp3.quality.json'))
        if not reports:
            continue
        report = json.loads(reports[0].read_text(encoding='utf-8'))
        checker = str(report.get('checker_sha256', ''))
        accepted = [u for u in report.get('units', []) if u.get('status') == 'accepted']
        stem = reports[0].name.removesuffix('.mp3.quality.json')
        try:
            result = subprocess.run(['node', str(SKILL_DIR / 'cli/lib/voice-artifact.mjs'),
                                     str(episode), stem], capture_output=True, text=True, timeout=60)
            errors = json.loads(result.stdout) if result.returncode == 0 else ['无法校验生成版本']
        except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
            errors = ['无法校验生成版本']
        state = '最新' if not errors else '已过期'
        if state == '已过期':
            stale.append(episode.name)
        note = ', '.join(u.get('unit_id', '?') for u in accepted) or '—'
        print(f'{episode.name:<8}{checker[:16]:<20}{state:<8}{note}')
    print()
    if stale:
        print('过期分集：' + ' '.join(stale))
        print('清掉：逐集 `glm voice`（单元缓存仍在，多数只重判；改过比较规则才需重识别）。')
    else:
        print('全部最新。')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
