"""配音内容验收：无原稿提示转写，按音节筛出多读、漏读和重复音。"""
import hashlib
import atexit
import importlib.util
import inspect
import json
import math
import os
import queue
import re
import subprocess
import sys
import tempfile
import threading
import urllib.request
import wave
from pathlib import Path


def file_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def pronunciation_syllables(text):
    """读音写法支持同音汉字、分词标点和带声调拼音，不丢弃未知符号。"""
    from pypinyin import Style, lazy_pinyin
    from pypinyin.contrib.tone_convert import to_normal
    latin = r'[a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+(?:\s+[a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+)*'
    sounds = []
    # 混排中的拼音也作为完整音节处理，保留拼音与汉字之间的分词边界。
    for part in re.split('(' + latin + ')', text.lower()):
        if re.fullmatch(latin, part):
            sounds.extend(to_normal(word) for word in part.split())
        else:
            sounds.extend(lazy_pinyin(part, style=Style.NORMAL,
                errors=lambda value: [c for c in value if c.isalnum()]))
    return sounds


def compare_texts(expected, heard, pronunciations=()):
    """比较数字归一化后的音节；同音异字不判错，声调仍需听审。"""
    import cn2an
    import jieba
    import jieba.posseg
    from pypinyin import Style, lazy_pinyin
    jieba.setLogLevel(40)

    def syllables(text):
        markers = {}
        for index, rule in enumerate(pronunciations):
            marker = chr(0xE000 + index)
            markers[marker] = pronunciation_syllables(rule['to'])
            # 合成拼音和识别后的原字使用同一份已显式选择的读音。
            text = text.replace(rule['to'], marker).replace(rule['from'], marker)
        text = text.replace('〇', '零')
        # 年份和前导零按位读，其余数字按数值读，避免把 17 直接忽略。
        def number(match):
            value = match.group()
            is_year = len(value) == 4 and text[match.end():].startswith('年')
            if value.isdigit() and (is_year or (value.startswith('0') and len(value) > 1)):
                return ''.join('零一二三四五六七八九'[int(c)] for c in value)
            return cn2an.an2cn(value)
        # 通用 transform 会把“17年后”误当年份按位读，数字语义在这里显式确定。
        text = re.sub(r'\d+(?:\.\d+)?', number, text)
        # 未知文字保留为可比较的符号，不能通过丢字把差异消掉。
        text = ''.join(char if char.isalnum() or char in markers else ' ' for char in text.lower())
        sounds = []
        for token in jieba.posseg.cut(text):
            if token.word.isspace():
                continue
            syllable = lazy_pinyin(token.word, style=Style.NORMAL,
                errors=lambda part: [sound for char in part for sound in markers.get(char, [char])])
            # 状语助词“地”读轻声 de；名词中的“土地、地点”等仍按词典读音。
            if token.word.endswith('地') and token.flag in ('uv', 'z', 'i'):
                syllable[-1] = 'de'
            sounds.extend(syllable)
        return sounds

    source, target = syllables(expected), syllables(heard)
    # 保存最短编辑路径，便于在报告中定位插入、删除和替换的音节。
    dp = [[(i + j, []) for j in range(len(target) + 1)] for i in range(len(source) + 1)]
    for i in range(1, len(source) + 1):
        dp[i][0] = (i, [('delete', s, '') for s in source[:i]])
    for j in range(1, len(target) + 1):
        dp[0][j] = (j, [('insert', '', s) for s in target[:j]])
    for i, a in enumerate(source, 1):
        for j, b in enumerate(target, 1):
            if a == b:
                dp[i][j] = dp[i - 1][j - 1]
            else:
                dp[i][j] = min([
                    (dp[i - 1][j - 1][0] + 1, dp[i - 1][j - 1][1] + [('replace', a, b)]),
                    (dp[i - 1][j][0] + 1, dp[i - 1][j][1] + [('delete', a, '')]),
                    (dp[i][j - 1][0] + 1, dp[i][j - 1][1] + [('insert', '', b)]),
                ], key=lambda item: item[0])
    distance, edits = dp[-1][-1]
    status = 'pass' if source and target and distance == 0 else 'review' if distance <= 1 else 'reject'
    return {'status': status, 'expected': expected, 'heard': heard,
            'distance': distance, 'edits': edits, 'source_syllables': source, 'heard_syllables': target}


