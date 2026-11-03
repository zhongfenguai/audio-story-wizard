#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""素材池剪枝：把已被出片集用过的池内素材移进废纸篓，池子只留未用图（滚动缓冲）。

- 依据 references/素材台账.md 的「入库集」列；台账只留 sha256/来源，跨集查重不依赖文件。
- 默认 dry-run；--apply 才移动（移到 ~/.Trash/glm-pool-prune-<时间>/，可恢复）。
- 正在生产/未渲染的集（默认 ep045）跳过，避免剪掉它还在用的源图。
"""
import argparse
import datetime
import os
import re
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEDGER = os.path.join(ROOT, 'references', '素材台账.md')
POOL = os.path.join(ROOT, 'assets', 'pool')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true', help='真的移到废纸篓（默认 dry-run）')
    ap.add_argument('--keep-ep', action='append', default=[], help='跳过这些集的入库素材（可多次；默认 ep045）')
    args = ap.parse_args()
    keep = set(args.keep_ep or ['ep045'])

    text = open(LEDGER, encoding='utf-8').read()
    used = {}
    for line in text.splitlines():
        if not line.startswith('|'):
            continue
        cols = [c.strip() for c in line.strip('|').split('|')]
        if len(cols) < 7:
            continue
        ep = cols[6]
        if re.match(r'^ep\d+$', ep) and ep not in keep:
            used.setdefault(cols[0], ep)

    hits = []
    for root, _, files in os.walk(POOL):
        for f in files:
            if f in used:
                p = os.path.join(root, f)
                hits.append((p, used[f], os.path.getsize(p) / 1048576))
    hits.sort(key=lambda x: -x[2])
    total = sum(h[2] for h in hits)
    for p, ep, mb in hits[:20]:
        print(f'{mb:7.1f}M  {ep}  {os.path.relpath(p, ROOT)}')
    if len(hits) > 20:
        print(f'... 另 {len(hits) - 20} 个')
    print(f'合计 {len(hits)} 个文件 / {total:.1f} MB；跳过 {",".join(sorted(keep))}')

    if not args.apply:
        print('dry-run：加 --apply 才移到废纸篓')
        return
    trash = os.path.join(os.path.expanduser('~'), '.Trash',
                         'glm-pool-prune-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
    os.makedirs(trash, exist_ok=True)
    moved = 0
    for p, _ep, _mb in hits:
        dst = os.path.join(trash, os.path.basename(p))
        if os.path.exists(dst):
            dst += '.dup'
        shutil.move(p, dst)
        moved += 1
    print(f'已移动 {moved} 个文件 → {trash}（可恢复）')


if __name__ == '__main__':
    main()
