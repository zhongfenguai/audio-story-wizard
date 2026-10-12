#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""火山引擎「豆包语音合成 TTS 2.0」— glm 短视频产线配音工位

与 edge-tts 的区别：
  · 音色库 = 剪映/抖音同源（uranus_bigtts 系列），支持 emotion 情感参数
  · 支持 ICL 复刻系音色（ICL_uranus_*_tob）
  · 接口不返回字幕 → 本脚本逐句合成、量时长、自建 SRT/timing，句间停顿可控

接口: POST https://openspeech.bytedance.com/api/v3/tts/unidirectional
鉴权: X-Api-Key (新版控制台) + X-Api-Resource-Id

用法:
  # 逐句合成整段旁白,产出 mp3 + srt + timing.json
  volc_tts.py --text-file narration.txt \
              --speaker zh_male_shenyeboke_uranus_bigtts \
              --out  audio/ep003.mp3 --srt audio/ep003.srt --timing audio/ep003.timing.json

  # 只合成一句,快速试听
  volc_tts.py --text "他这一生都在替别人活" --speaker zh_male_cixingjieshuonan_uranus_bigtts -o /tmp/a.mp3

  # 看推荐音色
  volc_tts.py --list
"""
import argparse
import base64
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import uuid

URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional'
KEY_CANDIDATES = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.volc_tts_key'),
    os.path.expanduser('~/.volc_tts_key'),
]
# 新版控制台的 API Key 与「服务」绑定:2.0 的 key 调不动 1.0 的音色,
# 反之亦然。故 1.0 资源(volc.service_type.10029)单独走这个槽位。
KEY_CANDIDATES_1_0 = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.volc_tts_key_1_0'),
    os.path.expanduser('~/.volc_tts_key_1_0'),
]
RES_1_0 = ('volc.service_type.10029', 'seed-tts-1.0', 'volc.megatts.default')

# 电台/叙事向候选（2.0 音色）。'ic' 表示需配 seed-icl-2.0 资源
SPEAKERS = [
    ('zh_male_shenyeboke_uranus_bigtts',        '深夜播客 2.0',     '深夜电台感,低沉叙事'),
    ('zh_male_cixingjieshuonan_uranus_bigtts',  '磁性解说男声 2.0', '剪映同款,解说腔'),
    ('zh_male_xuanyijieshuo_uranus_bigtts',     '悬疑解说 2.0',     '豆包/剪映同款,解说'),
    ('zh_male_baqiqingshu_uranus_bigtts',       '霸气青叔 2.0',     '有声阅读,番茄/剪映同款'),
    ('zh_male_gaolengchenwen_uranus_bigtts',    '高冷沉稳 2.0',     '沉稳克制'),
    ('zh_male_m191_uranus_bigtts',              '云舟 2.0',         '通用男声(官方主打)'),
    ('zh_male_chunhoudiyin_uranus_bigtts',      '醇厚低音 2.0',     'ICL 复刻系,低频厚'),
    ('zh_male_chenwenmingzai_uranus_bigtts',    '沉稳明仔 2.0',     'ICL 复刻系,客服沉稳'),
]


def ffmpeg_bin():
    for k in ('GLM_FFMPEG', 'FFMPEG_BIN'):
        v = os.environ.get(k)
        if v and os.path.exists(v):
            return v
    p = shutil.which('ffmpeg')
    if p:
        return p
    pat = os.path.expanduser(
        '~/.workbuddy/binaries/python/envs/*/lib/python*/site-packages/imageio_ffmpeg/binaries/ffmpeg-*')
    hits = sorted(glob.glob(pat))
    if hits:
        return hits[-1]
    raise RuntimeError('找不到 ffmpeg —— 设置环境变量 GLM_FFMPEG 指向二进制')


def probe_duration(ffmpeg, path):
    """本机无 ffprobe;用 ffmpeg -i 的 stderr 解析(此调用必定非零退出,只看输出)"""
    r = subprocess.run([ffmpeg, '-i', path], capture_output=True, text=True)
    out = (r.stderr or '') + (r.stdout or '')
    m = re.search(r'Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)', out)
    if not m:
        return 0.0
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


def load_key(explicit=None, slot_1_0=False):
    if explicit:
        return explicit.strip()
    envs = ('VOLC_TTS_API_KEY_1_0', 'VOLC_TTS_API_KEY') if slot_1_0 else ('VOLC_TTS_API_KEY',)
    for k in envs:
        v = os.environ.get(k)
        if v and v.strip():
            return v.strip()
    cands = (KEY_CANDIDATES_1_0 + KEY_CANDIDATES) if slot_1_0 else KEY_CANDIDATES
    for p in cands:
        p = os.path.normpath(p)
        if os.path.exists(p):
            s = open(p).read().strip()
            if s:
                return s
    hint = '.volc_tts_key_1_0' if slot_1_0 else '.volc_tts_key'
    raise SystemExit(f'缺少 API Key:--api-key / 环境变量 VOLC_TTS_API_KEY / {hint} 三者之一')


def pick_resource(speaker):
    """按音色名自动判断资源库(授权是分开的,选错会报 45000030/55000000)"""
    if speaker.startswith('ICL_'):
        return 'seed-icl-2.0'
    # 1.0 大模型音色:BV700_streaming 这类,或 *_moon_bigtts 后缀(含「情感电台 radio」风格)
    if re.match(r'^BV\d+', speaker) or speaker.endswith('_moon_bigtts'):
        return 'volc.service_type.10029'
    return 'seed-tts-2.0'


def synth(text, speaker, key, resource=None, emotion=None, emotion_scale=None,
          speech_rate=0, loudness_rate=0, fmt='mp3', sample_rate=24000, timeout=150,
          instruct=None):
    """返回音频 bytes。响应是若干 {"code":0,"data":"<b64>"} 顺序拼接的流

    instruct = additions.context_texts 语音指令(自然语言风格控制),
    仅 2.0 音色生效、不计费。例:"用深夜电台主播的语气读,语速慢,有呼吸感。"
    """
    rp = {'text': text, 'speaker': speaker,
          'audio_params': {'format': fmt, 'sample_rate': sample_rate}}
    if emotion:
        rp['audio_params']['emotion'] = emotion
    if emotion_scale is not None:
        rp['audio_params']['emotion_scale'] = emotion_scale
    if speech_rate:
        rp['audio_params']['speech_rate'] = speech_rate
    if loudness_rate:
        rp['audio_params']['loudness_rate'] = loudness_rate
    if instruct:
        # 注意:官方明确 context_texts 只取列表第一个值
        rp['additions'] = json.dumps({'context_texts': [instruct]}, ensure_ascii=False)
    body = json.dumps({'user': {'uid': 'glm-pipeline'}, 'req_params': rp}).encode('utf-8')
    req = urllib.request.Request(URL, data=body, method='POST', headers={
        'X-Api-Key': key,
        'X-Api-Resource-Id': resource or pick_resource(speaker),
        'Content-Type': 'application/json',
        'X-Api-Request-Id': str(uuid.uuid4()),
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        raise SystemExit(f'HTTP {e.code}: {e.read()[:300].decode("utf-8", "ignore")}')
    dec = json.JSONDecoder()
    s = raw.decode('utf-8', 'ignore')
    i, chunks, err = 0, [], None
    while i < len(s):
        while i < len(s) and s[i] in ' \r\n\t':
            i += 1
        if i >= len(s):
            break
        try:
            o, i = dec.raw_decode(s, i)
        except Exception:
            break
        if not isinstance(o, dict):
            continue
        code, msg = o.get('code'), str(o.get('message') or '')
        d = o.get('data')
        if isinstance(d, str) and d:
            chunks.append(d)
        elif code not in (0, None) and msg.strip().upper() not in ('', 'OK'):
            # 有 data 就是正常音频块;无 data 且 message 不是 OK/空 才算真错误
            err = o
            break
    if err:
        raise SystemExit(f'合成失败 code={err.get("code")} message={err.get("message")}')
    if not chunks:
        raise SystemExit('合成返回为空')
    return base64.b64decode(''.join(chunks))


def split_sentences(text):
    """按中文句末标点切句,标点跟随前句;过滤空句。

    另外把留白哨兵 `\\x01<序号>\\x02` 也当切点 —— 它由 main 从文本里的 `[+1.3]` 转换而来,
    所以 `[+X]` 可以写在**句中**(「今天分享的是刘震云的[+1.3]《一句顶一万句》。」),
    断句后成为两句,中间夹 X 秒静音。这样文稿读起来仍是一个完整句子。
    """
    # ⚠️ 哨兵必须用**前瞻** `(?=\x01)` 切在它之前,让哨兵归到后一句开头。
    # 写成 `(?<=\x02)` 会切在哨兵之后 → 哨兵留在前一句末尾被 TTS 读出来(实测多出 0.74s 的杂音)。
    parts = re.split(r'(?<=[。！？!?…；;])|(?=\x01)', text.replace('\n', ''))
    out = [p.strip() for p in parts if p and p.strip()]
    return out or [text.strip()]


def hms(sec):
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = sec % 60
    return f'{h:02d}:{m:02d}:{s:06.3f}'.replace('.', ',')


def main():
    ap = argparse.ArgumentParser(description='火山豆包 TTS 合成(glm 产线配音工位)')
    ap.add_argument('--text')
    ap.add_argument('--text-file')
    ap.add_argument('--speaker', default='zh_male_shenyeboke_uranus_bigtts')
    ap.add_argument('--resource-id')
    ap.add_argument('--emotion')
    ap.add_argument('--emotion-scale', type=float)
    ap.add_argument('--speech-rate', type=int, default=0, help='-50~100,100=2倍速')
    ap.add_argument('--loudness-rate', type=int, default=0, help='-50~100')
    ap.add_argument('-o', '--out', required=False, help='输出 mp3')
    ap.add_argument('--srt')
    ap.add_argument('--timing', help='产线 timing.json(cue 表)')
    ap.add_argument('--gap', type=float, default=0.24, help='句间静音秒(默认 0.24)')
    ap.add_argument('--api-key')
    ap.add_argument('--instruct', help='语音指令(context_texts),自然语言控制语气/情绪/节奏,仅2.0音色生效')
    ap.add_argument('--single', action='store_true', help='整段一次性合成(无字幕)')
    ap.add_argument('--list', action='store_true')
    a = ap.parse_args()

    if a.list:
        print('推荐音色(2.0):')
        for sid, name, note in SPEAKERS:
            print(f'  {sid:42s} {name:16s} {note}')
        return

    text = a.text or (open(a.text_file, encoding='utf-8').read() if a.text_file else '')
    text = re.sub(r'\s+', ' ', text).strip()
    if not text:
        raise SystemExit('没有文本:--text 或 --text-file')
    if not a.out:
        raise SystemExit('缺少 -o/--out')

    resource = a.resource_id or pick_resource(a.speaker)
    key = load_key(a.api_key, slot_1_0=(resource in RES_1_0))
    os.makedirs(os.path.dirname(os.path.abspath(a.out)) or '.', exist_ok=True)

    if a.single:
        audio = synth(text, a.speaker, key, a.resource_id, a.emotion, a.emotion_scale,
                      a.speech_rate, a.loudness_rate, instruct=a.instruct)
        open(a.out, 'wb').write(audio)
        print(f'✓ {a.out}  {len(audio)} bytes (整段合成,无字幕)')
        return

    ff = ffmpeg_bin()
    # 句中留白标记 `[+1.3]` → 哨兵 \x01<序号>\x02(见 split_sentences:哨兵本身也是切句点)
    marks = {}

    def _stash(m):
        i = len(marks)
        marks[i] = float(m.group(1))
        return f'\x01{i}\x02'

    text = re.sub(r'\[\+(\d+(?:\.\d+)?)\]', _stash, text)
    raw = split_sentences(text)
    # 句前留白:哨兵打头的那一句 = 它**之前**留 X 秒静音(**覆盖** --gap,不是叠加)。
    # 用途(2026-10-06):书名留到「书封停住」那一刻才出口 —— 快闪那一段只有胶卷咔哒,没有旁白。
    # 依据:对标《一生》快闪段人声带(0.3-3kHz)占比 62%,正文段 77~86% —— 它快闪时也不说话。
    # 标记本身不进 TTS、不进 timing/srt。
    gap_mark = re.compile(r'^\x01(\d+)\x02')
    sents, gaps = [], []
    for s in raw:
        m = gap_mark.match(s)
        gaps.append(marks[int(m.group(1))] if m else None)
        sents.append(s[m.end():] if m else s)
    tmp = tempfile.mkdtemp(prefix='volc_tts_')

    sil_cache = {}

    def sil_of(dur):
        """按时长缓存静音片段,避免同一长度重复压 mp3"""
        k = round(dur, 3)
        if k not in sil_cache:
            p = os.path.join(tmp, f'sil_{len(sil_cache):02d}.mp3')
            subprocess.run([ff, '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono',
                            '-t', str(dur), '-c:a', 'libmp3lame', '-b:a', '64k', p],
                           capture_output=True)
            sil_cache[k] = p
        return sil_cache[k]

    pieces, cues, cursor = [], [], 0.0

    print(f'逐句合成:{len(sents)} 句 · 音色 {a.speaker} · 资源 {resource}'
          + (f' · 情感 {a.emotion}' if a.emotion else '')
          + (f' · 指令「{a.instruct[:20]}…」' if a.instruct else ''))
    for n, s in enumerate(sents, 1):
        if n > 1:
            g = a.gap if gaps[n - 1] is None else gaps[n - 1]
            if g > 0:
                pieces.append(sil_of(g))
                cursor += g
                if gaps[n - 1] is not None:
                    print(f'  ⏸ 留白 {g}s → 第 {n} 句之前(覆盖默认 gap)')
        data = synth(s, a.speaker, key, a.resource_id, a.emotion, a.emotion_scale,
                     a.speech_rate, a.loudness_rate, instruct=a.instruct)
        p = os.path.join(tmp, f'{n:03d}.mp3')
        open(p, 'wb').write(data)
        dur = probe_duration(ff, p)
        cues.append({'start': round(cursor, 3), 'end': round(cursor + dur, 3), 'text': s})
        cursor += dur
        pieces.append(p)
        print(f'  [{n:>3}/{len(sents)}] {dur:5.2f}s  {s[:24]}')

    lst = os.path.join(tmp, 'list.txt')
    with open(lst, 'w', encoding='utf-8') as f:
        for p in pieces:
            f.write(f"file '{p}'\n")
    r = subprocess.run([ff, '-y', '-f', 'concat', '-safe', '0', '-i', lst,
                        '-c', 'copy', a.out], capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit('拼接失败:' + r.stderr[-400:])

    if a.srt:
        with open(a.srt, 'w', encoding='utf-8') as f:
            for i, c in enumerate(cues, 1):
                f.write(f'{i}\n{hms(c["start"])} --> {hms(c["end"])}\n{c["text"]}\n\n')
    if a.timing:
        json.dump(cues, open(a.timing, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    total = probe_duration(ff, a.out)
    chars = len(re.findall(r'[\u4e00-\u9fff]', text))
    wpm = chars / total * 60 if total else 0
    print(f'✓ {a.out} · {total:.2f}s · {len(cues)} 句 · {chars} 字 · {wpm:.0f} 字/分')
    print(f'  中间产物: {tmp}')


if __name__ == '__main__':
    main()