class ContentChecker:
    """把验收绑定音频指纹和检测策略；旧缓存补验收，坏缓存不能直接交付。"""

    def __init__(self, api):
        try:
            import cn2an
            import jieba
            import pypinyin
        except ImportError as error:
            raise RuntimeError('缺少配音验收依赖，请用当前 TTS Python 执行 pip install -r '
                               'audio-story-video-wizard/scripts/requirements-voice-check.txt') from error
        self.api = api.rstrip('/')
        self.checker_sha256 = file_hash(__file__)
        with urllib.request.urlopen(self.api + '/engines/asr', timeout=15) as response:
            state = json.load(response)
        self.engine = state.get('active')
        if not self.engine or not state.get('active_model'):
            raise RuntimeError('语音识别引擎未就绪，无法验收配音内容')
        hub = Path(os.environ.get('HF_HUB_CACHE') or
            Path(os.environ.get('HF_HOME', str(Path.home() / '.cache/huggingface'))) / 'hub')
        revision_file = hub / ('models--' + state['active_model'].replace('/', '--')) / 'refs/main'
        if not revision_file.is_file():
            raise RuntimeError('无法确定本机识别模型版本，内容验收未完成')
        self.model = state['active_model']
        self.context = []
        self.pronunciations = []
        self.worker = None
        self.worker_python = os.environ.get('VOICE_CHECK_PYTHON')
        if self.engine == 'faster-whisper' and not self.worker_python:
            if importlib.util.find_spec('faster_whisper'):
                self.worker_python = sys.executable
            elif sys.platform == 'darwin':
                candidate = Path.home() / 'Library/Application Support/VoiceStudio/runtime/project/.venv/bin/python'
                if candidate.is_file():
                    self.worker_python = str(candidate)
        if self.engine != 'faster-whisper' or not self.worker_python:
            raise RuntimeError('需要本机 faster-whisper 的真实置信度，请配置 VOICE_CHECK_PYTHON')
        script = ("import importlib.metadata,json,platform;print(json.dumps({"
            "'python':platform.python_version(),'faster_whisper':importlib.metadata.version('faster-whisper'),"
            "'ctranslate2':importlib.metadata.version('ctranslate2')}))")
        runtime = json.loads(subprocess.check_output([self.worker_python, '-c', script], text=True))
        identity = {'engine': self.engine, 'model': self.model,
            'revision': revision_file.read_text().strip(),
            'worker_sha256': hashlib.sha256(inspect.getsource(asr_worker).encode()).hexdigest(), 'runtime': runtime}
        self.asr_signature = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
        self.policy = hashlib.sha256(json.dumps([self.checker_sha256, self.asr_signature,
            pypinyin.__version__, cn2an.__version__, jieba.__version__]).encode()).hexdigest()
        self.secondary = None
        self.secondary_root = Path(os.environ.get('VOICE_SECONDARY_MODEL') or
            Path.home() / '.cache/audio-story-video-wizard/asr/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17')
        self.secondary_signature = None
        if (self.secondary_root / 'model.int8.onnx').is_file() and (self.secondary_root / 'tokens.txt').is_file():
            script = Path(__file__).with_name('voice_secondary.py')
            version = subprocess.check_output([self.worker_python, '-c',
                'import sherpa_onnx;print(sherpa_onnx.__version__)'], text=True).strip()
            self.secondary_signature = hashlib.sha256(json.dumps([
                file_hash(script), file_hash(self.secondary_root / 'model.int8.onnx'),
                file_hash(self.secondary_root / 'tokens.txt'), version]).encode()).hexdigest()
            self.policy = hashlib.sha256((self.policy + self.secondary_signature).encode()).hexdigest()
        atexit.register(self.close)

    def close(self):
        """只回收本次验收启动的识别进程，保持 VoiceStudio 服务运行。"""
        secondary = getattr(self, 'secondary', None)
        if secondary is not None:
            secondary.stdin.close()
            try:
                secondary.wait(timeout=5)
            except subprocess.TimeoutExpired:
                secondary.terminate()
                secondary.wait(timeout=5)
            secondary.stdout.close()
            self.secondary = None
        if self.worker is not None:
            try:
                self.worker.stdin.close()
            except OSError:
                pass
            try:
                self.worker.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.worker.terminate()
                try:
                    self.worker.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    self.worker.kill()
                    self.worker.wait()
            self.reader.join(timeout=2)
            self.worker.stdout.close()
            self.worker = None

    def secondary_check(self, wav, text, previous):
        """仅音素替换疑点交叉识别；不得用另一识别器掩盖多读、漏读。"""
        if not getattr(self, 'secondary_signature', None):
            return None
        if (previous and previous.get('wav_sha256') == file_hash(wav)
                and previous.get('secondary_signature') == self.secondary_signature
                and isinstance(previous.get('secondary_transcript'), dict)):
            result = previous['secondary_transcript']
        else:
            if self.secondary is None:
                self.secondary = subprocess.Popen([self.worker_python,
                    str(Path(__file__).with_name('voice_secondary.py')), str(self.secondary_root)],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
                process = self.secondary
                self.secondary_responses = queue.Queue()
                responses = self.secondary_responses
                def read_secondary():
                    for line in process.stdout:
                        responses.put(line)
                    responses.put('')
                threading.Thread(target=read_secondary, daemon=True).start()
            self.secondary.stdin.write(json.dumps(str(Path(wav).resolve())) + '\n')
            self.secondary.stdin.flush()
            try:
                result = json.loads(self.secondary_responses.get(timeout=120))
            except (queue.Empty, ValueError) as error:
                self.close()
                raise RuntimeError('独立识别未完成，内容验收停止') from error
            if result.get('error'):
                raise RuntimeError('独立识别复核失败: ' + result['error'])
        comparison = compare_texts(text, result['text'], getattr(self, 'pronunciations', ()))
        return {'secondary_signature': self.secondary_signature,
                'secondary_transcript': result, 'secondary_comparison': comparison}

    def _local_transcribe(self, wav):
        """一次任务复用已下载的 CPU 模型，进程超时可回收且禁止联网下载。"""
        if self.worker is None:
            self.worker = subprocess.Popen([self.worker_python, str(Path(__file__).resolve()),
                '--asr-worker', self.model], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                text=True, encoding='utf-8', bufsize=1)
            self.responses = queue.Queue()
            process, responses = self.worker, self.responses

            def read_results():
                for line in process.stdout:
                    responses.put(line)
                responses.put('')

            self.reader = threading.Thread(target=read_results, daemon=True)
            self.reader.start()
        try:
            self.worker.stdin.write(json.dumps(str(Path(wav).resolve())) + '\n')
            self.worker.stdin.flush()
            line = self.responses.get(timeout=570)
            result = json.loads(line)
            if result.get('error'):
                raise RuntimeError(result['error'])
            return result
        except (OSError, ValueError, queue.Empty) as error:
            self.close()
            raise RuntimeError('本机配音识别失败或超时，内容验收未完成') from error

    def transcribe(self, wav):
        """复用本机识别进程，禁止附原稿提示或文字润色。"""
        return self._local_transcribe(wav)

    @staticmethod
    def reliable(transcript):
        """真实置信度和有效语音段均满足下限时才作为通过依据。"""
        return bool(transcript['segments']) and all(
            isinstance(s.get('avg_logprob'), (int, float)) and math.isfinite(s['avg_logprob'])
            and s['avg_logprob'] >= -1
            and isinstance(s.get('no_speech_prob'), (int, float))
            and math.isfinite(s['no_speech_prob']) and s['no_speech_prob'] <= 0.6
            for s in transcript['segments'])

    def check_context(self, wav):
        """疑点用真实相邻音频复核；整段音节严格一致才解除短句误报。"""
        if not getattr(self, 'context', None):
            return None
        inputs = [(str(wav) if p is None else p, t) for p, t in self.context]
        with tempfile.TemporaryDirectory(prefix='voice-context-') as temp:
            joined = Path(temp) / 'joined.wav'
            with wave.open(str(joined), 'wb') as target:
                target.setparams((1, 2, 24000, 0, 'NONE', 'not compressed'))
                for index, (path, _) in enumerate(inputs):
                    with wave.open(path) as source:
                        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 24000):
                            raise ValueError('内容复核只接受 24000Hz 单声道 PCM')
                        if index:
                            target.writeframes(bytes(8640))
                        target.writeframes(source.readframes(source.getnframes()))
            transcript = self.transcribe(joined)
        comparison = compare_texts(''.join(t for _, t in inputs), transcript['text'],
                                   getattr(self, 'pronunciations', ()))
        if comparison['status'] != 'pass' or not self.reliable(transcript):
            return None
        return {'transcript': transcript, 'comparison': comparison,
                'sources': [{'path': p, 'sha256': file_hash(p), 'text': t}
                            for p, t in inputs if p != str(wav)]}

    def check(self, wav, text, key, cache_dir):
        digest = file_hash(wav)
        report_file = Path(cache_dir) / (key + '.quality.json') if cache_dir else None
        transcript = None
        previous = None
        pronunciations = getattr(self, 'pronunciations', [])
        if report_file and report_file.exists():
            try:
                previous = json.loads(report_file.read_text())
                if (previous.get('wav_sha256') == digest and previous.get('policy') == self.policy
                        and previous.get('expected') == text
                        and previous.get('status') in ('pass', 'review', 'reject')
                        and previous.get('pronunciations', []) == pronunciations):
                    sources = previous.get('context_evidence', {}).get('sources', [])
                    if all(Path(s['path']).is_file() and file_hash(s['path']) == s['sha256'] for s in sources):
                        if previous['status'] == 'pass' or not getattr(self, 'context', None):
                            return previous
                # 识别观测与比较规则分开缓存；规则调整只重判已有真实转写。
                signature = previous.get('asr_signature')
                legacy = Path(cache_dir) / 'legacy-audit-context.json'
                if not signature and legacy.is_file():
                    signature = json.loads(legacy.read_text()).get(previous.get('policy'))
                if (getattr(self, 'asr_signature', None) and signature == self.asr_signature
                        and previous.get('wav_sha256') == digest
                        and isinstance(previous.get('transcript'), dict)):
                    transcript = previous['transcript']
            except (OSError, ValueError):
                pass
        transcript = transcript if transcript is not None else self.transcribe(wav)
        report = compare_texts(text, transcript['text'], pronunciations)
        # 低置信度识别不能充当“读对了”的凭证，即使文字刚好相同。
        if not self.reliable(transcript):
            report['status'] = 'review'
            report['reason'] = '识别置信度不足，需复核'
        if (report['status'] != 'pass' and self.reliable(transcript) and report['distance'] <= 2
                and all(op == 'replace' for op, _, _ in report['edits'])):
            secondary = self.secondary_check(wav, text, previous)
            if secondary:
                report.update(secondary)
                if secondary['secondary_comparison']['status'] == 'pass':
                    report['status'] = 'pass'
                    report['reason'] = '独立中文识别音素复核通过'
        # 长音频识别可能省略短句中的杂音或重复；内容增删不能靠相邻句解除。
        context_can_resolve = report['distance'] <= 1 and all(
            operation == 'replace' for operation, _, _ in report['edits'])
        if report['status'] != 'pass' and context_can_resolve:
            context = self.check_context(wav)
            if context:
                report['status'] = 'pass'
                report['reason'] = '相邻原声音节复核通过'
                report['context_evidence'] = context
        report.update(wav_sha256=digest, policy=self.policy, transcript=transcript,
                      asr_signature=getattr(self, 'asr_signature', None), pronunciations=pronunciations)
        if report_file:
            temporary = report_file.with_name(report_file.name + f'.{os.getpid()}.tmp')
            try:
                temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
                os.replace(temporary, report_file)
            finally:
                temporary.unlink(missing_ok=True)
        return report


