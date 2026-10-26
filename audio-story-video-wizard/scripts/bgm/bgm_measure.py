#!/usr/bin/env python3
"""assets/bgm 曲库测量 —— 统一「前 120s」口径（与赛道对标一致）。

输出两项：
  1) 频段/重心/滚降/起音密度/动态 —— 16kHz、STFT 2048/512，谱中位数（spectral median bed）
  2) 调性 + BPM —— Krumhansl-Kessler 轮廓 + 起始包络自相关（倍频归一）

为什么是前 120s：全曲测会被人声段/桥段/尾奏拉偏（Sicilian Cafe 全曲重心 72Hz、
前 30s 却是 95Hz）。短视频只用前 60~90s，必须按实际使用窗口测。
"""
import json, subprocess, sys
from pathlib import Path
import numpy as np

SR, NFFT, HOP = 16000, 2048, 512
HEAD = 120
BANDS = [(20, 120, 'sub'), (120, 250, 'low'), (250, 2000, 'mid'),
         (2000, 5000, 'himid'), (5000, 8000, 'hi')]
MAJ = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MIN = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']


def decode(p, head=HEAD):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-t', str(head), '-i', str(p), '-vn',
                          '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype='<f4').astype(np.float64)


def frames(x):
    n = 1 + max(0, (len(x) - NFFT) // HOP)
    return np.lib.stride_tricks.as_strided(x, shape=(n, NFFT),
                                           strides=(x.strides[0] * HOP, x.strides[0]))


def measure(x):
    fr = frames(x)
    mag = np.abs(np.fft.rfft(fr * np.hanning(NFFT), axis=1))
    psd = mag ** 2
    freq = np.fft.rfftfreq(NFFT, 1 / SR)
    bed = np.median(psd, axis=0)
    tot = sum(bed[(freq >= lo) & (freq < hi)].sum() for lo, hi, _ in BANDS) or 1e-12
    pos = bed > 0
    centroid = float((freq[pos] * bed[pos]).sum() / max(bed[pos].sum(), 1e-12))
    out = {'centroid': round(centroid)}
    for lo, hi, name in BANDS:
        out['b_' + name] = round(float(bed[(freq >= lo) & (freq < hi)].sum() / tot * 100), 1)
    low = round(out['b_sub'] + out['b_low'], 1)
    high = round(out['b_himid'] + out['b_hi'], 1)
    out['low_pct'], out['mid_pct'], out['high_pct'] = low, out['b_mid'], high

    m = np.log1p(mag)
    flux = np.maximum(0, np.diff(m, axis=0)).sum(axis=1)
    thr = flux.mean() + 1.2 * flux.std()
    out['onsets'] = round(float(((flux > thr) & (flux >= np.roll(flux, 1))).sum()
                                / (len(flux) * HOP / SR)), 2)
    rms = np.sqrt((fr ** 2).mean(axis=1))
    d = 20 * np.log10(np.maximum(rms, 1e-9))
    out['dyn_sigma'] = round(float(d.std()), 1)
    out['dyn_range'] = round(float(np.percentile(d, 95) - np.percentile(d, 5)), 1)
    out['rms120'] = round(float(20 * np.log10(max(np.sqrt((x ** 2).mean()), 1e-9))), 1)
    return out, mag, freq


def key_bpm(mag, freq):
    mk = (freq >= 65) & (freq <= 1000)
    midi = 69 + 12 * np.log2(np.maximum(freq[mk], 1e-9) / 440.0)
    pc = np.mod(np.round(midi).astype(int), 12)
    psd = (mag ** 2)[:, mk].mean(axis=0)
    ch = np.zeros(12)
    for i, k in enumerate(pc):
        ch[k] += psd[i]
    ch = ch / (np.linalg.norm(ch) or 1)

    def corr(prof):
        return [float(np.corrcoef(ch, np.roll(prof, r))[0, 1]) for r in range(12)]

    cmaj, cmin = corr(MAJ), corr(MIN)
    iM, im = int(np.argmax(cmaj)), int(np.argmax(cmin))
    if cmaj[iM] >= cmin[im]:
        mode, key, conf = 'major', NOTES[iM], cmaj[iM]
    else:
        mode, key, conf = 'minor', NOTES[im], cmin[im]

    env = np.maximum(0, np.diff(np.log1p(mag), axis=0)).sum(axis=1)
    env = env - env.mean()
    fps = SR / HOP
    ac = np.correlate(env, env, 'full')[len(env) - 1:]
    ac /= (ac[0] or 1)
    lo, hi = int(fps * 60 / 180), int(fps * 60 / 40)
    if hi < len(ac):
        seg = ac[lo:hi]
        pk = lo + int(np.argmax(seg))
        while pk * 2 < hi and ac[pk * 2] > ac[pk] * 0.85:
            pk *= 2
        bpm, strength = 60 * fps / pk, float(ac[pk])
        # 优先慢拍：自相关在半速（pk×2）处同样有峰时，说明测到的是双拍。
        # 抒情钢琴尤其常见 —— old-old-love 人工标注 47，算法直接取峰得 93.8（正好 2×）。
        # 只在半速仍 >= 42 BPM 时才翻，否则会把 67 的曲子压到 33.5。
        if pk * 2 < len(ac) and ac[pk * 2] > ac[pk] * 0.85 and 60 * fps / (pk * 2) >= 42:
            pk *= 2
            bpm, strength = 60 * fps / pk, float(ac[pk])
        # 倍频折叠：把 >110 的快拍减半（01=133.9→67、03=117.2→59、09=144.2→72）
        while bpm > 110 and bpm / 2 >= 42:
            bpm /= 2
        while bpm < 42 and bpm * 2 <= 180:
            bpm *= 2
    else:
        bpm, strength = 0.0, 0.0
    return {'key': key, 'mode': mode, 'key_conf': round(conf, 2),
            'bpm': round(bpm, 1), 'beat_strength': round(strength, 2)}


def probe(p):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries',
                        'format=duration,bit_rate', '-of', 'json', str(p)],
                       capture_output=True, text=True)
    d = json.loads(r.stdout).get('format', {})
    return {'dur_s': round(float(d.get('duration', 0)), 1),
            'kbps': round(float(d.get('bit_rate', 0)) / 1000)}


