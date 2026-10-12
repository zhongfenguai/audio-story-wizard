#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""剪映配音工位 —— 把剪映(JianyingPro/VideoFusion)当产线配音引擎用。

背景(2026-10-10 实测定案)
--------------------------
· 剪映无 API / 无本地端口,朗读只能 GUI 手点 → 人工步骤 = 粘贴文案 + 点「开始朗读」,一次。
· 剪映朗读生成的 mp3 会落盘:正式朗读 → ~/Movies/JianyingPro/User Data/Cache/tts/,
  试听 → Cache/tryInputText/(被截断成几秒,不可用)。
· 剪映 mp3 **没有句级时间轴** → 本脚本用本机 VoiceStudio 的 faster-whisper 转录,
  与文稿做字符级对齐,补出产线同款 timing.json + srt。

用法
----
  # ① 备稿:旁白清洗后进剪贴板,并打印剪映操作步骤
  jianying_voice.py prep --ep episodes/ep011

  # ② (你在剪映里: 新建草稿 → 粘贴 → 选中文本 → 文本朗读 → 选音色 → 开始朗读)

  # ③ 收音:抓最新落盘朗读 → 转录对齐 → 产出 <stem>.jianying.{mp3,timing.json,srt}
  jianying_voice.py pull --ep episodes/ep011