def asr_worker(model_id):
    """只加载本机已有权重，逐条输出原始识别证据供内容检查。"""
    try:
        from faster_whisper import WhisperModel
        from huggingface_hub import snapshot_download
        model_path = snapshot_download(model_id, local_files_only=True)
        model = WhisperModel(model_path, device='cpu', compute_type='int8',
                             cpu_threads=4, local_files_only=True)
        for line in sys.stdin:
            try:
                path = json.loads(line)
                segments, info = model.transcribe(path, language='zh', initial_prompt=None,
                    word_timestamps=False, vad_filter=False, temperature=0,
                    condition_on_previous_text=False)
                segments = [{'text': s.text, 'start': s.start, 'end': s.end,
                             'avg_logprob': s.avg_logprob, 'no_speech_prob': s.no_speech_prob}
                            for s in segments]
                result = {'text': ''.join(s['text'] for s in segments).strip(),
                          'segments': segments, 'duration': info.duration}
            except Exception as error:
                result = {'error': f'本机配音识别未完成: {error}'}
            print(json.dumps(result, ensure_ascii=False), flush=True)
    except Exception as error:
        print(json.dumps({'error': f'无法加载本机识别权重: {error}'}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--asr-worker':
        asr_worker(sys.argv[2])
    else:
        raise SystemExit('此模块由 VoiceStudio 配音流程调用')
