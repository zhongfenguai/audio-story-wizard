#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""素材池账实对齐：以「实际文件 + POOL.md」为真相源，清理派生索引的幽灵条目。

立契背景见 references/storage-layers.md（L1 资产库 = 常驻素材库，不做已用回收）：
  - 池内媒体是给未来十几集备的料，**不按引用率删**；
  - POOL.md 是池内清单，与 `glm pool` 的 listPool() 一一对应；
  - COLOR.json / PEOPLE.json / _meta/manifest.csv 都是派生索引，
    只保留「实际存在且已入账」的条目，不重算实测值（色域要跑 ffmpeg，
    人物标注是人工判定，都不是能凭空重建的数据）。

做三件事（默认 dry-run，--apply 才改）：
  1. POOL.md 删掉「有账无文件」的幽灵行；「有文件无账」的行只报告不自动补
     （缺源 id/直链，必须人工入库，见 commands.mjs:5347 的阻塞判据）。
  2. COLOR.json / PEOPLE.json / manifest.csv 按「实际文件 ∩ POOL.md」过滤 key。
  3. 断言 COLOR/PEOPLE 与账本同集合、manifest 无幽灵行；
     manifest.csv 是抓取批次记录，**允许只覆盖部分文件**（当前 example_pack 覆盖 278/301，
     缺的 23 个 quark 批次不在该表里），不要求补全。

