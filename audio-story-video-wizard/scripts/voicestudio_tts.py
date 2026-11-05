#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VoiceStudio 本地克隆配音工位。

生产由 glm voice 生成统一的 speech-plan，并通过 --speech-plan 传入：
语义单元独立合成、按单元缓存，先变速再做句内规整（阈值以成片可听秒为准），再插入计划间隔；
SRT 与 timing 从同一份实际 PCM 样本数生成。

本机服务地址由 --api 指定，音色使用 --profile-id。
group、sentence、whole 保留为原始音频诊断模式；生产流程不反推组内句界。
"""
import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import wave

from voice_content import ContentChecker, file_hash, pronunciation_syllables
from voice_identity import generation_context, context_hash

API = 'http://127.0.0.1:3900'

# ---- 执行预算(2026-10-09 定案,依据见 runbook §3)--------------------------------
# 配音"卡住 / 极慢"的真卡点是**单次任务的墙钟执行预算**(后端 `GPU_JOB_TIMEOUT_S`,
# 由 env `OMNIVOICE_GENERATE_TIMEOUT_S` 决定),**不是内存门槛** —— 旧版判据
# ("ram_available < 6.0G 就装不进模型")已查实为误诊:那个 6.0G 只对独显 VRAM 生效,
# 本机 mps(统一内存)上永不触发。
# 后端默认 300s;内存紧张时模型加载被 swap 拖慢 → 单次合成超预算 → 503
# "too heavy for the available compute",且**被放弃的 job 杀不掉**、会继续占设备。
# 这个值可以持久化在 prefs.json 的 `env.*` 键里,重启后端自动恢复(不必每次带 --env)。
RECOMMENDED_BUDGET_S = 1800.0   # 保险余量(实测单请求 ≈190s;300s 够用但无余量)
WARN_BELOW_BUDGET_S = 600.0     # 低于此值提醒 —— 后端默认 300s 会触发

# ep006 A/B 定案基线(2026-10-07):鸡汤女2.0 克隆 · 及格线参数
DEFAULTS = dict(profile_id='a7d55d25', speed=0.9, guidance=2.0, seed=3, num_step=32)

# 句级缓存默认落点(跨集共享):改一句只重跑一句,不是整集重跑。
DEFAULT_CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'voice-cache')

# ---- 组间接缝的呼吸补量(2026-10-10 立)------------------------------------------
# 症状:group 模式下**组与组的接缝**听起来比组内句间"赶" —— 用户反馈
#      「这分组配音会影响到语气吗,我有时候感觉配音在停顿上听起来不舒服」。
# 实测(ep014 成片,`silencedetect -38dB d=0.12`,取跨 cue 边界的**静音段全长**):
#      | 边界类型     | 处数 | 均值    | 范围           |
#      | 组内句间     | 13   | 0.612s  | 0.365~0.792    |
#      | **裸组接缝** | 6    | 0.239s  | **0.230~0.243**| ← 只有组内的 39%
#      | 节拍末 [+0.5]| 5    | 0.620s  | 0.612~0.628    |
#   6 处接缝极差仅 **0.013s** ⇒ 结构性产物,不是模型的选择。
# 机理:`split_whole` 把每处静音的**中点**当句边界 ⇒ 组内相邻两句各留一半模型自然呼吸,
#   实测 = 呼吸 + gap;而组音频的首尾呼吸被 `trim_edges` 裁平 ⇒ 组间接缝只剩 gap。
#   **不是 group 模式的错,是 group × trim_edges 的交互**。trim_edges 不能删
#   (不裁 → 字幕比人声早到 0.814s,见 ep010 实测)。
# 修法:组间在没有显式 `[+X]` 时,补回这段被裁掉的呼吸 = 模型的平均句间呼吸长度。
#   推导:组内可听 0.611s − gap 0.212s(含 pace) = 0.399s(atempo 后)→ ÷1.176 = **0.34s**(合成层)。
#   ⚠️ 这是**模型属性**,不是常数 —— 换音色/换 profile 后要重量(量法见 runbook §3)。
#   ⚠️ 与 `gap` **相加**而非覆盖:这样 pace 变化时两者同比例缩放,组间恒等于组内。
#   ⚠️ 显式 `[+X]` 仍然是**覆盖**语义(不是叠加),与 volc_tts 一致。
GROUP_GAP_PAD_S = 0.34

# ---- 组内句边界的**最小可听停顿**(2026-10-11 立,用户听感「偶尔说话被连读」)----------
# 症状:装配在组内句边界处「切在静音中点 + 固定插 gap(0.18s)」⇒ 可听停顿 = **模型自己的
#   呼吸 + gap**。模型**大多数时候**会在句末换气(实测 14~19 共 81 个组内句边界:中位 0.519s,
#   对比同组内句内/标点停顿中位 0.317s ⇒ 句边界确实被标出来了),但**偶尔不换气** —— 那一刀的
#   可听停顿就只剩 gap 本身。实测坐实:ep019 83.3s「是被人看见。→你呢?」只剩 **0.195s**
#   (`glm check` 的「组接缝塌陷」条报出;约 70 个边界里 1 处 ⇒ 正对用户说的"偶尔")。
# 修法:`split_whole` 把每刀**实际吸到的那段静音时长**带出来,装配时插
#   `max(gap, 本值 − 实际静音)`,给组内每个句边界保一个最小可听停顿。
#   ⚠️ **每个组内句边界都保**(不看有没有吸到静音):要救的恰恰是"模型压根没换气"那种
#      —— ep019 83.3s 那处的静音只有 ~0.015s(低于探测门限),成片只剩 gap 的 0.195s。
#      对一个"切在字中间"的坏边界,补静音只是把已有的洞(原来的 gap 0.18s)放大;
#      那种错该由切句本身去修,不归这条管,所以这条不需要为它再设门槛。
#   ⚠️ 它是**下限**不是目标:自然呼吸 ≥ 本值的地方一个数都不动(保留模型的自然起伏),
#      所以不会把全片停顿拉成一条直线。低于下限的**才**被顶上来。
#   ⚠️ 与 `gap` / `group_gap_pad` 的关系:三者都作用在"装配层插多少静音",
#      本值管**组内句边界的下限**,`group_gap_pad` 管**组间接缝与组内齐平**。
MIN_SENTENCE_GAP_S = 0.45


def http_json(path, payload=None, timeout=570):
    url = API + path
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method='POST' if payload is not None else 'GET')
    if data:
        req.add_header('Content-Type', 'application/json')
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def health():
    return http_json('/health')


def check_budget():
    """起跑前读后端的「单次任务执行预算」。

    后端把它暴露在 ``GET /system/info`` 的 ``generate_timeout_s``。它是**模块级常量**
    (import 时捕获),所以改完必须**重启后端**才生效 —— 这也是为什么这里只报不阻塞。

    低于 :data:`WARN_BELOW_BUDGET_S` 时提示修法:先跑一次就知道,不用等 7 分半撞 503。
    """
    try:
        info = http_json('/system/info', timeout=15)
    except Exception:
        return None
    budget = info.get('generate_timeout_s')
    if budget is None:
        return None
    budget = float(budget)
    shadowed = bool(info.get('generate_timeout_shadowed'))
    if budget < WARN_BELOW_BUDGET_S:
        print(f'⚠️ 后端执行预算只有 {budget:.0f}s —— 内存紧张时单次合成会撞线抛 503,', file=sys.stderr)
        print('    且被放弃的 job 杀不掉、会继续占设备(见 runbook §3)。持久化改法(重启后端后生效):', file=sys.stderr)
        print(f'      curl -s -X POST {API}/system/set-env -H "Content-Type: application/json" \\', file=sys.stderr)
        print(f'        -d \'{{"key":"OMNIVOICE_GENERATE_TIMEOUT_S","value":"{RECOMMENDED_BUDGET_S:.0f}"}}\'', file=sys.stderr)
        print('      pkill -f "VoiceStudio.app/Contents/MacOS/VoiceStudio"; open -a VoiceStudio', file=sys.stderr)
    else:
        print(f'执行预算 {budget:.0f}s' + ('(被外部环境变量遮蔽)' if shadowed else ''))
    return budget


def synth(text, profile_id, speed, guidance, seed, num_step, engine=None, duration=None):
    """/generate 是 multipart 表单端点,返回 WAV 字节。"""
    boundary = '----glmvoicestudio' + os.urandom(8).hex()
    fields = {
        'text': text, 'profile_id': profile_id, 'speed': str(speed),
        'effect_preset': 'raw', 'guidance_scale': str(guidance),
        'seed': str(seed), 'num_step': str(num_step), 'language': 'zh',
    }
    if engine:
        fields['engine'] = engine
    if duration is not None:
        fields['duration'] = str(duration)
    body = b''
    for k, v in fields.items():
        body += f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    body += f'--{boundary}--\r\n'.encode()
    req = urllib.request.Request(
        API + '/generate', data=body, method='POST',
        headers={'Content-Type': f'multipart/form-data; boundary={boundary}'})
    try:
        with urllib.request.urlopen(req, timeout=RECOMMENDED_BUDGET_S + 30) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors='replace')[:300]
        # 503 "too heavy for the available compute" = 撞单次执行预算(不是内存不够)。
        # 给可执行的修法 —— 否则只看到后端原话,不知道下一步做什么(2026-10-09 加)。
        if 'actual compute time' in detail or 'too heavy for the available compute' in detail:
            raise SystemExit(
                f'VoiceStudio /generate {e.code}:单次合成撞「执行预算」。\n'
                f'  后端原话:{detail}\n'
                f'  这不是内存不够 —— 是单次任务的墙钟预算(默认 300s,见 runbook §3)。\n'
                '  ⚠️ 被放弃的 job 杀不掉,会继续占设备 —— **别立刻重试**,先重启后端:\n'
                '     pkill -f "VoiceStudio.app/Contents/MacOS/VoiceStudio"; open -a VoiceStudio\n'
                f'  ✅ 预算若已持久化在 prefs.json,重启后自动是 {RECOMMENDED_BUDGET_S:.0f}s;没有就:\n'
                f'     curl -s -X POST {API}/system/set-env -H "Content-Type: application/json" \\\n'
                f'       -d \'{{"key":"OMNIVOICE_GENERATE_TIMEOUT_S","value":"{RECOMMENDED_BUDGET_S:.0f}"}}\''
            )
        raise SystemExit(f'VoiceStudio /generate {e.code}: {detail}')


def ffmpeg_bin():
    p = subprocess.run(['which', 'ffmpeg'], capture_output=True, text=True).stdout.strip()
    return p or 'ffmpeg'


def wav_duration(path):
    """WAV = PCM,直接读 header 算时长 —— 零子进程。

    旧写法为拿时长给每句跑一遍 `loudnorm`(全片两遍扫描),纯浪费:
    一集 16 句 = 16 次额外 ffmpeg + 16 次响度分析。
    """
    with wave.open(path) as w:
        return w.getnframes() / float(w.getframerate())


def probe_duration(ff, path):
    if path.lower().endswith('.wav'):
        try:
            return wav_duration(path)
        except Exception:
            pass
    r = subprocess.run([ff, '-i', path], capture_output=True, text=True)
    dur = re.search(r'Duration: (\d+):(\d+):([\d.]+)', r.stderr)
    if dur:
        return int(dur.group(1)) * 3600 + int(dur.group(2)) * 60 + float(dur.group(3))
    raise SystemExit('探测时长失败:' + r.stderr[-300:])


def validate_onset(ff, path):
    """拦住孤立前导短声供听审，不自动删除可能属于首字的声音。"""
    silences = detect_silences(ff, path, noise=-38, min_d=0.03)
    voice_start = 0.0
    if silences and silences[0][0] <= 0.03:
        voice_start = silences[0][1]
        silences = silences[1:]
    if not silences:
        return
    start, end = silences[0]
    following_end = silences[1][0] if len(silences) > 1 else wav_duration(path)
    # 短声后紧接主语音时可能是弱起音素；只拦住与主语音有明显间隔的形态。
    if (0.02 <= start - voice_start <= 0.15 and end - start >= 0.20
            and end <= 1.5 and following_end - end >= 0.20):
        raise RuntimeError(
            f'疑似前导短声: {voice_start:.3f}~{start:.3f}s，'
            f'随后静音 {end - start:.3f}s。原声保留在 {path}；'
            '请听审并换 seed 重配，仅清缓存不能保证消除异常。'
        )


def trim_edges(ff, src, dst):
    """检查原声后裁首尾静音，并保留 20ms 余量保护弱起音素。"""
    validate_onset(ff, src)
    edge = ('silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02')
    subprocess.run([ff, '-y', '-i', src, '-af',
                    f'{edge},areverse,{edge},areverse',
                    '-ar', '24000', '-ac', '1', dst], capture_output=True)


def regulate_wav_file(path, threshold_s, target_s, protected_ranges=()):
    """就地规整一个 wav 的句内静音(压短超长停顿);返回压掉的处数。

    🔴 **必须在 `split_whole` 之前调用**(作用于整组音频)。
    `split_whole` 把组内每处静音的**中点**当作句边界 —— 静音被一分为二,
    在句片段里量到的只有半段(0.86s 的停顿只剩 0.43s),阈值判定就废了。

    就地覆盖安全的理由:`cache_put` 在调用点**之前**已把未规整的原声写进跨集缓存,
    所以这里改的只是本次的 tmp 产物,不会污染缓存。
    规整参数**不进 `cache_key`** —— 进了会让全部已缓存的原声作废(每集要重合成 ≈27 分钟),
    而规整本身是 numpy 毫秒级,重跑一遍不心疼。
    """
    try:
        from regulate_pauses import regulate_pcm_bytes
    except ImportError:
        print('   ⚠️ 找不到 regulate_pauses.py —— 跳过句内静音规整', file=sys.stderr)
        return 0
    with wave.open(path) as w:
        sr, n = w.getframerate(), w.getnframes()
        data = w.readframes(n)
    fixed, changes = regulate_pcm_bytes(data, sr, threshold_s, target_s,
                                       protected_ranges=protected_ranges)
    if not changes:
        return 0
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(fixed)
    return len(changes)


def split_sentences(text):
    """与 volc_tts.split_sentences 同规则:句末标点切句 + 留白哨兵 `\x01<i>\\x02` 也是切点。

    🔴 2026-10-12 补:**破折号也算句末**(`—`/`–`/`―`)。
    症状(用户实听):「而我的周末,**一个都没有**——闹钟关了,七点半还是醒了;」被**一口气读完**,
    「一个都没有」和后面那半句之间没有任何停顿。根因 = 切句集 `[。！？!?…；;]` 里**没有破折号**
    ⇒ 整句只切出一个单位 ⇒ 模型只能连着念。
    ⚠️ 而**字幕侧早就是按破折号断的**(`commands.mjs::splitChineseCue` 把破折号归一成「，」+
    `stripCuePunct` 剥掉)⇒ 两边口径不一致:字幕在破折号处换了行,配音却没停。
    破折号在稿子里就是"话锋一转/同位补充"的标记,作者写它就是要一个顿 —— 现在给上。

    🔴 2026-10-08 补:**丢弃没有可发音内容的片段**(纯引号/标点)。
    摘抄的写法「……。」会让 `」` 被切成独立一句 —— 它不发音,却在时间轴上白占
    一个 gap + 一段时长。ep009 实测:空句占掉 0.73s,紧跟的「三秒钟」那句
    **人声比字幕晚到 0.77s**,听感就是"发飘/抖"。引号 TTS 本来也不读,丢掉无损。
    若被丢的片段带着 `[+X]` 留白哨兵,哨兵必须转给下一句 —— 不能把留白一起吃掉。
    """
    parts = re.split(r'(?<=[。！？!?…；;—–―])|(?=\x01)', text.replace('\n', ''))
    out, pending = [], ''
    for p in parts:
        s = (pending + p).strip()
        if not s:
            continue
        m = re.match(r'^\x01(\d+)\x02', s)
        mark = m.group(0) if m else ''
        body = s[m.end():] if m else s
        if not re.search(r'[\u4e00-\u9fffA-Za-z0-9]', body):
            pending = mark
            continue
        pending = ''
        out.append(mark + body)
    return out or [text.strip()]


def hms(sec):
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = sec % 60
    return f'{h:02d}:{m:02d}:{s:06.3f}'.replace('.', ',')


def list_profiles():
    d = http_json('/profiles')
    for p in d:
        print(f"{p['id']}  {p.get('name','')!s:24.24}  {(p.get('ref_text') or '')[:40]}")


# ---------------------------------------------------------------- 句级缓存

def cache_key(text, a, namespace='trim2'):
    # 🔴 `trim2` 是**缓存代际**,不是可变参数 —— 改了声学后处理(裁首尾静音)必须 bump,
    #    否则旧缓存(只裁过尾的 wav)会被命中,修法等于没上。同 `segKey` bump 的道理。
    #    raw → trim2(2026-10-09:trim_tail 扩成 trim_edges,首尾都裁)。
    raw = f'{a.profile_id}|{a.speed}|{a.guidance}|{a.seed}|{a.num_step}|{namespace}|{text}'
    if getattr(a, 'generation_context', None):
        raw += '|' + context_hash(a.generation_context)
    if getattr(a, 'synth_duration_s', None) is not None:
        raw += '|duration=' + str(a.synth_duration_s)
    return hashlib.sha1(raw.encode('utf-8')).hexdigest()[:20]


def spoken_text(text):
    """合成读音。字幕继续用原稿。

    〇（U+3007）会把年份读成别的字；换成零后，同参数下 2004/2008 恢复。
    """
    return text.replace('\u3007', '零')


def rejected_take_keys(cache_dir):
    """显式拒收的原声。只清成品或普通重跑仍会命中这些 key，必须跳过。"""
    if not cache_dir:
        return set()
    path = os.path.join(cache_dir, 'rejected-takes.json')
    if not os.path.exists(path):
        return set()
    with open(path, encoding='utf-8') as source:
        data = json.load(source)
    takes = data.get('takes') if isinstance(data, dict) else data
    if not isinstance(takes, list):
        raise ValueError('rejected-takes.json 的 takes 必须是列表')
    keys = set()
    for item in takes:
        if not isinstance(item, dict) or not isinstance(item.get('key'), str) or not item['key']:
            raise ValueError('rejected-takes.json 每一项都要有 key')
        keys.add(item['key'])
    return keys


def load_acceptances(path):
    """人工确认放行的候选:绑定单元、音频指纹与理由。

    识别器词表外的音节(如 póu)无法用音节比对判定;机器判不了时,由人听审后
    把「具体这一条原声」登记下来。登记绑定 wav SHA256,重跑时同一候选可复现才放行,
    换了音频就自动失效,不能当免验收标记。
    """
    if not path or not os.path.exists(path):
        return []
    with open(path, encoding='utf-8') as source:
        data = json.load(source)
    items = data.get('items') if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise ValueError('voice-accept.json 的 items 必须是列表')
    for item in items:
        if (not isinstance(item, dict) or not isinstance(item.get('unit_id'), str)
                or not item['unit_id'] or not isinstance(item.get('wav_sha256'), str)
                or not item['wav_sha256'] or not isinstance(item.get('reason'), str)
                or not item['reason'].strip()):
            raise ValueError('voice-accept.json 每一项都要有 unit_id、wav_sha256、reason')
    return items


def cache_get(dir_, key, dst):
    """命中返回该句时长(秒)并把 wav 放到 dst;未命中返回 None。"""
    if not dir_:
        return None
    w, j = os.path.join(dir_, key + '.wav'), os.path.join(dir_, key + '.json')
    if os.path.exists(w) and os.path.exists(j):
        try:
            with open(j, encoding='utf-8') as meta:
                metadata = json.load(meta)
                dur = metadata['dur']
            if metadata.get('wav_sha256') and file_hash(w) != metadata['wav_sha256']:
                return None
        except Exception:
            return None
        validate_onset(ffmpeg_bin(), w)
        shutil.copyfile(w, dst)
        return float(dur)
    return None


# ------------------------------------------------- whole 模式(整段一次合成)

def detect_silences(ff, wav_path, noise=-38, min_d=0.12):
    """返回整段音频里所有静音段 `[(start, end), …]`(秒)。

    2026-10-11 由"只返回中点"改成"返回整段区间":句边界要落在中点,而**装配补量**要用
    整段时长(可听停顿 = 该段全长 + 插入的 gap)。两处共用这一份,免得各扫一遍 ffmpeg。
    """
    r = subprocess.run([ff, '-i', wav_path, '-af',
                        f'silencedetect=noise={noise}dB:d={min_d}', '-f', 'null', '-'],
                       capture_output=True, text=True)
    starts = [float(x) for x in re.findall(r'silence_start: ([\d.]+)', r.stderr)]
    ends = [float(x) for x in re.findall(r'silence_end: ([\d.]+)', r.stderr)]
    return [(s, e) for s, e in zip(starts, ends) if e > s]


def plan_groups(sents, gaps, max_per_group=3, isolate_quotes=True):
    """分组:`[+X]` 留白是硬切点(短句/书名必须单独成组,否则被连读吞),组内再按上限切。

    返回句索引的分组列表。gaps[i] 非 None = 第 i 句之前有显式留白。

    🔴 2026-10-11 新增 `isolate_quotes`:**含摘抄(「…」)的句子单独成组**。
    实证(ep019):同一句「馍分三等:「白、黄、黑,颜色就表明了一种差别」。」——
      塞在 3 句一组里合成 → ASR 听成「白**黑**黄黑」(多一个音节,用户听感"不流畅");
      单独成组合成 → 正确读出「白黄黑」。**同一参数、同一模型,只差在"组里/单独"。**
    机理:一次请求里塞 3 句,模型把注意力摊薄 ⇒ 长句/带引号列举的句子容易被串读或读错。
    摘抄句本来就是全片最重的那几句,让它独占一次请求 ⇒ 既防串读、质量也更好;
    实测代价很小(短句独占请求 ≈50s,远低于长组的 ~175s),所以默认开启。
    `False` = 退回旧行为(只按上限切)。
    """
    groups, cur = [], []
    for i in range(len(sents)):
        if cur and gaps[i] is not None:          # 硬切点:留白前收口
            groups.append(cur)
            cur = []
        if isolate_quotes and ('「' in sents[i] or '」' in sents[i]):
            if cur:                              # 摘抄句独占一组:前后各收口
                groups.append(cur)
                cur = []
            groups.append([i])
            continue
        if cur and len(cur) >= max_per_group:    # 组内上限,防偏差累积
            groups.append(cur)
            cur = []
        cur.append(i)
    if cur:
        groups.append(cur)
    return groups


def split_whole(ff, wav_path, sents, total_dur, win=0.85, min_gap=0.2, report=None):
    """把整段音频切回句级边界:**全局最优单调分配**。

    返回 len(sents)+1 个边界(含 0 与 total_dur),单调递增。
    `report` = 可选的 list;给了就按边界顺序 append「这一刀**实际吸到的那段静音时长**」
    (没吸到静音 = 0.0)—— 装配层用它算组内句边界的最小停顿补量(见 MIN_SENTENCE_GAP_S)。

    🔴 2026-10-11 重写(旧版是"逐边界就近吸静音")。旧写法的两个病,ep019 实测:
      · **相邻边界各自内缩** —— 估 2.73s 吸到 3.17s(晚 0.44s)、估 6.03s 吸到 5.77s(早 0.26s),
        把中间那句的时间窗从 3.31s 压到 2.60s(**-21%**)⇒ 字幕与声音错位、听感"赶/不通顺";
      · 估算点与两个候选静音几乎等距时(差 0.07s)= **掷硬币**,选哪个人为。
    新写法:候选池 = 「离任一估算点 ≤ `win` 的静音中点」∪「估算点本身」,用 DP 选 n-1 个
    **单调递增**的点使 Σ|选中 − 估算| 最小。估算点永远是候选 ⇒ 必然有解;
    单调性由 DP 保证 ⇒ 不会再出现"前一刀吸晚、后一刀吸早"的双向内缩。

    ⚠️ 这仍是**估算**不是测量:模型语速不均匀时(引号/冒号/列举/破折号都会打断均匀性)
    偏差消不掉,量级 0.2~0.6s。**真解是词级强制对齐** —— 当前后端 `/transcribe` 不返回词级
    时间戳(verbose_json 的 tokens 为空,实测),所以先做到"把偏差压到全局最小 + 报出来",
    由 `glm check` 的「切句边界误差」条盯住离群值。
    ⚠️ `win` 语义不变(仍是"多远算同一个静音"),别更宽:超过半句长会够到上一句的句间静音。
    """
    mids = detect_silences(ff, wav_path)
    mid_of = {round((a + b) / 2, 3): (b - a) for a, b in mids}   # 中点 → 该静音段全长
    mids = sorted(mid_of)
    weights = [max(1, len(re.findall(r'[\u4e00-\u9fff]', s))) for s in sents]
    tot = sum(weights)
    acc, est = 0, []
    for w in weights[:-1]:
        acc += w
        est.append(acc / tot * total_dur)
    n = len(est)
    if n == 0:
        return [0.0, total_dur]
    lo, hi = min_gap, max(min_gap, total_dur - min_gap)
    # 候选 = 真实静音中点(离某个估算点 ≤ win 的),**不含估算点本身** —— 估算点是没得选时的
    # 退路,不是首选:边界落在真实有声停顿上才是"有依据"的。
    cand = sorted({round(m, 3) for m in mids
                   if lo <= m <= hi and any(abs(m - e) <= win for e in est)})
    # ⚠️ 每个边界**只能**用它自己 ±win 之内的候选(allowed[k])—— 少了这条约束,候选少的时候
    #    DP 会把"离上一条近、离本条很远"的静音硬塞给本条(实测 ep019 G11:边界 2 从 2.49 被
    #    塞成 1.32,比旧贪心还差)。
    allowed = [[j for j, c in enumerate(cand) if abs(c - est[k]) <= win] for k in range(n)]
    chosen = _dp_bounds(cand, est, min_gap, allowed) if len(cand) >= n else None
    if chosen is None:
        chosen = _greedy_bounds(est, mids, total_dur, win, n)   # 兜底:退回逐边界就近吸
    bounds = [0.0] + [round(b, 3) for b in chosen] + [round(total_dur, 3)]
    # 每刀吸到的静音全长(≤0.02s 视为没吸到 = 该刀是纯字数估算)
    sil = [round(mid_of.get(round(b, 3), 0.0), 3) for b in chosen]
    if report is not None:
        report.extend(sil)
    hit = sum(1 for s in sil if s > 0.02)
    dev = [round(abs(chosen[k] - est[k]), 2) for k in range(n)]
    print(f'     切句锚点:静音吸附 {hit}/{n}'
          f'{"(全部命中真实静音)" if hit == n else " —— 未命中处按字数估算"}'
          f' · 分配误差 {" ".join(f"{d:.2f}" for d in dev)} · 最大 {max(dev):.2f}s'
          f' · 边界静音 {" ".join(f"{s:.2f}" for s in sil)}')
    return bounds


def _dp_bounds(cand, est, min_gap, allowed):
    """在候选里选 len(est) 个**单调递增**(相邻 ≥ `min_gap`)的点,使 Σ|选中 − 估算| 最小。

    `allowed[k]` = 第 k 个边界允许用的候选下标(自己 ±win 之内)—— 硬约束,防止候选少时
    把远在天边的静音塞过来。无可行解返回 None(交给 `_greedy_bounds` 兜底)。
    """
    n = len(est)
    if len(cand) < n:
        return None
    prev = [abs(cand[j] - est[0]) if j in allowed[0] else float('inf')
            for j in range(len(cand))]
    back = [[-1] * len(cand) for _ in range(n)]
    for k in range(1, n):
        cur = [float('inf')] * len(cand)
        for j in allowed[k]:
            for p in range(j):
                if cand[j] - cand[p] < min_gap:
                    continue
                c = prev[p] + abs(cand[j] - est[k])
                if c < cur[j]:
                    cur[j], back[k][j] = c, p
        prev = cur
    if not prev or min(prev) == float('inf'):
        return None
    j = min(range(len(cand)), key=lambda x: prev[x])
    out = [0.0] * n
    for k in range(n - 1, -1, -1):
        out[k] = cand[j]
        j = back[k][j]
    return out


def _greedy_bounds(est, mids, total_dur, win, n):
    """旧行为(逐边界就近吸静音)—— 只作 `_dp_bounds` 无解时的兜底。"""
    bounds = []
    for e in est:
        cand = [m for m in mids if abs(m - e) <= win]
        b = min(cand, key=lambda m: abs(m - e)) if cand else e
        b = max(b, (bounds[-1] if bounds else 0.0) + 0.2)
        bounds.append(min(b, total_dur - 0.2 * (n - len(bounds))))
    return bounds


def assemble_whole(ff, wav_path, sents, gaps, gap_default, out_wav):
    """按边界切 PCM 并插入句间静音,零 ffmpeg 子进程。"""
    with wave.open(wav_path) as w:
        sr, n = w.getframerate(), w.getnframes()
        data = w.readframes(n)
    total = n / float(sr)
    bounds = split_whole(ff, wav_path, sents, total)
    out, cursor = bytearray(), 0.0
    cues = []
    for i, s in enumerate(sents):
        a, b = int(bounds[i] * sr), int(bounds[i + 1] * sr)
        out += data[a * 2:b * 2]
        dur = (b - a) / float(sr)
        cues.append({'start': round(cursor, 3), 'end': round(cursor + dur, 3), 'text': s})
        cursor += dur
        if i + 1 < len(sents):
            g = gap_default if gaps[i + 1] is None else gaps[i + 1]
            if g > 0:
                out += bytes(int(g * sr) * 2)          # s16 静音 = 0
                cursor += g
    with wave.open(out_wav, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes(bytes(out))
    return cues, out_wav


def cache_put(dir_, key, src, dur, text, a):
    if not dir_:
        return
    os.makedirs(dir_, exist_ok=True)
    shutil.copyfile(src, os.path.join(dir_, key + '.wav'))
    with open(os.path.join(dir_, key + '.json'), 'w', encoding='utf-8') as meta:
        json.dump({'dur': round(dur, 3), 'text': text,
                   'wav_sha256': file_hash(src),
                   'params': dict(profile_id=a.profile_id, speed=a.speed, guidance=a.guidance,
                                  seed=a.seed, num_step=a.num_step),
                   'generation_context': getattr(a, 'generation_context', None),
                   'synth_duration_s': getattr(a, 'synth_duration_s', None)}, meta, ensure_ascii=False)


def resolve_sentence_overrides(sents, overrides):
    """按完整句子唯一匹配局部节奏配置，先验证再进入音频处理。"""
    if not isinstance(overrides, list):
        raise ValueError('sentence_overrides 必须是对象列表')
    resolved = {}
    normalized = [re.sub(r'\s+', '', s) for s in sents]
    for rule in overrides:
        if not isinstance(rule, dict) or set(rule) - {'text', 'preserve_pauses', 'pace'}:
            raise ValueError('sentence_overrides 只支持 text、preserve_pauses、pace')
        text = rule.get('text')
        if not isinstance(text, str) or not text.strip():
            raise ValueError('sentence_overrides.text 必须是非空字符串')
        hits = [i for i, s in enumerate(normalized) if s == re.sub(r'\s+', '', text)]
        if len(hits) != 1:
            raise ValueError(f'局部节奏句子必须唯一匹配，实际匹配 {len(hits)} 处: {text}')
        i = hits[0]
        if i in resolved:
            raise ValueError(f'局部节奏重复配置同一句: {text}')
        preserve = rule.get('preserve_pauses', False)
        pace = rule.get('pace', 1.0)
        if not isinstance(preserve, bool):
            raise ValueError('preserve_pauses 必须是布尔值')
        if isinstance(pace, bool) or not isinstance(pace, (int, float)) or not math.isfinite(pace) or not 0.5 <= pace <= 2:
            raise ValueError('局部 pace 必须是 0.5~2 之间的有限数字')
        resolved[i] = {'preserve_pauses': preserve, 'pace': float(pace)}
    return resolved


def pace_pcm(ff, data, sr, pace):
    """对单句 PCM 变速不变调，返回实际输出以便按样本数更新时间轴。"""
    if not math.isfinite(pace) or pace <= 0:
        raise ValueError('PCM pace 必须为正有限数字')
    if pace == 1:
        return data
    factors = []
    while pace < 0.5:
        factors.append(0.5)
        pace /= 0.5
    while pace > 2:
        factors.append(2)
        pace /= 2
    factors.append(pace)
    result = subprocess.run([ff, '-hide_banner', '-loglevel', 'error',
                             '-f', 's16le', '-ar', str(sr), '-ac', '1', '-i', 'pipe:0',
                             '-af', ','.join(f'atempo={factor}' for factor in factors),
                             '-f', 's16le', 'pipe:1'],
                            input=data, capture_output=True)
    if result.returncode or not result.stdout or len(result.stdout) % 2:
        raise RuntimeError('局部变速失败: ' + result.stderr.decode('utf-8', 'replace')[-400:])
    return result.stdout


def load_speech_plan(path, text):
    """校验计划与文稿一致，禁止缺字、重复单元或无效节奏进入合成。"""
    with open(path, encoding='utf-8') as source:
        plan = json.load(source)
    normalized = re.sub(r'\s+', '', text)
    if plan.get('version') != 1 or plan.get('strategy') != 'semantic-units' \
            or plan.get('source_text') != normalized or not plan.get('hash'):
        raise ValueError('朗读计划版本或来源文稿不匹配')
    units = plan.get('units')
    if not isinstance(units, list) or not units:
        raise ValueError('朗读计划没有单元')
    seen = set()
    for unit in units:
        if not isinstance(unit, dict) or not isinstance(unit.get('id'), str) \
                or unit['id'] in seen or not isinstance(unit.get('text'), str) \
                or not re.search(r'[\u4e00-\u9fffA-Za-z0-9]', unit['text']):
            raise ValueError('朗读单元缺少内容或 id 重复')
        seen.add(unit['id'])
        duration = unit.get('synth_duration_s')
        if duration is not None and (isinstance(duration, bool) or not isinstance(duration, (int, float))
                or not math.isfinite(duration) or not 0.2 <= duration <= 30):
            raise ValueError('单元生成时长必须在 0.2~30 秒之间')
        for field, lower, upper in [('synth_guidance', 0, 10), ('synth_num_step', 8, 128),
                                    ('synth_seed', 0, 2147483647)]:
            value = unit.get(field)
            if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))
                    or not math.isfinite(value) or value < lower or value > upper
                    or (field == 'synth_guidance' and value == 0)
                    or (field in ('synth_num_step', 'synth_seed') and int(value) != value)):
                raise ValueError('单元生成参数无效: ' + field)
        rules = unit.get('pronunciations', [])
        if not isinstance(rules, list):
            raise ValueError('单元读音覆盖必须是列表')
        spoken = unit['text']
        for rule in rules:
            if (not isinstance(rule, dict) or set(rule) != {'from', 'to'}
                    or not all(isinstance(rule[k], str) and rule[k] for k in ('from', 'to'))
                    or spoken.count(rule['from']) != 1):
                raise ValueError('单元读音覆盖格式或匹配无效')
            original = ''.join(c for c in rule['from'].replace('〇', '零') if c.isalnum())
            replacement = ''.join(c for c in rule['to'].replace('〇', '零') if c.isalnum())
            if original != replacement:
                from pypinyin import Style, pinyin
                a_options = pinyin(list(original), style=Style.NORMAL, heteronym=True)
                b_sounds = pronunciation_syllables(rule['to'])
                if len(a_options) != len(b_sounds) or any(
                        sound not in left for left, sound in zip(a_options, b_sounds)):
                    raise ValueError('读音覆盖必须保持音节内容，不能改写原文含义')
            spoken = spoken.replace(rule['from'], rule['to'])
        if unit.get('tts_text', unit['text']) != spoken:
            raise ValueError('单元合成文本与读音覆盖不一致')
        for field, lower, upper in [('pause_before_s', 0, float('inf')), ('pace', 0.5, 2)]:
            value = unit.get(field)
            if isinstance(value, bool) or not isinstance(value, (int, float)) \
                    or not math.isfinite(value) or not lower <= value <= upper:
                raise ValueError(f'朗读单元 {field} 无效')
        if not isinstance(unit.get('preserve_pauses'), bool):
            raise ValueError('朗读单元 preserve_pauses 必须为布尔值')
    pace = plan.get('pace')
    if isinstance(pace, bool) or not isinstance(pace, (int, float)) or not math.isfinite(pace) or pace <= 0:
        raise ValueError('朗读计划 pace 必须为正有限数字')
    if ''.join(unit['text'] for unit in units) != re.sub(r'\[\+\d+(?:\.\d+)?\]', '', normalized):
        raise ValueError('朗读计划单元与文稿内容不一致')
    return plan


def unit_cache_path(text, take, cache_dir):
    """优先取当前身份缓存；仅在已核实的迁移身份下读取存量缓存。"""
    if not cache_dir:
        return None
    key = cache_key(text, take, namespace='semantic-unit-v1-trim2')
    path = os.path.join(cache_dir, key + '.wav')
    if os.path.isfile(path) and os.path.isfile(os.path.join(cache_dir, key + '.json')):
        with open(os.path.join(cache_dir, key + '.json'), encoding='utf-8') as source:
            metadata = json.load(source)
        expected = dict(profile_id=take.profile_id, speed=take.speed, guidance=take.guidance,
                        seed=take.seed, num_step=take.num_step)
        if (metadata.get('text') == text and metadata.get('params') == expected
                and metadata.get('synth_duration_s') == getattr(take, 'synth_duration_s', None)
                and metadata.get('generation_context') == getattr(take, 'generation_context', None)):
            return key, path
        return None
    identity = getattr(take, 'generation_context', None)
    if getattr(take, 'synth_duration_s', None) is not None:
        return None
    baseline = os.path.join(cache_dir, 'legacy-context.json')
    if not identity or not os.path.isfile(baseline):
        return None
    with open(baseline, encoding='utf-8') as source:
        registered = json.load(source)
    if registered.get(take.profile_id) != identity:
        return None
    legacy = argparse.Namespace(**{**vars(take), 'generation_context': None})
    old_key = cache_key(text, legacy, namespace='semantic-unit-v1-trim2')
    path = os.path.join(cache_dir, old_key + '.wav')
    metadata = os.path.join(cache_dir, old_key + '.json')
    if os.path.isfile(path) and os.path.isfile(metadata):
        with open(metadata, encoding='utf-8') as source:
            previous = json.load(source)
        expected = dict(profile_id=take.profile_id, speed=take.speed, guidance=take.guidance,
                        seed=take.seed, num_step=take.num_step)
        if previous.get('text') == text and previous.get('params') == expected:
            return old_key, path
    return None


def unit_spoken_text(text):
    """显示原文保留标点，合成单元去引号并规范化年份。

    🔴 2026-10-31(ep041 听审):书名号《》〈〉也属"文稿结构引号"——送进克隆模型会让
    模型在书名内部做硬声门断(「允许|一切」@-57dB 实测),与「」同一处理剥掉;
    字幕仍用原稿。spaced-out 破折号/省略号保留,只有成对引号类剥。
    """
    text = re.sub(r'[「」『』“”《》〈〉]', '', text).rstrip('，,：:；;—–―')
    if not text.endswith(('。', '！', '？', '!', '?', '…')):
        text += '。'
    return spoken_text(text)


def _fmt_breaks(flags):
    return '、'.join(f"{f['dur_s']}s@{f['at_s']}s({f['min_db']:.0f}dB)" for f in flags)


def obtain_unit_wav(text, unit_id, a, ff, tmp, cache_dir, pace=1.0):
    """缓存和新候选都先验收内容；三次不通过则保留试听证据并停止。

    🔴 2026-10-31(ep041)起,内容通过后还要过「词组内硬断」扫描(regulate_pauses.
    scan_hard_breaks):模型抽签会在词组中间做出深而短的停顿,听感 =「词被拦腰斩断」,
    内容校验只比字、比不出来。候选按「内容通过且无硬断」优先:无硬断立即采用;
    全部候选都有硬断时取断点最少的,断点写入质量报告 prosody_breaks 供听审与机检。
    """
    wav = os.path.join(tmp, f'{unit_id}.wav')
    rejected = rejected_take_keys(cache_dir)
    checker = getattr(a, 'content_checker', None)
    last_error = None
    scanner = None
    if getattr(a, 'pause_threshold', 0) > 0:
        try:
            from regulate_pauses import scan_hard_breaks as scanner
        except ImportError:
            print('   ⚠️ 找不到 regulate_pauses.py —— 跳过词组内硬断扫描', file=sys.stderr)

    def prosody_flags():
        """内容通过后扫词组内硬断;扫描器不可用或阈值关闭时返回 None(视为无断)。"""
        if scanner is None:
            return None
        with wave.open(wav) as w:
            data = w.readframes(w.getnframes())
        return scanner(data, w.getframerate(), text=text, pace=pace) or None

    def swap_worthy(flags):
        """只有无标点单元(书名/短句)的断才自动换 take —— 有标点单元的短深谷与自然
        爆破音闭合声学上不可分(ep041 实测 12 处疑似多为闭气),凭它换是把好 take 抽签换掉。"""
        return any(f['band'] == 'no-punct' for f in flags)

    def keep_flagged(take, was_cached, flags):
        """硬断候选不能直接返回,还要复制到独立路径 —— 所有候选共用同一个 wav 路径。"""
        keep = os.path.join(tmp, f'{unit_id}-seed{take.seed}-keep.wav')
        shutil.copyfile(wav, keep)
        return keep, was_cached, flags, dict(a.quality_reports.get(unit_id) or {})

    def accepted(take, key):
        """不确定的识别也保留证据，不把它当成内容已通过。"""
        nonlocal last_error
        if checker is None:
            return True
        report = checker.check(wav, text, key, cache_dir)
        if report['status'] == 'pass':
            a.quality_reports[unit_id] = {**report, 'unit_id': unit_id,
                                         'seed': take.seed, 'cache_key': key}
            return True
        # 识别器词表外的音节判不了 → 允许「绑定本条原声的人工确认」放行。
        digest = file_hash(wav)
        approval = next((item for item in getattr(a, 'acceptances', ())
                         if item.get('unit_id') == unit_id
                         and item.get('wav_sha256') == digest), None)
        if approval:
            report['status'] = 'accepted'
            report['accept'] = {'reason': approval['reason'],
                                'by': approval.get('by', ''), 'at': approval.get('at', '')}
            a.quality_reports[unit_id] = {**report, 'unit_id': unit_id,
                                         'seed': take.seed, 'cache_key': key}
            print(f'  {unit_id} seed {take.seed} 人工确认放行: {text}'
                  f'（机器识别 {report.get("heard")}）', flush=True)
            return True
        retained = f'{a.out}.{unit_id}.seed{take.seed}.content-review.wav'
        shutil.copyfile(wav, retained)
        with open(retained + '.json', 'w', encoding='utf-8') as target:
            json.dump(report, target, ensure_ascii=False, indent=2)
        last_error = RuntimeError(f'朗读单元 {unit_id} 内容验收未通过: {text} → {report["heard"]}；'
                                  f'试听证据 {retained}')
        print(f'  {unit_id} seed {take.seed} 内容{report["status"]}: '
              f'{text} → {report["heard"]}，尝试下一候选', flush=True)
        return False
    # 已登记的坏声不占用三次候选名额，否则连续拒收会把可用 seed 耗尽。
    candidates = []
    offset = 0
    while len(candidates) < 3 and offset < 12:
        take = argparse.Namespace(**{**vars(a), 'seed': a.seed + offset})
        offset += 1
        key = cache_key(text, take, namespace='semantic-unit-v1-trim2')
        legacy = argparse.Namespace(**{**vars(take), 'generation_context': None})
        old_key = cache_key(text, legacy, namespace='semantic-unit-v1-trim2')
        if key in rejected or old_key in rejected:
            print(f'  {unit_id} seed {take.seed} 已登记拒收，跳过缓存', flush=True)
            continue
        candidates.append(take)
    invalid = set()
    flagged = {}   # seed -> (keep_wav, was_cached, flags, quality_report 快照)
    # 先检查全部候选缓存，恢复任务时不会先重录已被拒收的原 seed。
    for take in candidates:
        key = cache_key(text, take, namespace='semantic-unit-v1-trim2')
        try:
            hit = unit_cache_path(text, take, cache_dir)
            if hit and cache_get(cache_dir, hit[0], wav) is not None:
                if accepted(take, key):
                    flags = prosody_flags()
                    if not flags or not swap_worthy(flags):
                        if hit[0] != key:
                            cache_put(cache_dir, key, wav, wav_duration(wav), text, take)
                        return wav, True, take.seed
                    keep, was_cached, flags, rep = keep_flagged(take, True, flags)
                    flagged[take.seed] = (keep, was_cached, flags, rep)
                    print(f'  {unit_id} seed {take.seed} 书名/无标点词组内有硬断 '
                          f'{_fmt_breaks(flags)}，先挂起，试下一候选', flush=True)
                else:
                    invalid.add(take.seed)
        except RuntimeError as error:
            if '疑似前导短声' not in str(error):
                raise
            invalid.add(take.seed)
    for take in candidates:
        if take.seed in invalid or take.seed in flagged:
            continue
        # 统一内存设备上识别权重与合成权重竞争内存；重录期间释放本任务的识别进程。
        if checker is not None:
            checker.close()
        raw = os.path.join(tmp, f'{unit_id}-seed{take.seed}-raw.wav')
        with open(raw, 'wb') as target:
            options = {'engine': a.generation_context['engine']} if getattr(a, 'generation_context', None) else {}
            if getattr(a, 'synth_duration_s', None) is not None:
                options['duration'] = a.synth_duration_s
            target.write(synth(text, take.profile_id, take.speed, take.guidance, take.seed, take.num_step, **options))
        try:
            trim_edges(ff, raw, wav)
        except RuntimeError as error:
            rejected_path = f'{a.out}.{unit_id}.seed{take.seed}.rejected.wav'
            shutil.copyfile(raw, rejected_path)
            shutil.copyfile(raw, f'{a.out}.{unit_id}.rejected.wav')
            detail = str(error).split('原声保留在')[0].rstrip('；。 ')
            last_error = RuntimeError(f'朗读单元 {unit_id} 检查失败: {detail}；原声保留在 {rejected_path}')
            if '疑似前导短声' not in str(error):
                raise last_error from error
            print(f'  {unit_id} seed {take.seed} 拒收，保留原声并尝试下一候选', flush=True)
            continue
        key = cache_key(text, take, namespace='semantic-unit-v1-trim2')
        # 缓存保存候选及验收状态，只有通过内容检查的候选才能返回装配。
        cache_put(cache_dir, key, wav, wav_duration(wav), text, take)
        if accepted(take, key):
            flags = prosody_flags()
            if not flags or not swap_worthy(flags):
                return wav, False, take.seed
            keep, was_cached, flags, rep = keep_flagged(take, False, flags)
            flagged[take.seed] = (keep, was_cached, flags, rep)
            print(f'  {unit_id} seed {take.seed} 书名/无标点词组内有硬断 '
                  f'{_fmt_breaks(flags)}，先挂起，试下一候选', flush=True)
    if flagged:
        seed = min(flagged, key=lambda s: (len(flagged[s][2]),
                                           max(f['dur_s'] for f in flagged[s][2])))
        keep, was_cached, flags, rep = flagged[seed]
        rep['prosody_breaks'] = flags
        a.quality_reports[unit_id] = rep
        print(f'  ⚠️ {unit_id} 的候选在书名/无标点词组内都有硬断，取最轻的 seed {seed} '
              f'（{_fmt_breaks(flags)}）；已写入质量报告，请听审', flush=True)
        return keep, was_cached, seed
    if last_error:
        raise last_error
    raise RuntimeError(f'朗读单元 {unit_id} 的三个候选均已拒收或未通过前导短声检查')


def synthesize_speech_plan(plan, a, ff, tmp, cache_dir):
    """逐语义单元合成，先处理单元音频，再以样本数装配停顿和时间轴。"""
    out, cues, sr = bytearray(), [], 24000
    hits = 0
    # 句内规整在**变速之后**逐单元做(见循环内注释);numpy 经 regulate_pauses 引入,
    # 与 regulate_wav_file 同样保持「缺依赖就降级跳过」。
    regulator = None
    if a.pause_threshold > 0:
        try:
            from regulate_pauses import regulate_pcm_bytes as regulator
        except ImportError:
            print('⚠️ 找不到 regulate_pauses.py —— 句内静音不规整,glm check 会拦', file=sys.stderr)
    for index, unit in enumerate(plan['units']):
        a.synth_duration_s = unit.get('synth_duration_s')
        # 短句以句号收口；引号只负责文稿结构，不送入克隆模型。
        # 字幕仍用 unit['text']。〇 只在送进模型和缓存键之前换成零。
        text = unit_spoken_text(unit.get('tts_text', unit['text']))
        checker = getattr(a, 'content_checker', None)
        if checker is not None:
            checker.pronunciations = unit.get('pronunciations', [])
            context = []
            for j in range(max(0, index - 2), min(len(plan['units']), index + 3)):
                neighbor = plan['units'][j]
                spoken = unit_spoken_text(neighbor.get('tts_text', neighbor['text']))
                if j == index:
                    context.append((None, spoken))
                    continue
                chosen = getattr(a, 'quality_reports', {}).get(neighbor['id'], {}).get('seed')
                seed = chosen if chosen is not None else neighbor.get(
                    'synth_seed', getattr(a, 'previous_seeds', {}).get(neighbor['id'], a.seed))
                take = argparse.Namespace(**{**vars(a), 'seed': seed,
                    'synth_duration_s': neighbor.get('synth_duration_s'),
                    'guidance': neighbor.get('synth_guidance', a.guidance),
                    'num_step': neighbor.get('synth_num_step', a.num_step)})
                hit = unit_cache_path(spoken, take, cache_dir)
                if not hit:
                    # 邻居还没生成或不在缓存 → 跳过它，不要整段作废。
                    # （早先这里 `context = []; break` 会让脚本中段的单元几乎永远拿不到
                    #  相邻复核：按顺序合成时，它们后面那两句当时根本还没合成。ep022 u49
                    #  「抔」明明可拼接却被这条挡在门外。）
                    continue
                context.append((hit[1], spoken))
            checker.context = context if len(context) > 1 else []
        # 局部模型参数只影响本单元，不能泄漏到后续正常单元。
        take_args = argparse.Namespace(**{**vars(a),
            'seed': unit.get('synth_seed', a.seed),
            'guidance': unit.get('synth_guidance', a.guidance),
            'num_step': unit.get('synth_num_step', a.num_step)})
        wav, cached, take_seed = obtain_unit_wav(text, unit['id'], take_args, ff, tmp, cache_dir,
                                                 pace=unit['pace'] * plan['pace'])
        if cached:
            hits += 1
        with wave.open(wav) as source:
            if source.getnchannels() != 1 or source.getsampwidth() != 2 or source.getframerate() != sr:
                raise ValueError('朗读单元音频必须为 24000Hz 单声道 s16 PCM')
            data = source.readframes(source.getnframes())
        data = pace_pcm(ff, data, sr, unit['pace'] * plan['pace'])
        if not data:
            raise ValueError(f'朗读单元 {unit["id"]} 音频为空')
        # 🔴 句内规整在**变速之后**(2026-10-31,ep041 9.48~10.02s 断音定案):
        #   阈值/目标以**成片可听秒**为准。旧序(先规整后变速)在合成层量停顿,
        #   0.47s 的逗号停顿 < 0.5 阈值溜过去,pace 0.85 拉伸 1.176× 后成 0.55s
        #   的句中断音;而 glm check 扫的是成片(同阈值 +20% 容差)—— 规整与判据
        #   各在一条时间轴上,永远对不齐。同轴后「规整没生效」必然被 check 拦下。
        #   语义单元是计划切好的,没有 split_whole,不存在「静音被腰斩」问题
        #   (那条铁律只约束 whole/group 模式,见 split_whole 之前的 regulate_wav_file)。
        if regulator is not None and not unit['preserve_pauses']:
            data, _ = regulator(data, sr, a.pause_threshold, a.pause_target)
        # 语义间隔在规整和变速之后插入，不能被后处理重新吸附或压短。
        out += bytes(round(unit['pause_before_s'] / plan['pace'] * sr) * 2)
        start = len(out) / (2 * sr)
        out += data
        end = len(out) / (2 * sr)
        cues.append({'start': round(start, 6), 'end': round(end, 6), 'text': unit['text'],
                     'unit_id': unit['id'], 'sentence_id': unit['sentence_id'],
                     'boundary': unit['boundary'], 'timing_source': 'samples',
                     'preserve_pauses': unit['preserve_pauses'],
                     'synth_seed': take_seed,
                     'speech_plan_hash': plan['hash']})
        print(f'  [{index + 1}/{len(plan["units"])}] {unit["id"]} {end - start:.3f}s '
              f'{unit["text"]} {"缓存" if cached else "新合成"} · seed {take_seed}', flush=True)
    built = os.path.join(tmp, 'built.wav')
    with wave.open(built, 'wb') as target:
        target.setnchannels(1); target.setsampwidth(2); target.setframerate(sr)
        target.writeframes(out)
    encoded = os.path.join(tmp, 'encoded.mp3')
    subprocess.run([ff, '-v', 'error', '-y', '-i', built, '-c:a', 'libmp3lame', '-b:a', '128k', encoded],
                   capture_output=True, check=True)
    os.replace(encoded, a.out)
    if getattr(a, 'content_checker', None) is not None:
        with open(a.out + '.quality.json', 'w', encoding='utf-8') as target:
            json.dump({'version': 1, 'speech_plan_hash': plan['hash'],
                       'audio_sha256': file_hash(a.out),
                       'checker_sha256': getattr(a.content_checker, 'checker_sha256',
                            file_hash(os.path.join(os.path.dirname(__file__), 'voice_content.py'))),
                       'generation_context': getattr(a, 'generation_context', None),
                       'units': list(a.quality_reports.values())}, target, ensure_ascii=False, indent=2)
    if a.srt:
        with open(a.srt, 'w', encoding='utf-8') as target:
            for index, cue in enumerate(cues, 1):
                target.write(f'{index}\n{hms(cue["start"])} --> {hms(cue["end"])}\n{cue["text"]}\n\n')
    if a.timing:
        with open(a.timing, 'w', encoding='utf-8') as target:
            json.dump(cues, target, ensure_ascii=False, indent=1)
    print(f'语义单元合成完成: {len(cues)} 单元，缓存命中 {hits}，样本时长 {len(out) / (2 * sr):.3f}s')


def main():
    ap = argparse.ArgumentParser(description='VoiceStudio 本地克隆 TTS(glm 产线配音工位)')
    ap.add_argument('--text')
    ap.add_argument('--inspect-context', action='store_true', help='只读打印实际合成身份')
    ap.add_argument('--inspect-audit', action='store_true', help='同时打印识别验收策略身份')
    ap.add_argument('--expected-context', help='校验调用方读取的合成身份，避免执行期间漂移')
    ap.add_argument('--text-file')
    ap.add_argument('--profile-id', default=DEFAULTS['profile_id'])
    ap.add_argument('--speed', type=float, default=DEFAULTS['speed'])
    ap.add_argument('--guidance', type=float, default=DEFAULTS['guidance'])
    ap.add_argument('--seed', type=int, default=DEFAULTS['seed'])
    ap.add_argument('--num-step', type=int, default=DEFAULTS['num_step'])
    ap.add_argument('-o', '--out')
    ap.add_argument('--srt')
    ap.add_argument('--timing')
    ap.add_argument('--speech-plan', help='生产朗读计划 JSON，按语义单元独立合成并输出样本级时间轴')
    ap.add_argument('--gap', type=float, default=0.18, help='句间静音秒(默认 0.18,对标账号E)')
    ap.add_argument('--pause-threshold', type=float, default=0.0,
                    help='句内停顿多长算「太长」(秒),超过就压到 --pause-target。'
                         '0 = 关闭(默认)。规则是**纯时长阈值,不看标点** —— 四集实测'
                         '「标点处」与「无标点处」的停顿时长分布完全重叠,见 regulate_pauses.py')
    ap.add_argument('--pause-target', type=float, default=0.35,
                    help='把超长句内停顿压到多长(秒),默认 0.35')
    ap.add_argument('--cache-dir', default=DEFAULT_CACHE,
                    help=f'句级缓存目录(默认 {DEFAULT_CACHE},跨集共享)')
    ap.add_argument('--no-cache', action='store_true', help='不走句级缓存')
    ap.add_argument('--accept-file', help='人工确认放行清单(绑定单元与音频指纹)，识别器判不了的生僻音节用')
    ap.add_argument('--sentence-overrides', default='[]',
                    help='局部节奏 JSON 对象列表；完整句子唯一匹配，仅支持 group 模式')
    ap.add_argument('--mode', choices=['semantic', 'group', 'sentence', 'whole'], default='group',
                    help='group=[+X] 硬切 + 组内 ≤N 句(默认,产线定案,≈27 分钟/集);'
                         'sentence=逐句一次请求(时间戳最精确,≈50 分钟/集);'
                         'whole=整段一次请求(最快但偏差达 1.7s,不用于成片)')
    ap.add_argument('--max-per-group', type=int, default=3,
                    help='group 模式每组最多几句(默认 3;越大越快、偏差越大)')
    ap.add_argument('--group-gap-pad', type=float, default=GROUP_GAP_PAD_S,
                    help='group 模式:组间在 --gap **之外**额外补的静音秒数'
                         '(默认 0.34,框架默认住在 EPISODE_DEFAULTS.voice.group_gap_pad)。'
                         '补的是组首尾被 trim_edges 裁掉的那段模型呼吸 —— 不补则接缝只剩下'
                         '组内句间的约四成(ep014 实测 0.239 vs 0.612s),听感"赶"。'
                         '0 = 关闭(退回旧行为)。机理与量法见 runbook §3')
    ap.add_argument('--min-sentence-gap', type=float, default=MIN_SENTENCE_GAP_S,
                    help='group 模式:组内**句边界**的最小可听停顿秒数(默认 0.45,框架默认住在 '
                         'EPISODE_DEFAULTS.voice.min_sentence_gap)。只对"吸到了真实静音"的边界'
                         '生效,且只在下限之内的**补差**(自然呼吸够长的地方一个数都不动)。'
                         '0 = 关闭。见 MIN_SENTENCE_GAP_S 的注释')
    ap.add_argument('--no-isolate-quotes', dest='isolate_quotes', action='store_false',
                    help='关闭「含摘抄(「…」)的句子单独成组」(默认开启)。见 plan_groups 的注释:'
                         '实证把摘抄句塞进 3 句组里,模型会把里面的列举读错(ep019「白、黄、黑」→'
                         '"白黑黄黑"),单独成组则正确。关掉 = 退回旧分组(只按上限切)')
    ap.add_argument('--api', default=API)
    ap.add_argument('--list-profiles', action='store_true')
    a = ap.parse_args()

    if a.api != API:
        globals()['API'] = a.api
    if a.list_profiles:
        list_profiles()
        return
    if a.inspect_context:
        context = generation_context(API, a.profile_id)
        if a.inspect_audit:
            context = {'generation_context': context, 'quality_policy': ContentChecker(API).policy}
        print(json.dumps(context, ensure_ascii=False))
        return

    text = a.text or (open(a.text_file, encoding='utf-8').read() if a.text_file else '')
    text = re.sub(r'\s+', ' ', text).strip()
    if not text:
        raise SystemExit('没有文本:--text 或 --text-file')
    if not a.out:
        raise SystemExit('缺少 -o/--out')

    os.makedirs(os.path.dirname(os.path.abspath(a.out)) or '.', exist_ok=True)
    ff = ffmpeg_bin()
    if a.speech_plan:
        try:
            plan = load_speech_plan(a.speech_plan, text)
        except (ValueError, OSError) as error:
            raise SystemExit(str(error))
        health()
        check_budget()
        a.generation_context = generation_context(API, a.profile_id)
        if a.expected_context and json.loads(a.expected_context) != a.generation_context:
            raise SystemExit('合成身份已变化，请重新执行 glm voice')
        a.previous_seeds = {}
        if a.timing and os.path.isfile(a.timing):
            with open(a.timing, encoding='utf-8') as source:
                a.previous_seeds = {cue['unit_id']: cue['synth_seed'] for cue in json.load(source)
                                    if 'unit_id' in cue and 'synth_seed' in cue}
        a.content_checker = ContentChecker(API)
        a.acceptances = load_acceptances(a.accept_file)
        a.quality_reports = {}
        cache_dir = None if a.no_cache else os.path.abspath(a.cache_dir)
        try:
            with tempfile.TemporaryDirectory(prefix='vs_units_') as tmp:
                synthesize_speech_plan(plan, a, ff, tmp, cache_dir)
        finally:
            a.content_checker.close()
        return
    if a.mode == 'semantic':
        raise SystemExit('semantic 模式需要 --speech-plan，使用 glm voice 生成统一计划')

    # `[+1.3]` → 哨兵,语义与 volc_tts 一致:覆盖默认 gap,标记不进 TTS/timing/srt
    marks = {}

    def _stash(m):
        i = len(marks)
        marks[i] = float(m.group(1))
        return f'\x01{i}\x02'

    text = re.sub(r'\[\+(\d+(?:\.\d+)?)\]', _stash, text)
    sents, gaps = [], []
    for s in split_sentences(text):
        m = re.match(r'^\x01(\d+)\x02', s)
        gaps.append(marks[int(m.group(1))] if m else None)
        sents.append(s[m.end():] if m else s)

    try:
        overrides = resolve_sentence_overrides(sents, json.loads(a.sentence_overrides))
        if overrides and a.mode != 'group':
            raise ValueError('sentence_overrides 仅支持 group 模式')
    except ValueError as e:
        raise SystemExit(str(e))

    try:
        h = health()
        print(f"VoiceStudio {h.get('version')} @ {API} · device {h.get('device')}")
    except Exception as e:
        raise SystemExit(f'VoiceStudio 后端不可达({API}):{e};请先启动 VoiceStudio.app')
    check_budget()

    tmp = tempfile.mkdtemp(prefix='vs_tts_')
    cache_dir = None if a.no_cache else os.path.abspath(a.cache_dir)

    # ---- group 模式:按 [+X] 硬切分组 → 每组一次请求 → 组内静音锚点切句。
    # 兼顾两头:留白处的短句(书名)单独成组,不会被连读吞;组内句数少,偏差不累积。
    if a.mode == 'group':
        groups = plan_groups(sents, gaps, a.max_per_group, isolate_quotes=a.isolate_quotes)
        print(f'分组合成:{len(groups)} 组 / {len(sents)} 句 · 每组 ≤{a.max_per_group} 句'
              f' · profile {a.profile_id} · speed {a.speed} · steps {a.num_step}'
              f' · 组间默认 {a.gap + a.group_gap_pad:.2f}s'
              f'(gap {a.gap:.2f} + 呼吸补量 {a.group_gap_pad:.2f})'
              f' · 组内句边界下限 {a.min_sentence_gap:.2f}s'
              f' · 摘抄单独成组 {"开" if a.isolate_quotes else "关"}'
              f'({sum(1 for g in groups if len(g) == 1)} 组独占)')
        out, cues, cursor, sr = bytearray(), [], 0.0, 24000
        t_all, n_synth, t_synth, n_reg = time.time(), 0, 0.0, 0
        n_pad = 0                    # 被"最小可听停顿"顶上去的组内句边界数
        for gi, g in enumerate(groups, 1):
            gtext = ''.join(sents[i] for i in g)
            wav = os.path.join(tmp, f'g{gi:02d}.wav')
            if cache_get(cache_dir, cache_key(gtext, a), wav) is None:
                t0 = time.time()
                rawp = os.path.join(tmp, f'g{gi:02d}_raw.wav')
                open(rawp, 'wb').write(synth(gtext, a.profile_id, a.speed, a.guidance,
                                             a.seed, a.num_step))
                trim_edges(ff, rawp, wav)
                probe_duration(ff, wav)
                cache_put(cache_dir, cache_key(gtext, a), wav, wav_duration(wav), gtext, a)
                dt = time.time() - t0
                n_synth += 1; t_synth += dt
                tag = f'  {dt:5.0f}s'
            else:
                tag = '   ⟳ 缓存'
            # 句内静音规整 —— 必须在下面 split_whole 之前(见 regulate_wav_file 的注释)
            protected = []
            if any(overrides.get(i, {}).get('preserve_pauses') for i in g):
                raw_total = wav_duration(wav)
                raw_bounds = [0.0, raw_total] if len(g) == 1 else \
                    split_whole(ff, wav, [sents[i] for i in g], raw_total)
                protected = [(raw_bounds[k], raw_bounds[k + 1]) for k, i in enumerate(g)
                             if overrides.get(i, {}).get('preserve_pauses')]
            if a.pause_threshold > 0:
                k = regulate_wav_file(wav, a.pause_threshold, a.pause_target, protected)
                n_reg += k
                if k:
                    tag += f' · 规整 {k} 处'
            with wave.open(wav) as w:
                sr, n = w.getframerate(), w.getnframes()
                data = w.readframes(n)
            total = n / float(sr)
            sil_report = []
            bounds = [0.0, total] if len(g) == 1 else \
                split_whole(ff, wav, [sents[i] for i in g], total, report=sil_report)
            for k, i in enumerate(g):
                x, y = int(bounds[k] * sr), int(bounds[k + 1] * sr)
                rule = overrides.get(i, {})
                local_pace = rule.get('pace', 1.0)
                segment = pace_pcm(ff, data[x * 2:y * 2], sr, local_pace)
                out += segment
                d = len(segment) / (2.0 * sr)
                if rule:
                    print(f'     局部节奏:句 {i + 1} · 保留停顿 {rule.get("preserve_pauses", False)}'
                          f' · pace {local_pace} · 实际 {d:.3f}s')
                cues.append({'start': round(cursor, 3), 'end': round(cursor + d, 3),
                             'text': sents[i]})
                cursor += d
                if k + 1 < len(g):                       # 组内句间
                    # 默认 gap;再按 MIN_SENTENCE_GAP_S 保一个**最小可听停顿** ——
                    # 可听停顿 = 这一刀吸到的静音全长 + 插入的 gap,所以缺多少补多少。
                    # ⚠️ **每个组内句边界都保**,不区分"有没有吸到静音":模型偶尔就是不在句末
                    #    换气(ep019 83.3s:该处静音只有 ~0.015s → 成片只剩 gap 的 0.195s),
                    #    那种边界恰恰是这条要救的。自然呼吸已经够长的地方 max() 不动它,
                    #    所以不会把全片停顿拉平。
                    s_len = sil_report[k] if k < len(sil_report) else 0.0
                    g_gap = a.gap
                    if a.min_sentence_gap > 0:
                        g_gap = max(a.gap, a.min_sentence_gap - s_len)
                        if g_gap > a.gap + 1e-6:
                            n_pad += 1
                    out += bytes(int(g_gap * sr) * 2)
                    cursor += g_gap
            # 组间:显式 `[+X]` **覆盖**;否则 = gap + 呼吸补量(见 GROUP_GAP_PAD_S 的机理说明)。
            # 补这一段的理由:组音频的首尾呼吸已被 trim_edges 裁平,不补则接缝比组内"赶"。
            nxt = g[-1] + 1
            if nxt < len(sents):
                ggap = gaps[nxt] if gaps[nxt] is not None else (a.gap + a.group_gap_pad)
                if ggap > 0:
                    out += bytes(int(ggap * sr) * 2)
                    cursor += ggap
            print(f'  [{gi:>2}/{len(groups)}] {len(g)} 句 {total:5.2f}s  {gtext[:22]}{tag}')
        built = os.path.join(tmp, 'built.wav')
        if n_pad:
            print(f'  组内句边界补量:{n_pad} 处「静音 + gap」低于 {a.min_sentence_gap:.2f}s 的下限,'
                  f'已补足(其余边界保留模型自然呼吸)')
        with wave.open(built, 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
            w.writeframes(bytes(out))
        r = subprocess.run([ff, '-y', '-i', built, '-c:a', 'libmp3lame', '-b:a', '128k', a.out],
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit('mp3 编码失败:' + r.stderr[-400:])
        if a.srt:
            with open(a.srt, 'w', encoding='utf-8') as f:
                for i, c in enumerate(cues, 1):
                    f.write(f'{i}\n{hms(c["start"])} --> {hms(c["end"])}\n{c["text"]}\n\n')
        if a.timing:
            with open(a.timing, 'w', encoding='utf-8') as timing_file:
                json.dump(cues, timing_file, ensure_ascii=False, indent=1)
        total = probe_duration(ff, a.out)
        chars = len(re.findall(r'[\u4e00-\u9fff]', ''.join(sents)))
        print(f'✓ {a.out} · {total:.2f}s · {len(cues)} 句 · {chars} 字'
              f' · {chars / total * 60 if total else 0:.0f} 字/分')
        if a.pause_threshold > 0:
            print(f'  句内静音规整:压短 {n_reg} 处停顿(>{a.pause_threshold}s → '
                  f'{a.pause_target}s);参数见 regulate_pauses.py 的规则说明')
        if n_synth:
            print(f'  机器耗时 {time.time() - t_all:.0f}s(实际合成 {n_synth}/{len(groups)} 组'
                  f' · 均 {t_synth / n_synth:.0f}s/组) · 中间产物: {tmp}')
            if t_synth / n_synth > 300:
                print('  ⚠️ 后端疑似劣化:组均耗时 >300s(正常 ~175s 固定成本 + 边际)。'
                      '判据见 references/production-runbook.md §3,别在坏状态下反复重渲。')
        else:
            print(f'  机器耗时 {time.time() - t_all:.0f}s({len(groups)} 组全部命中缓存)'
                  f' · 中间产物: {tmp}')
        return

    # ---- whole 模式:整段一次请求 → 静音锚点切回句级 → 后插静音。
    # 动机(2026-10-07 实测):后端**每请求有 ~175s 固定成本**(与句长无关,降 num_step 也省不掉,
    # 重启 App 也治不好)。逐句 16 次 ≈ 50 分钟;整段 1 次 ≈ 6 分钟,差 8 倍。
    if a.mode == 'whole':
        whole_text = ''.join(sents)
        print(f'整段合成:1 次请求 · {len(sents)} 句 · {len(whole_text)} 字'
              f' · profile {a.profile_id} · speed {a.speed} · steps {a.num_step}')
        raw = os.path.join(tmp, 'whole_raw.wav')
        open(raw, 'wb').write(synth(whole_text, a.profile_id, a.speed, a.guidance, a.seed, a.num_step))
        validate_onset(ff, raw)
        wav = os.path.join(tmp, 'whole.wav')
        subprocess.run([ff, '-y', '-i', raw, '-af',
                        'areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse',
                        '-ar', '24000', '-ac', '1', wav], capture_output=True)
        built = os.path.join(tmp, 'built.wav')
        cues, built = assemble_whole(ff, wav, sents, gaps, a.gap, built)
        r = subprocess.run([ff, '-y', '-i', built, '-c:a', 'libmp3lame', '-b:a', '128k', a.out],
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit('mp3 编码失败:' + r.stderr[-400:])
        if a.srt:
            with open(a.srt, 'w', encoding='utf-8') as f:
                for i, c in enumerate(cues, 1):
                    f.write(f'{i}\n{hms(c["start"])} --> {hms(c["end"])}\n{c["text"]}\n\n')
        if a.timing:
            json.dump(cues, open(a.timing, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        total = probe_duration(ff, a.out)
        chars = len(re.findall(r'[\u4e00-\u9fff]', whole_text))
        print(f'✓ {a.out} · {total:.2f}s · {len(cues)} 句 · {chars} 字'
              f' · {chars / total * 60 if total else 0:.0f} 字/分')
        print(f'  中间产物: {tmp}')
        return

    # ---- sentence 模式(需显式 --mode sentence):逐句一次请求,时间戳最精确但 ≈50 分钟/集。
    pieces, cues, cursor = [], [], 0.0
    print(f'逐句合成:{len(sents)} 句 · profile {a.profile_id} · speed {a.speed} '
          f'· steps {a.num_step} · seed {a.seed}'
          + (f' · 缓存 {"关" if a.no_cache else cache_dir}'))
    hit = 0
    for n, s in enumerate(sents, 1):
        if n > 1:
            g = a.gap if gaps[n - 1] is None else gaps[n - 1]
            if g > 0:
                sil = os.path.join(tmp, f'sil_{n}.wav')
                subprocess.run([ff, '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono',
                                '-t', str(g), sil], capture_output=True)
                pieces.append(sil)
                cursor += g
        p = os.path.join(tmp, f'{n:03d}.wav')
        dur = cache_get(cache_dir, cache_key(s, a), p)
        if dur is not None:
            hit += 1
            print(f'  [{n:>3}/{len(sents)}] {dur:5.2f}s  {s[:24]}   ⟳ 缓存')
        else:
            raw = os.path.join(tmp, f'{n:03d}_raw.wav')
            open(raw, 'wb').write(synth(s, a.profile_id, a.speed, a.guidance, a.seed, a.num_step))
            trim_edges(ff, raw, p)
            dur = probe_duration(ff, p)
            cache_put(cache_dir, cache_key(s, a), p, dur, s, a)
            print(f'  [{n:>3}/{len(sents)}] {dur:5.2f}s  {s[:24]}')
        cues.append({'start': round(cursor, 3), 'end': round(cursor + dur, 3), 'text': s})
        cursor += dur
        pieces.append(p)

    lst = os.path.join(tmp, 'list.txt')
    with open(lst, 'w', encoding='utf-8') as f:
        for p in pieces:
            f.write(f"file '{p}'\n")
    # 片段是 wav(pcm),输出常是 .mp3 —— -c copy 过不去,必须重编码
    r = subprocess.run([ff, '-y', '-f', 'concat', '-safe', '0', '-i', lst,
                        '-c:a', 'libmp3lame', '-b:a', '128k', a.out],
                       capture_output=True, text=True)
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
    if not a.no_cache:
        print(f'  句级缓存:命中 {hit}/{len(sents)}'
              + (f'(省 {hit} 次合成)' if hit else '(全量合成)'))
    print(f'  中间产物: {tmp}')


if __name__ == '__main__':
    main()
