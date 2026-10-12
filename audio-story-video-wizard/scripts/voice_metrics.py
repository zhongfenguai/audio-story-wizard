#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""音色声学量化:基频(f0) / 谱心(spectral centroid) / 峰值电平

用途:把候选配音与对标音频放在同一把尺子上比对。
对标锚点(「对标账号E」书评):基频 137.9Hz / 谱心 1239Hz / 语音峰 -6.6dB

用法: voice_metrics.py <audio1> [audio2 ...]
"""
import glob
import os
import shutil
import subprocess
import sys
import tempfile
import wave

import numpy as np


def ffmpeg_bin():
    for k in ('GLM_FFMPEG', 'FFMPEG_BIN'):
        v = os.environ.get(k)
        if v and os.path.exists(v):
            return v
    p = shutil.which('ffmpeg')
    if p:
        return p
    hits = sorted(glob.glob(os.path.expanduser(
        '~/.workbuddy/binaries/python/envs/*/lib/python*/site-packages/imageio_ffmpeg/binaries/ffmpeg-*')))
    if hits:
        return hits[-1]
    raise RuntimeError('找不到 ffmpeg')


FF = ffmpeg_bin()


def load(path, sr=16000):
    tmp = tempfile.mktemp(suffix='.wav')
    r = subprocess.run([FF, '-y', '-i', path, '-ac', '1', '-ar', str(sr), '-f', 'wav', tmp],
                       capture_output=True)
    if not os.path.exists(tmp):
        raise RuntimeError('转码失败:' + r.stderr.decode('utf-8', 'ignore')[-200:])
    with wave.open(tmp, 'rb') as w:
        rate = w.getframerate()
        n = w.getnframes()
        x = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
    os.remove(tmp)
    return rate, x


def f0_median(x, sr, fmin=60, fmax=420, frame=0.04, hop=0.01):
    fl, hl = int(frame * sr), int(hop * sr)
    out = []
    for i in range(0, len(x) - fl, hl):
        seg = x[i:i + fl]
        if np.sqrt((seg ** 2).mean()) < 0.02:
            continue
        seg = seg - seg.mean()
        ac = np.correlate(seg, seg, 'full')[len(seg) - 1:]
        lo, hi = int(sr / fmax), int(sr / fmin)
        if hi >= len(ac):
            continue
        idx = int(np.argmax(ac[lo:hi])) + lo
        if ac[idx] < 0.35 * ac[0]:
            continue
        out.append(sr / idx)
    return float(np.median(out)) if out else 0.0


def centroid_median(x, sr, nfft=1024, hop=512):
    win = np.hanning(nfft)
    freqs = np.fft.rfftfreq(nfft, 1 / sr)
    out = []
    for i in range(0, len(x) - nfft, hop):
        seg = x[i:i + nfft] * win
        sp = np.abs(np.fft.rfft(seg))
        if sp.sum() / nfft < 0.02:
            continue
        out.append(float((sp * freqs).sum() / sp.sum()))
    return float(np.median(out)) if out else 0.0


def peak_db(x):
    return 20 * np.log10(float(np.abs(x).max()) + 1e-9)


def rms_db(x):
    return 20 * np.log10(float(np.sqrt((x ** 2).mean())) + 1e-9)


def main():
    files = sys.argv[1:]
    if not files:
        print(__doc__)
        return
    print(f'{"文件":34s} {"基频Hz":>8s} {"谱心Hz":>8s} {"峰值dB":>8s} {"RMS dB":>8s} {"时长s":>7s}')
    print('-' * 80)
    for f in files:
        if not os.path.exists(f):
            continue
        sr, x = load(f)
        name = os.path.basename(f)
        if len(name) > 32:
            name = name[:30] + '..'
        print(f'{name:34s} {f0_median(x, sr):8.1f} {centroid_median(x, sr):8.0f} '
              f'{peak_db(x):8.1f} {rms_db(x):8.1f} {len(x)/sr:7.1f}')
    print('\n对标锚点(「对标账号E」书评): 基频 137.9Hz / 谱心 1239Hz / 语音峰 -6.6dB')


if __name__ == '__main__':
    main()
