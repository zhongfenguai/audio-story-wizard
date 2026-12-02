#!/usr/bin/env python3
"""assets/bgm 全库定标 —— 在产线完整链（tone → amix → loudnorm）之后测「停顿处 − 人声 p95」。

求解的是一个**总增益** G（等价于 yaml 里 gain_db 与 volume 的乘积），不是单独的 volume：
  曲库里电平差最大 18dB，而 volume 被产线夹在 [0.01, 1]，轻的曲子永远垫不住。
  G ≤ 1  → volume = G,   gain_db = 0
  G > 1  → volume = 1.0, gain_db = 20·log10(G)      （素材级预增益，`glm bgm use` 自动带入）

基准 = 现役 old-old-love；默认读取 manifest.calibration.target_offset_db（当前 -1.5）。
`BGM_TARGET_OFFSET_DB=-1.5` 可显式覆盖；负值 = 全库所有曲目统一更轻，基准曲也一起重新求解。

饱和判定：如果连加几轮比例不再上升（loudnorm 因 TP 超限转 dynamic 压限），
  标 feasible=false —— 这首曲子的峰值因子撑不到目标比例，别硬塞，换曲。

口径与 v4 一致：基准 = 现役 old-old-love，完整链后测「停顿 p10 − 人声 p95」。
"""
import os
import json, subprocess, sys
from pathlib import Path
import numpy as np

FF = 'ffmpeg'
_REPO_ROOT = Path(__file__).resolve().parents[3]
VOICE = os.environ.get('BGM_VOICE', str(_REPO_ROOT / 'episodes' / 'ep032' / 'audio' / 'ep032.mp3'))
TONECH = ('acompressor=threshold=-20dB:ratio=4:attack=6:release=150:makeup=4,'
          'highshelf=f=2200:g=-6,lowshelf=f=180:g=2')
ROOT = Path(__file__).resolve().parents[2] / 'assets'
SFX = ROOT / 'sfx'
BGM = ROOT / 'bgm'
OUT = Path(__file__).resolve().parent / 'ab_bgm'
LUFS = -14
REF_TRACK = SFX / 'old-old-love-1038.mp3'
G_MAX = 30.0          # +29.5dB，超过就不是修电平而是要重新母带
TOL = 0.3


def _manifest_offset_db():
    """默认沿用 manifest 的全局目标偏移；没有 manifest 时回退 0。"""
    try:
        doc = json.loads((BGM / 'manifest.json').read_text())
        return float(doc.get('calibration', {}).get('target_offset_db', 0))
    except Exception:
        return 0.0


TARGET_OFFSET_DB = float(os.environ.get('BGM_TARGET_OFFSET_DB', _manifest_offset_db()))

if not OUT.is_dir():
    OUT.mkdir(parents=True)

DUR = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                            '-of', 'csv=p=0', VOICE], capture_output=True, text=True).stdout)


