#!/usr/bin/env python3
"""导出「成品链 15s 片段」供试听 —— 不是听原曲，是听它垫在人声下什么样。

每条 = 同一段旁白 + 该曲按自身定标（gain_db / volume）混音 → loudnorm，
与产线 assemble 的链一致。差别只在时长（截 15s，省渲染时间）。
"""
import os
import json, subprocess
from pathlib import Path

FF = 'ffmpeg'
_REPO_ROOT = Path(__file__).resolve().parents[3]
VOICE = os.environ.get('BGM_VOICE', str(_REPO_ROOT / 'episodes' / 'ep032' / 'audio' / 'ep032.mp3'))
TONECH = ('acompressor=threshold=-20dB:ratio=4:attack=6:release=150:makeup=4,'
          'highshelf=f=2200:g=-6,lowshelf=f=180:g=2')
ROOT = Path(__file__).resolve().parents[2] / 'audio-story-video-wizard' / 'assets'
OUT = Path(__file__).resolve().parent / 'preview'
START, DUR = 22.0, 15.0

if not OUT.is_dir():
    OUT.mkdir(parents=True)

man = json.load(open(ROOT / 'bgm' / 'manifest.json'))


def render(track, gain, out, vol=None):
    v = vol if vol is not None else track['volume']
    src = (ROOT / 'bgm' / track['file']).resolve()
    subprocess.run([FF, '-y', '-v', 'error',
                    '-ss', str(START), '-t', str(DUR), '-i', VOICE,
                    '-ss', '20', '-t', str(DUR), '-i', str(src),
                    '-filter_complex',
                    f'[0:a]{TONECH}[v];[1:a]volume={gain:.4f},volume={v:.4f}[b];'
                    f'[v][b]amix=inputs=2:duration=first:normalize=0,'
                    f'loudnorm=I=-14:TP=-2:LRA=11,afade=t=in:st=0:d=0.4,'
                    f'afade=t=out:st={DUR - 0.6}:d=0.6[o]',
                    '-map', '[o]', '-ac', '2', '-ar', '44100', '-b:a', '192k', str(out)],
                   check=True)


rows = []
for t in man['tracks']:
    gain = 10 ** (float(t['gain_db']) / 20)
    name = f"{t['id']}.mp3"
    render(t, gain, OUT / name)
    rows.append({'id': t['id'], 'file': name, 'title': t['title'], 'artist': t['artist'],
                 'vol': t['volume'], 'gain': t['gain_db'], 'ratio_note': t['volume_note'],
                 'safe': t['publish_safe'], 'feasible': t['feasible'],
                 'centroid': t['metrics']['centroid'], 'bpm': t['metrics']['bpm'],
                 'low': t['metrics']['low_pct'], 'mid': t['metrics']['mid_pct'],
                 'tags': t['tags'], 'note': t['note']})
    print(f"  {t['id']:32s} vol {t['volume']:.2f} gain {t['gain_db']:+.1f}dB", flush=True)

# 对照：不按定标、G=1.0 + volume=1.0 的"想当然换曲"效果
ref = next(t for t in man['tracks'] if t['id'] == '05-sacred-play-secret-place')
render(ref, 1.0, OUT / '_naive-05.mp3', vol=1.0)
print('  对照：05 未定标（G=1.0 / volume=1.0）')

Path(OUT / 'index.json').write_text(json.dumps(rows, ensure_ascii=False, indent=1))
print('写入', OUT)