产物用 `.jianying.` 后缀,**不覆盖** VoiceStudio 正主文件 —— 先 A/B 听完再定去留。
验收:总时长应在旁白字数/248wpm 估算值的 ±20% 内,否则多半抓到的是试听截断片段。
"""
from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

JY = Path.home() / 'Movies' / 'JianyingPro' / 'User Data'
SEARCH_ROOTS = [JY / 'Cache' / 'tts', JY / 'Cache' / 'ttsTemp',
                JY / 'Projects', JY / 'Cache' / 'tryInputText']  # tryInputText 兜底,靠时长过滤挡掉
AUDIO_EXT = ('.mp3', '.wav', '.m4a', '.aac')
WPM = 248          # 产线默认语速(runbook §D)
VS_API = 'http://127.0.0.1:3900'


def ffmpeg_bin():
    if os.environ.get('GLM_FFMPEG'):
        return os.environ['GLM_FFMPEG']
    if shutil.which('ffmpeg'):
        return 'ffmpeg'
    import glob
    pat = os.path.expanduser(
        '~/.workbuddy/binaries/python/envs/*/lib/python*/site-packages/imageio_ffmpeg/binaries/ffmpeg-*')
    hits = sorted(glob.glob(pat))
    if hits:
        return hits[-1]
    raise RuntimeError('找不到 ffmpeg')


def probe_duration(ff, path):
    """本机无 ffprobe;ffmpeg -i 必定非零退出,只看输出"""
    r = subprocess.run([ff, '-i', path], capture_output=True, text=True)
    m = re.search(r'Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)',
                  (r.stderr or '') + (r.stdout or ''))
    if not m:
        return 0.0
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


def clean_narration(text):
    """产线旁白 → 剪映朗读文本:去 [+X] 留白标记(剪映不认)、压掉换行"""
    text = re.sub(r'\[\+\d+(?:\.\d+)?\]', '', text)
    return re.sub(r'\s+', '', text).strip()


def find_episode(root):
    eps = sorted(Path(root).glob('ep*.narration.txt'))
    if not eps:
        raise SystemExit(f'{root}/audio 下没有 ep*.narration.txt')
    stem = eps[0].name.replace('.narration.txt', '')
    return stem, eps[0].read_text(encoding='utf-8')


def split_sentences(text):
    sents = [s for s in re.split(r'(?<=[。！？!?…；;])', text) if s.strip()]
    # 闭引号/闭括号跟随前句:「……。」」 不许单飞
    for i in range(1, len(sents)):
        m = re.match(r'^[」』"』”\)）]+', sents[i])
        if m:
            sents[i - 1] += m.group(0)
            sents[i] = sents[i][m.end():]
    return [s for s in sents if s.strip()]


# ---------------------------------------------------------------- prep

def cmd_prep(ep_dir):
    audio = Path(ep_dir) / 'audio'
    stem, narration = find_episode(audio)
    text = clean_narration(narration)
    subprocess.run(['pbcopy'], input=text.encode('utf-8'), check=True)
    est = len(re.findall(r'[\u4e00-\u9fff]', text)) / WPM * 60
    print(f'✓ {stem} 朗读文案已进剪贴板({len(text)} 字,预计 ≈{est:.0f}s)\n')
    print('剪映操作(就这几步):')
    print('  1. 剪映 → 新建草稿(名字随手,如 jy-voice-<stem>)')
    print('  2. 文本 → 新建文本 → 粘贴(Cmd+V)整段文案')
    print('  3. 选中文本块 → 右侧「朗读」→ 选音色(如 温柔气泡音)')
    print('  4. 点「开始朗读」(⚠️ 别用试听,试听只有几秒)')
    print(f'  5. 完成后回来跑: jianying_voice.py pull --ep {ep_dir}')


# ---------------------------------------------------------------- 抓取

def collect_candidates():
    rows = []
    for root in SEARCH_ROOTS:
        if not root.is_dir():
            continue
        for dirpath, _d, files in os.walk(root):
            for name in files:
                if not name.lower().endswith(AUDIO_EXT):
                    continue
                p = Path(dirpath) / name
                try:
                    st = p.stat()
                except OSError:
                    continue
                if st.st_size < 8192:
                    continue
                rows.append((st.st_mtime, p, st.st_size))
    rows.sort(reverse=True)
    return rows


def cmd_pull(ep_dir, min_ratio=0.5, max_ratio=2.0, yes=False):
    audio = Path(ep_dir) / 'audio'
    stem, narration = find_episode(audio)
    text = clean_narration(narration)
    nchars = len(re.findall(r'[\u4e00-\u9fff]', text))
    est = nchars / WPM * 60

    ff = ffmpeg_bin()
    now = time.time()
    print(f'抓取候选(时长窗 {est*min_ratio:.0f}~{est*max_ratio:.0f}s,文案估算 {est:.0f}s)…')
    picked = None
    for mtime, p, size in collect_candidates()[:80]:
        if now - mtime > 86400:          # 只看 24h 内
            continue
        dur = probe_duration(ff, p)
        if est * min_ratio <= dur <= est * max_ratio:
            picked = (mtime, p, dur)
            break
    if not picked:
        print('✗ 没找到时长匹配的朗读音频。确认:①在剪映点的是「开始朗读」不是试听 ②朗读已完成')
        return 1
    mtime, src, dur = picked
    print(f'✓ 候选: {src}  {dur:.1f}s  ({time.strftime("%m-%d %H:%M", time.localtime(mtime))})')

    out_mp3 = audio / f'{stem}.jianying.mp3'
    shutil.copy2(src, out_mp3)

    # ---- 转录(本机 VoiceStudio faster-whisper) ----
    print('转录对齐中(faster-whisper large-v3)…')
    boundary = time.time() + 570
    cmd = ['curl', '-s', '--max-time', '560', '-X', 'POST', f'{VS_API}/v1/audio/transcriptions',
           '-F', f'file=@{out_mp3}', '-F', 'model=whisper-1',
           '-F', 'response_format=verbose_json', '-F', 'language=zh']
    r = subprocess.run(cmd, capture_output=True)
    if time.time() > boundary or r.returncode != 0:
        print('✗ 转录失败/超时:', r.stderr[-200:] if r.stderr else '(空响应)')
        return 1
    try:
        segs = json.loads(r.stdout.decode('utf-8')).get('segments', [])
    except Exception as e:
        print('✗ 转录响应解析失败:', e)
        return 1
    if not segs:
        print('✗ 转录没有分段时间戳')
        return 1

    cues = align(text, segs)
    out_timing = audio / f'{stem}.jianying.timing.json'
    out_srt = audio / f'{stem}.jianying.srt'
    json.dump(cues, open(out_timing, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    with open(out_srt, 'w', encoding='utf-8') as f:
        for i, c in enumerate(cues, 1):
            f.write(f"{i}\n{hms(c['start'])} --> {hms(c['end'])}\n{c['text']}\n\n")

    print(f'✓ 产出({len(cues)} 句 / {dur:.1f}s / {nchars} 字):')
    print(f'  {out_mp3}\n  {out_timing}\n  {out_srt}')
    print('⚠️ 皆为 .jianying. 后缀,不覆盖 VoiceStudio 正主;A/B 听完再定。')
    return 0


def hms(sec):
    h, m, s = int(sec // 3600), int(sec % 3600 // 60), sec % 60
    return f'{h:02d}:{m:02d}:{s:06.3f}'.replace('.', ',')


# ---------------------------------------------------------------- 对齐

def align(script_text, segs):
    """文稿句 ↔ ASR 字符流字符级对齐。

    把 ASR segments 摊成带时间的字符流,与清洗后的文稿做 SequenceMatcher 匹配,
    文稿句边界映射回 ASR 时间。文稿文本保留原文(含标点)进字幕。
    """
    # ASR 字符流:只留中英文数字,记录每个字符的时间
    keep = re.compile(r'[\u4e00-\u9fffA-Za-z0-9]')
    asr_chars, asr_times = [], []
    for seg in segs:
        t0, t1 = float(seg['start']), float(seg['end'])
        seg_chars = [c for c in seg.get('text', '') if keep.match(c)]
        if not seg_chars:
            continue
        n = len(seg_chars)
        for i, c in enumerate(seg_chars):
            asr_chars.append(c)
            asr_times.append(t0 + (t1 - t0) * (i / n))

    # 文稿句(同样只留实义字符用于匹配)
    sentences = [s for s in split_sentences(script_text) if s.strip()]
    script_stream = ''.join(c for c in script_text if keep.match(c))

    # 字符级匹配块: asr_stream vs script_stream
    sm = difflib.SequenceMatcher(None, ''.join(asr_chars), script_stream, autojunk=False)
    blocks = [b for b in sm.get_matching_blocks() if b.size > 0]

    # script 位置 → asr 位置 的映射表
    def script_pos_to_time(pos):
        """二分匹配块找 script pos 的映射;找不到就取最近前块末尾时间"""
        lo, hi = 0, len(blocks) - 1
        best = None
        for b in blocks:
            if b.b <= pos < b.b + b.size:
                return asr_times[b.a + (pos - b.b)]
            if b.b <= pos:
                best = b
        if best is not None:
            return asr_times[min(best.a + best.size - 1, len(asr_times) - 1)]
        return 0.0

    cues = []
    pos = 0
    for i, sent in enumerate(sentences):
        slen = len(''.join(c for c in sent if keep.match(c)))
        start_t = script_pos_to_time(pos)
        end_t = script_pos_to_time(min(pos + slen - 1, len(script_stream) - 1))
        # 句末时间:向后扫到下一句起点或 ASR 流尾,取 max(end, 下一句 start - gap)
        nxt = script_pos_to_time(pos + slen) if i + 1 < len(sentences) else None
        if nxt is not None and nxt > start_t:
            end_t = max(end_t, min(nxt - 0.05, end_t + 3.0))
        if end_t <= start_t:
            end_t = start_t + 0.5
        cues.append({'start': round(max(0.0, start_t), 3),
                     'end': round(end_t, 3), 'text': sent.strip()})
        pos += slen
    return cues


def main():
    ap = argparse.ArgumentParser(description='剪映配音工位(prep 备稿 / pull 收音)')
    ap.add_argument('cmd', choices=['prep', 'pull'])
    ap.add_argument('--ep', required=True, help='episode 目录,如 episodes/ep011')
    a = ap.parse_args()
    ep = Path(a.ep).expanduser().resolve()
    if not ep.is_dir():
        raise SystemExit(f'目录不存在: {ep}')
    (cmd_prep if a.cmd == 'prep' else cmd_pull)(ep)


if __name__ == '__main__':
    sys.exit(main())
