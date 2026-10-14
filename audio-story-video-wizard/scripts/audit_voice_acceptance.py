#!/usr/bin/env python3
"""配音验收过期巡检：扫工作区各分集，列出验收报告与当前判据代码是否一致。

为什么需要它：下游 subtitle/assemble/render 只认 `audio/<集>.mp3.quality.json`，
而它绑定了 `checker_sha256`（= scripts/voice_content.py 的文件哈希）。改动该文件
（以及 voice_identity.py / voicestudio_tts.py / regulate_pauses.py / rejected-takes.json）
会让**全部分集**的历史验收同时作废，且只有在跑到某集下游命令时才暴露。本脚本把
「哪些集的验收已过期」一次列出来，配合 voice-accept 报告一起看。

用法:
  python3 scripts/audit_voice_acceptance.py [工作区目录]
退出码始终为 0（只读巡检）；是否重跑 glm voice 由人决定。
"""
import hashlib
import json
import os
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
        state = '最新' if checker == current else '已过期'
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