任何改写都先备份到 ~/.Trash/glm-pool-index-<时间戳>/，保留相对路径可整体捞回。
"""
import argparse
import csv
import datetime
import json
import os
import re
import shutil
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POOL_ROOT = os.path.join(ROOT, 'assets', 'pool')
MEDIA_EXT = ('.jpg', '.jpeg', '.png', '.webp', '.mp4')  # 与 pool.mjs::POOL_MEDIA 同口径
LEDGER_COLS = 7  # parseLedger 要求 >= 7 列：文件|源id|分辨率|时长|直链|页面|入库集


def parse_rows(text):
    """按 cli/lib/assets.mjs::parseLedger 的口径切 POOL.md 表格行。"""
    rows = []
    for raw in str(text or '').split('\n'):
        line = raw.strip()
        if not line.startswith('|'):
            continue
        cells = [c.strip().replace('`', '') for c in line[1:].split('|')]
        if len(cells) < LEDGER_COLS:
            continue
        if cells[0] == '文件' or re.match(r'^[-: ]+$', cells[0]):
            continue
        rows.append((cells[0], raw))
    return rows


def media_files(pack_dir):
    """池内「可被取用」的媒体，口径与 cli/lib/pool.mjs::poolFiles 一致。

    `*_sheet.png` 是审阅用联系表：由 fetch_*.py 生成、.gitignore 特意保留入库，
    但 `poolFiles(kind='image')` 用 `/_sheet\\.png$/i` 明确排除，不参与选图，
    也不需要 POOL.md 台账行。
    """
    return {f for f in os.listdir(pack_dir)
            if f.lower().endswith(MEDIA_EXT) and os.path.isfile(os.path.join(pack_dir, f))
            and not f.lower().endswith('_sheet.png')}


def backup(path, trash):
    dst = os.path.join(trash, os.path.relpath(path, ROOT))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(path, dst)


def main():
    ap = argparse.ArgumentParser(description='素材池账实对齐（默认 dry-run）')
    ap.add_argument('--apply', action='store_true', help='真的改写（先备份到废纸篓）')
    ap.add_argument('--pack', action='append', default=[], help='只处理指定 pack（可多次）')
    args = ap.parse_args()

    stamp = time.strftime('%Y%m%d-%H%M%S')
    trash = os.path.expanduser('~/.Trash/glm-pool-index-' + stamp)
    only = set(args.pack or [])
    problems = []
    report = []

    for pack in sorted(os.listdir(POOL_ROOT)):
        d = os.path.join(POOL_ROOT, pack)
        if not os.path.isdir(d) or (only and pack not in only):
            continue
        files = media_files(d)
        pm = os.path.join(d, 'POOL.md')
        text = open(pm, encoding='utf-8').read() if os.path.exists(pm) else ''
        rows = parse_rows(text)
        ledger = {r[0] for r in rows}

        ghosts = sorted(ledger - files)          # 有账无文件 → 删账行
        untracked = sorted(files - ledger)       # 有文件无账 → 只报告
        common = files & ledger                  # 派生索引应只保留这些

        color_p = os.path.join(d, 'COLOR.json')
        people_p = os.path.join(d, 'PEOPLE.json')
        manifest_p = os.path.join(d, '_meta', 'manifest.csv')

        color = json.load(open(color_p, encoding='utf-8')) if os.path.exists(color_p) else {}
        people = json.load(open(people_p, encoding='utf-8')) if os.path.exists(people_p) else {}
        manifest = []
        mf_cols = []
        if os.path.exists(manifest_p):
            with open(manifest_p, encoding='utf-8-sig', newline='') as f:
                rd = csv.DictReader(f)
                mf_cols = rd.fieldnames or []
                manifest = list(rd)

        drop_color = [k for k in color if k not in common]
        drop_people = [k for k in people if k not in common]
        keep_manifest = [r for r in manifest if r.get('pool_file') in common]
        drop_manifest = len(manifest) - len(keep_manifest)

        report.append((pack, len(files), len(rows), len(ghosts), len(untracked),
                       len(drop_color), len(drop_people), drop_manifest))

        if args.apply:
            if ghosts or drop_color or drop_people or drop_manifest:
                backup(pm, trash)
                for p in (color_p, people_p, manifest_p):
                    if os.path.exists(p):
                        backup(p, trash)

            # 1) POOL.md：删幽灵行，保留表头与散文
            if ghosts:
                kept = []
                for raw in text.split('\n'):
                    line = raw.strip()
                    if line.startswith('|'):
                        cells = [c.strip().replace('`', '') for c in line[1:].split('|')]
                        if len(cells) >= LEDGER_COLS and cells[0] in ghosts:
                            continue
                    kept.append(raw)
                open(pm, 'w', encoding='utf-8').write('\n'.join(kept))

            # 2) 派生索引：只按 key 过滤，保留实测值
            if drop_color and os.path.exists(color_p):
                json.dump({k: v for k, v in color.items() if k in common},
                          open(color_p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
                open(color_p, 'a', encoding='utf-8').write('\n')
            if drop_people and os.path.exists(people_p):
                json.dump({k: v for k, v in people.items() if k in common},
                          open(people_p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
                open(people_p, 'a', encoding='utf-8').write('\n')
            if drop_manifest and os.path.exists(manifest_p):
                with open(manifest_p, 'w', encoding='utf-8', newline='') as f:
                    w = csv.DictWriter(f, fieldnames=mf_cols)
                    w.writeheader()
                    w.writerows(keep_manifest)

        # 3) 一致性断言（apply 后复查）
        if args.apply:
            rows2 = parse_rows(open(pm, encoding='utf-8').read())
            ledger2 = {r[0] for r in rows2}
            color2 = json.load(open(color_p, encoding='utf-8')) if os.path.exists(color_p) else {}
            people2 = json.load(open(people_p, encoding='utf-8')) if os.path.exists(people_p) else {}
            man2 = [r['pool_file'] for r in csv.DictReader(open(manifest_p, encoding='utf-8-sig'))] \
                if os.path.exists(manifest_p) else []
            for label, keys in [('COLOR.json', set(color2)), ('PEOPLE.json', set(people2)),
                                ('manifest.csv', set(man2))]:
                extra = keys - ledger2
                if extra:
                    problems.append('%s/%s 仍有 %d 个未入账条目' % (pack, label, len(extra)))
            ghost2 = ledger2 - media_files(d)
            if ghost2:
                problems.append('%s/POOL.md 仍有 %d 个幽灵条目' % (pack, len(ghost2)))
        else:
            if untracked:
                problems.append('%s: %d 个文件缺 POOL.md 台账行（需人工补源 id）' % (pack, len(untracked)))

    print('=' * 78)
    print('  素材池账实对齐  （%s）' % ('执行' if args.apply else '演练 / 未改动任何文件'))
    print('=' * 78)
    print('%-10s %7s %7s %8s %8s %8s %8s %8s' %
          ('pack', '实际文件', '台账行', '删幽灵', '缺账', 'COLOR删', 'PEOPLE删', 'manifest删'))
    for r in report:
        print('%-10s %7d %7d %8d %8d %8d %8d %8d' % r)
    print()
    if args.apply:
        print('备份：%s' % trash if os.path.isdir(trash) else '（无改动，未产生备份）')
    else:
        print('演练完成。确认后加 --apply 执行（改写前备份，可整体捞回）。')

    if problems:
        print('\n【需处理】')
        for p in problems:
            print('  · ' + p)
    if args.apply and problems:
        print('\n一致性断言未通过。', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