def main():
    root = Path(__file__).resolve().parents[2] / 'audio-story-video-wizard' / 'assets' / 'bgm'
    if '--sfx' in sys.argv:
        # 现役 Mixkit 曲目（可发布）—— 输入是 assets/sfx，输出合并进同一份 _metrics.json
        src_dir = root.parent / 'sfx'
        names = ['old-old-love-1038.mp3', 'beautiful-dream-493.mp3', 'ode-to-loneliness-520.mp3',
                 'piano-reflections-22.mp3', 'romantic-getaway-88.mp3',
                 'silent-descent-614.mp3', 'the-journey-79.mp3']
        files = [src_dir / n for n in names if (src_dir / n).exists()]
    else:
        files = sorted(list(root.glob('*.mp3')) + list((root / 'candidates').glob('*.mp3')))
    ingest = {r['id']: r for r in json.load(open(root / '_ingest.json'))}
    out = []
    for mp3 in files:
        tid = mp3.stem
        x = decode(mp3)
        f, mag, freq = measure(x)
        f.update(key_bpm(mag, freq))
        f.update(probe(mp3))
        meta = ingest.get(tid, {})
        f.update({'id': tid, 'file': mp3.name, 'tag': meta.get('tag'),
                  'title': meta.get('title'), 'singer': meta.get('singer')})
        out.append(f)
        print(f"{tid:34s} 心{f['centroid']:>5} 低{f['low_pct']:>5.1f} 中{f['mid_pct']:>5.1f} "
              f"高{f['high_pct']:>4.1f} {f['key']:>3}{f['mode'][:3]} {f['bpm']:>5.1f}BPM "
              f"rms{f['rms120']:>6.1f} {f['dur_s']:>6.1f}s {f['kbps']}k", flush=True)
    target = root / '_metrics.json'
    if '--sfx' in sys.argv and target.exists():
        merged = {m['id']: m for m in json.loads(target.read_text())}
        for m in out:
            merged[m['id']] = m
        out = list(merged.values())
    target.write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print('\n写入', target, len(out), '首')


if __name__ == '__main__':
    main()
