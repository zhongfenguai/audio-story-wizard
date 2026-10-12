#!/usr/bin/env python3
"""Kokoro-82M 本地合成器 —— edge-tts 之外的第二个免费引擎(engine: kokoro)。

为什么有它:edge-tts 中文只有 14 个音色且不支持说话风格;Kokoro-82M 是 Apache-2.0、
82M 参数、CPU 可跑(内存约 400MB)、自带中文男声 zm_yunjian / zm_yunyang。
本机 M1 16GB 实测:一条 40 字测试句约 2 秒出声。

产物:<out-prefix>.wav(24k 单声道)、<out-prefix>.srt、<out-prefix>.timing.json
(SRT/timing 按句时长等比分摊 —— Kokoro 不返回分句时间戳,精度不如 edge 的 SentenceBoundary)

环境(已装好,勿重复装):
    ~/.workbuddy/binaries/python/envs/default/bin/pip install kokoro-onnx soundfile
模型:
    <repo>/models/kokoro/model.onnx      (325MB,来自 hf-mirror 镜像)
    <repo>/models/kokoro/voices_all.npz  (中文 5 音色,已合并)

三个踩过的坑(改代码前先看):
1. **HF/GitHub release 直连在本机被代理切断**(curl exit 56,0 字节)。必须用镜像:
   https://hf-mirror.com/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/...
2. **voices/*.bin 是裸 float32 流,不是 .npy 也不是 pickle**,np.load 直接读会失败。
   正确读法:np.frombuffer(open(p,'rb').read(), dtype=np.float32).reshape(510, 1, 256)
3. **style 张量必须是 rank 2**,reshape 成 (510,256) 会报
   "Invalid rank for input: style Got: 1 Expected: 2";中文语言代码是 **cmn**,写 zh 会报
   "language zh is not supported by the espeak backend"。
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

MODEL = '<repo>/models/kokoro/model.onnx'
VOICES = '<repo>/models/kokoro/voices_all.npz'
ZH_VOICES = ['zm_yunjian', 'zm_yunyang', 'zm_benchmark', 'zf_xiaoxiao', 'zf_xiaoni']


def split_sentences(text: str) -> list[str]:
    placeholders: dict[str, str] = {}

    def protect(m):
        key = f'\x00{len(placeholders)}\x00'
        placeholders[key] = m.group(0)
        return key

    text = re.sub(r'《[^》]*》', protect, text)
    parts = [p for p in re.split(r'(?<=[。?!;])', text) if p.strip()]
    out = []
    for p in parts:
        for k, v in placeholders.items():
            p = p.replace(k, v)
        out.append(p.strip())
    return out


def fmt_srt(t: float) -> str:
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{s:02d},{ms:03d}'


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--text', required=True)
    ap.add_argument('--out-prefix', required=True)
    ap.add_argument('--voice', default='zm_yunjian')
    ap.add_argument('--speed', type=float, default=1.0)
    ap.add_argument('--lang', default='cmn')
    args = ap.parse_args()

    import numpy as np
    import soundfile as sf
    from kokoro_onnx import Kokoro

    text = Path(args.text).read_text(encoding='utf-8').strip()
    k = Kokoro(MODEL, VOICES)
    sentences = split_sentences(text)

    chunks, srt, timing, t = [], [], [], 0.0
    for i, s in enumerate(sentences, 1):
        audio, sr = k.create(s, voice=args.voice, speed=args.speed, lang=args.lang)
        dur = len(audio) / sr
        chunks.append(audio)
        srt.append(f'{i}\n{fmt_srt(t)} --> {fmt_srt(t + dur)}\n{s}\n')
        timing.append({'i': i, 'text': s, 'start': round(t, 3), 'end': round(t + dur, 3)})
        t += dur

    out = Path(args.out_prefix)
    out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(f'{out}.wav', np.concatenate(chunks), 24000)
    Path(f'{out}.srt').write_text('\n'.join(srt), encoding='utf-8')
    Path(f'{out}.timing.json').write_text(
        json.dumps({'voice': args.voice, 'speed': args.speed, 'seg': timing}, ensure_ascii=False, indent=1),
        encoding='utf-8')
    print(f'{out}.wav  {t:.2f}s · {len(sentences)} 句 · voice={args.voice}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
