#!/usr/bin/env python3
"""CosyVoice2 合成器 —— glm voice 的 engine=cosyvoice 后端。

为什么按句合成:CosyVoice 不产字幕,逐句合成可以把每句时长精确记下来,
直接产出与 edge-tts 同格式的 SRT + timing 表,字幕对轴就不丢。

用法:
    python3 cosyvoice_synth.py --text 旁白.txt --out-prefix /path/ep \
        [--instruct "你是深夜电台的说书人..."] [--ref 参考音频.wav] [--speed 1.0]

产物:<out-prefix>.wav(24k 单声道拼接)、<out-prefix>.srt、<out-prefix>.timing.json
环境:~/.venvs/tts/bin/python(README 见 references/voice-selection.md);
权重:<repo>/models/CosyVoice2-0.5B(Apache-2.0,ModelScope iic/CosyVoice2-0.5B)。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

DEFAULT_INSTRUCT = ('你是深夜电台的说书人,用极具魅力的成熟男声,声音低沉温暖有磁性,'
                    '标准播音腔,像讲一个故事一样娓娓道来,语速沉稳偏慢。<|endofprompt|>')
DEFAULT_REF = '/tmp/ref_yunjian.wav'


def split_sentences(text: str) -> list[str]:
    """按句末标点切;书名号里的句末标点不切(粗处理:书名号先占位)。"""
    placeholders = {}

    def protect(m):
        key = f'\x00{len(placeholders)}\x00'
        placeholders[key] = m.group(0)
        return key

    text = re.sub(r'《[^》]*》', protect, text)
    parts = [p for p in re.split(r'(?<=[。?!;])', text) if p.strip()]
    out = []
    for p in parts:
        for key, val in placeholders.items():
            p = p.replace(key, val)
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
    ap.add_argument('--instruct', default=DEFAULT_INSTRUCT)
    ap.add_argument('--ref', default=DEFAULT_REF)
    ap.add_argument('--speed', type=float, default=1.0)
    ap.add_argument('--model-dir', default='<repo>/models/CosyVoice2-0.5B')
    args = ap.parse_args()

    sys.path.insert(0, '/tmp/CosyVoice')
    sys.path.insert(0, '/tmp/CosyVoice/third_party/Matcha-TTS')
    import torch  # noqa: F401
    import torchaudio
    from cosyvoice.cli.cosyvoice import CosyVoice2

    text = Path(args.text).read_text(encoding='utf-8').strip()
    sentences = split_sentences(text)
    if not sentences:
        print('no text', file=sys.stderr)
        return 1

    model = CosyVoice2(args.model_dir, load_jit=False, load_trt=False, fp16=False)
    pieces, cues, t = [], [], 0.0
    for sent in sentences:
        wav_chunks = []
        for out in model.inference_instruct2(sent, args.instruct, args.ref,
                                             stream=False, speed=args.speed):
            wav_chunks.append(out['tts_speech'])
        if not wav_chunks:
            print(f'empty synthesis: {sent[:12]}', file=sys.stderr)
            return 2
        wav = torch.cat(wav_chunks, dim=1)
        dur = wav.shape[1] / 24000
        pieces.append(wav)
        cues.append({'start': round(t, 3), 'end': round(t + dur, 3), 'text': sent})
        t += dur
        print(f'  {dur:5.1f}s  {sent[:18]}', flush=True)

    full = torch.cat(pieces, dim=1)
    torchaudio.save(f'{args.out_prefix}.wav', full, 24000)
    srt = ''.join(f'{i + 1}\n{fmt_srt(c["start"])} --> {fmt_srt(c["end"])}\n{c["text"]}\n\n'
                  for i, c in enumerate(cues))
    Path(f'{args.out_prefix}.srt').write_text(srt, encoding='utf-8')
    Path(f'{args.out_prefix}.timing.json').write_text(
        json.dumps(cues, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'DONE {t:.1f}s -> {args.out_prefix}.wav/.srt/.timing.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
