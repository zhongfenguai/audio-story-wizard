#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立朗读单元内部的长静音规整。

使用帧级 RMS 找低电平区间，把超过 threshold 的区间压至 target。
删除区从静音段前部起删，保留后部目标长度；protected_ranges 按原音频时间保护区间。

生产只处理单元内部音频，计划定义的语义间隔在规整和变速完成后插入。
整片 --scan 和 --timing 用于诊断，不能替代语义边界校验或发音听审。
"""
import argparse
import json
import os
import re
import subprocess
import sys
import wave

import numpy as np

# -38 dBFS 转 s16 幅度 —— 与 voicestudio_tts.detect_silences 的默认噪声门同值。
# 别单独调它:两处口径必须一致,否则"扫出来的静音"和"压掉的静音"不是同一批。
AMP_THRESHOLD = int(round(10 ** (-38 / 20.0) * 32768))   # ≈ 412 (s16 尺度)
MIN_SILENCE_S = 0.12      # 短于此不算"停顿"(正常语流里的音素间隙)
MERGE_GAP_S = 0.06        # 两段静音之间夹 <60ms 的杂音 → 并成一段
FRAME_MS = 10             # 静音判定的帧长(帧级 RMS,见 _runs 的注释)


def _runs(x, sr, amp_thresh, min_s, merge_gap_s):
    """返回静音段 [(start_sample, end_sample), ...]（已合并碎片、已过滤短段）。

    🔴 **必须用帧级 RMS,不能用瞬时幅度**:语音波形每个基频周期都过零两次,
    `|x| < 门限` 会把所有过零点判成"静音"(实测 quiet 占比 53%、6.6 万个 run),
    再被合并逻辑揉成一整段 —— 于是"全片都是静音"。ffmpeg 的 `silencedetect`
    内部同样是"持续低于门限"而非逐样本判定,这里与它对齐。
    10ms 帧 → 静音边界精度 10ms,足够(停顿阈值是 0.5s 量级)。
    """
    frame = max(1, int(sr * FRAME_MS / 1000))
    n = len(x) // frame
    if n == 0:
        return []
    X = x[:n * frame].astype(np.float64).reshape(n, frame)
    rms = np.sqrt((X ** 2).mean(axis=1))
    quiet = rms < amp_thresh
    if not quiet.any():
        return []
    d = np.diff(quiet.astype(np.int8))
    starts = list(np.flatnonzero(d == 1) + 1)
    ends = list(np.flatnonzero(d == -1) + 1)
    if quiet[0]:
        starts.insert(0, 0)
    if quiet[-1]:
        ends.append(n)
    spans = [(a * frame, min(b * frame, len(x))) for a, b in zip(starts, ends)]
    merged = []
    for a, b in spans:
        if merged and (a - merged[-1][1]) / sr < merge_gap_s:
            merged[-1] = (merged[-1][0], b)
        else:
            merged.append((a, b))
    return [(a, b) for a, b in merged if (b - a) / sr >= min_s]


def scan_pauses(x, sr, threshold_s, amp_thresh=AMP_THRESHOLD,
                min_s=MIN_SILENCE_S, merge_gap_s=MERGE_GAP_S):
    """列出会被压的停顿:[{'at_s','dur_s','target_s'}]。"""
    out = []
    for a, b in _runs(x, sr, amp_thresh, min_s, merge_gap_s):
        dur = (b - a) / sr
        if dur > threshold_s:
            out.append({'at_s': round(a / sr, 3), 'dur_s': round(dur, 3)})
    return out


def scan_inner(x, sr, cues, threshold_s, edge_margin_s=0.10,
               amp_thresh=AMP_THRESHOLD, min_s=MIN_SILENCE_S, merge_gap_s=MERGE_GAP_S):
    """扫**句子内部**的超长静音 —— 供 `glm check` 判"规整是否真的生效"。

    为什么要按句切、还要排除贴边:
      · 全片最长静音**判不了**这个 —— 显式留白(`[+X]`,如 ep011 句3 前的 1.3s)
        本来就该长,它比任何句内停顿都长。
      · 句首/句尾的静音是**跨 cue 的**(切句边界落在静音中点,静音被分给相邻两句),
        那是句间间隔不是句内停顿,用 `edge_margin_s` 排除。
    """
    hits = []
    for i, c in enumerate(cues):
        s, e = float(c['start']), float(c['end'])
        a0, a1 = int(round(s * sr)), int(round(e * sr))
        if a1 - a0 <= int(0.4 * sr):
            continue
        for a, b in _runs(x[a0:a1], sr, amp_thresh, min_s, merge_gap_s):
            dur = (b - a) / sr
            if dur <= threshold_s:
                continue
            # 贴边 = 跨 cue 的间隔,不算句内
            if a / sr < edge_margin_s or (a1 - a0 - b) / sr < edge_margin_s:
                continue
            hits.append({'sent': i, 'at_s': round((a0 + a) / sr, 3), 'dur_s': round(dur, 3)})
    return hits


def regulate_pcm_bytes(data, sr, threshold_s, target_s,
                       amp_thresh=AMP_THRESHOLD, min_s=MIN_SILENCE_S,
                       merge_gap_s=MERGE_GAP_S, protected_ranges=()):
    """把 data(s16le PCM bytes)里 >threshold 的静音压到 target。

    返回 (新 bytes, 改动列表)。threshold_s <= 0 时原样返回(显式关掉)。
    """
    if threshold_s <= 0:
        return data, []
    x = np.frombuffer(data, dtype='<i2')
    changes = []
    cuts = []
    for a, b in _runs(x, sr, amp_thresh, min_s, merge_gap_s):
        dur = (b - a) / sr
        if dur <= threshold_s:
            continue
        # 保留句的范围以原始组时间为准；跨句静音只要与其重叠，也完整保留。
        if any(a / sr < end and b / sr > start for start, end in protected_ranges):
            continue
        drop = int(round((dur - target_s) * sr))
        if drop <= 0:
            continue
        # 🔴 v2(2026-10-10):删除区**从静音段前部起**,不再"从中点往两边删"。
        #
        # 病根:模型常在字尾后吐一小段气声/口腔杂音(谱平坦度 0.06~0.08,
        # 是浊音的 30~40 倍 ⇒ 不是韵尾,是 artefact)。这类杂音紧贴前字的字尾,
        # 被 MERGE_GAP_S 并进同一个静音段。旧实现取段中点 ±drop/2:
        # 中点一旦落在杂音块上,就把那块**切成半截**——保留半个上升沿
        # ⇒ 新的咔哒声,比原本的杂音更刺耳(用户原话:「规整之后更严重」)。
        #
        # v2 的语义:从 a 起删 drop。a 的定义(rms < -38dBFS)就是"这里已无可听
        # 语音",所以不会切到字的可听部分;而紧贴字尾的那些杂音块正好落在
        # [a, a+drop] 里,被**整块**吃掉。保留的是段**后部**的干净静音
        # (target 秒),听感 = 字 → target 静音 → 下一字,与旧版总长完全一致。
        #
        # 边界:drop = dur - target ⇒ a+drop = b - target ≤ b,数学上不会越界,
        # 仍 clamp 一次防浮点误差。
        start = a
        end = min(a + drop, b)
        cuts.append((start, end))
        changes.append({'at_s': round(a / sr, 3), 'from_s': round(dur, 3),
                        'to_s': round(target_s, 3)})
    if not cuts:
        return data, []
    pieces, prev = [], 0
    for a, b in cuts:
        pieces.append(x[prev:a])
        prev = b
    pieces.append(x[prev:])
    return np.concatenate(pieces).astype('<i2').tobytes(), changes


# ------------------------------------------------------------------ CLI

FF = os.environ.get('FFMPEG') or 'ffmpeg'


def _to_wav(src, dst, sr=24000):
    subprocess.run([FF, '-y', '-i', src, '-ar', str(sr), '-ac', '1', dst],
                   capture_output=True, check=True)


def _read_wav(path):
    with wave.open(path) as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype='<i2'), w.getframerate()


def _write_wav(path, x, sr):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(x.astype('<i2').tobytes())


def main():
    ap = argparse.ArgumentParser(description='句内静音规整器(压短超长停顿)')
    ap.add_argument('infile')
    ap.add_argument('-o', '--out')
    ap.add_argument('--threshold', type=float, default=0.50,
                    help='多长算"太长"(秒),超过就压。默认 0.50;<=0 = 关闭')
    ap.add_argument('--target', type=float, default=0.30,
                    help='压到多长(秒)。默认 0.30')
    ap.add_argument('--scan', action='store_true', help='只报告,不写文件')
    ap.add_argument('--timing', help='cue 表 JSON。给了就按句统计**句内**停顿(判据模式)')
    ap.add_argument('--json', action='store_true', help='判据模式:输出单行 JSON')
    ap.add_argument('--amp-threshold', type=int, default=AMP_THRESHOLD,
                    help=f'静音判定的 s16 幅度门(默认 {AMP_THRESHOLD} = -38dBFS)')
    a = ap.parse_args()

    tmp = a.infile + '.reg.wav'
    _to_wav(a.infile, tmp)
    try:
        x, sr = _read_wav(tmp)
        total = len(x) / sr

        # ---- 判据模式:按句统计句内停顿(排除贴边的跨 cue 间隔)
        if a.timing:
            cues = json.load(open(a.timing, encoding='utf-8'))
            hits = scan_inner(x, sr, cues, a.threshold, amp_thresh=a.amp_threshold)
            worst = max([h['dur_s'] for h in hits], default=0.0)
            if a.json:
                print(json.dumps({'total_s': round(total, 3), 'threshold_s': a.threshold,
                                  'count': len(hits), 'max_s': worst, 'hits': hits},
                                 ensure_ascii=False))
            else:
                print(f'{os.path.basename(a.infile)} · {total:.2f}s · '
                      f'句内停顿 >{a.threshold}s:{len(hits)} 处 · 最长 {worst:.2f}s')
                for h in hits:
                    print(f"   句{h['sent']:>2} @{h['at_s']:7.2f}s  {h['dur_s']:.2f}s")
            return 0

        holes = scan_pauses(x, sr, a.threshold, a.amp_threshold)
        saved = sum(h['dur_s'] - min(a.target, h['dur_s']) for h in holes)
        print(f'{os.path.basename(a.infile)} · {total:.2f}s · '
              f'句内停顿 >{a.threshold}s 的 {len(holes)} 处 · 预计省 {saved:.2f}s')
        for h in holes:
            print(f"   +{h['at_s']:7.2f}s  {h['dur_s']:.2f}s → {a.target:.2f}s")
        if a.scan:
            return 0
        if not a.out:
            raise SystemExit('要写文件就加 -o/--out(或加 --scan 只看报告)')
        y, changes = regulate_pcm_bytes(x.tobytes(), sr, a.threshold, a.target,
                                        a.amp_threshold)
        _write_wav(tmp, np.frombuffer(y, dtype='<i2'), sr)
        r = subprocess.run([FF, '-y', '-i', tmp, '-c:a', 'libmp3lame', '-b:a', '192k',
                            a.out], capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit('mp3 编码失败:' + r.stderr[-300:])
        print(f'✓ {a.out} · 实压 {len(changes)} 处 · 新时长 {total - saved:.2f}s '
              f'(省 {saved:.2f}s / {(saved / total * 100):.1f}%)')
        return 0
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


if __name__ == '__main__':
    main()