def measure(p):
    r = subprocess.run([FF, '-nostats', '-i', str(p), '-af', 'loudnorm=print_format=json',
                        '-f', 'null', '-'], capture_output=True, text=True)
    s = r.stderr
    j = s[s.rfind('{'):s.rfind('}') + 1]
    m = json.loads(j) if j.strip().startswith('{') else {}
    raw = subprocess.run([FF, '-v', 'error', '-i', str(p), '-vn', '-ac', '1',
                          '-ar', '16000', '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, dtype='<f4').astype(np.float64)
    n = 800
    k = len(x) // n
    rms = 20 * np.log10(np.maximum(np.sqrt((x[:k * n].reshape(k, n) ** 2).mean(axis=1)), 1e-9))
    return (float(m.get('input_i', 0)), float(m.get('input_tp', 0)),
            float(np.percentile(rms, 10)), float(np.percentile(rms, 95)))


def render(src, gain, out):
    subprocess.run([FF, '-y', '-v', 'error', '-i', VOICE, '-ss', '0', '-t', f'{DUR:.2f}',
                    '-i', str(src), '-filter_complex',
                    f'[0:a]{TONECH}[v];[1:a]volume={gain:.4f}[v2];'
                    f'[v][v2]amix=inputs=2:duration=first:normalize=0,'
                    f'loudnorm=I={LUFS}:TP=-2:LRA=11[o]',
                    '-map', '[o]', '-ac', '2', '-ar', '48000', str(out)], check=True)
    return measure(out)


def solve(src, ref):
    """返回 (gain, ratio, feasible, iters, lufs, tp)。"""
    g, prev_err, prev_ratio = 1.0, None, None
    for it in range(1, 7):
        lufs, tp, bed, voi = render(src, g, OUT / '_cur.wav')
        ratio = bed - voi
        err = ref - ratio
        sat = prev_err is not None and abs(err - prev_err) < 0.5 and abs(err) > 1.0
        print(f'    第{it}次 G={g:.3f} → 比例 {ratio:+.1f}（差 {err:+.1f} dB）'
              + ('  ← 饱和' if sat else ''), flush=True)
        if abs(err) < TOL:
            return g, ratio, True, it, lufs, tp
        if sat or g >= G_MAX:
            return g, ratio, False, it, lufs, tp
        prev_err, prev_ratio = err, ratio
        g = min(G_MAX, g * 10 ** (err / 20))
    return g, ratio, abs(err) < 1.0, it, lufs, tp


def main():
    print(f'配音全长 {DUR:.1f}s · 链 = tone → amix → loudnorm(I={LUFS},TP=-2)'
          + (f' · 全库目标偏移 {TARGET_OFFSET_DB:+.1f}dB' if TARGET_OFFSET_DB else '')
          + '\n')
    lufs, tp, bed, voi = render(REF_TRACK, 1.0, OUT / '_base.wav')
    base = bed - voi
    target = base + TARGET_OFFSET_DB
    print(f'基准 现役 old-old-love G=1.0 → {lufs:.2f} LUFS / TP {tp:.2f} / '
          f'停顿 {bed:.1f} 人声 {voi:.1f} → 基础比例 {base:+.1f} dB'
          + (f' · 目标偏移 {TARGET_OFFSET_DB:+.1f} dB → 目标 {target:+.1f} dB'
             if TARGET_OFFSET_DB else '')
          + '\n')

    # 基准曲本身也按新目标重新求解；否则它仍停在旧比例，全库就不是"统一降"。
    print('  ref-old-old-love', flush=True)
    g_ref, ratio_ref, ok_ref, it_ref, lufs_ref, tp_ref = solve(REF_TRACK, target)
    if g_ref <= 1.0:
        ref_volume, ref_gain_db = round(max(0.01, g_ref), 2), 0.0
    else:
        ref_volume, ref_gain_db = 1.0, round(20 * np.log10(g_ref), 1)
    rows = [{'id': 'ref-old-old-love', 'name': '现役 old-old-love',
             'gain_db': ref_gain_db, 'volume': ref_volume,
             'ratio': round(ratio_ref, 1), 'target_ratio': round(target, 1),
             'target_offset_db': TARGET_OFFSET_DB,
             'feasible': ok_ref, 'iter': it_ref,
             'lufs': round(lufs_ref, 2), 'tp': round(tp_ref, 2),
             'note': f'基准（全库目标偏移 {TARGET_OFFSET_DB:+.1f}dB）'}]

    tracks = sorted(list(BGM.glob('*.mp3')) + list((BGM / 'candidates').glob('*.mp3')))
    if '--sfx' in sys.argv:
        # 现役 Mixkit 曲目（可发布）—— 只取 BGM 类，音效（翻页/快门）不参与
        tracks = [SFX / f for f in (
            'beautiful-dream-493.mp3', 'ode-to-loneliness-520.mp3',
            'piano-reflections-22.mp3', 'romantic-getaway-88.mp3',
            'silent-descent-614.mp3', 'the-journey-79.mp3')]
        tracks = [t for t in tracks if t.exists()]
    for mp3 in tracks:
        print(f'  {mp3.stem}', flush=True)
        g, ratio, ok, it, lufs, tp = solve(mp3, target)
        gain_db = 20 * np.log10(g)
        if g <= 1.0:
            volume, gain_db = round(max(0.01, g), 2), 0.0
        else:
            volume, gain_db = 1.0, round(gain_db, 1)
        note = ''
        if not ok:
            note = ('峰值因子撑不到目标比例：加增益后 TP 触顶、loudnorm 转压限，'
                    f'只能到 {ratio:+.1f}dB（差 {target - ratio:+.1f}dB）')
        if tp > -2.05:
            note = (note + '；' if note else '') + 'TP 已触顶'
        rows.append({'id': mp3.stem, 'name': mp3.name, 'gain_db': gain_db,
                     'volume': volume, 'gain_raw': round(g, 3), 'ratio': round(ratio, 1),
                     'target_ratio': round(target, 1),
                     'target_offset_db': TARGET_OFFSET_DB,
                     'feasible': ok, 'iter': it, 'lufs': round(lufs, 2), 'tp': round(tp, 2),
                     'note': note})

    for f in OUT.glob('_*.wav'):
        f.unlink(missing_ok=True)

    print(f"\n{'曲目':<34}{'gain_db':>9}{'volume':>8}{'比例':>8}  备注")
    for r in rows:
        print(f"{r['id']:<34}{r['gain_db']:>9.1f}{r['volume']:>8.2f}{r['ratio']:>8.1f}  {r['note']}")
    out = BGM / '_calibration.json'
    # --sfx 轮是补充，合并进已有清单而不是覆盖（两轮结果要能同时存在于一份文件里）
    if '--sfx' in sys.argv and out.exists():
        merged = {r['id']: r for r in json.loads(out.read_text())}
        for r in rows[1:]:
            merged[r['id']] = r
        rows = list(merged.values())
    out.write_text(json.dumps(rows, ensure_ascii=False, indent=1))
    bad = [r for r in rows if not r['feasible']]
    print(f'\n写入 {out}' + (f'\n⚠ {len(bad)} 首不可达：{", ".join(r["id"] for r in bad)}' if bad else ''))


if __name__ == '__main__':
    main()
