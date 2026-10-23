"""隔离生产入口的合成与识别后端；仍执行真实装配、缓存及 ffmpeg。"""
import os
import sys
from pathlib import Path


def install_tts_fixture(directory):
    """让测试使用确定性原声和验收结果，不连接真实配音或识别服务。"""
    wrapper = Path(directory) / 'test-tts-python'
    wrapper.write_text('#!' + sys.executable + '\n' + r'''
import array, importlib.util, io, json, math, os, sys, wave
from pathlib import Path
if sys.argv[1] == '-c':
    exec(sys.argv[2])
    raise SystemExit(0)
path = Path(sys.argv[1])
if path.name != 'voicestudio_tts.py':
    os.execv(sys.executable, [sys.executable] + sys.argv[1:])
sys.path.insert(0, str(path.parent))
spec = importlib.util.spec_from_file_location('fixture_tts', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.health = lambda: {'version': 'fixture', 'device': 'cpu'}
module.check_budget = lambda: None
module.generation_context = lambda api, profile: {
    'engine': 'fixture', 'profile': profile, 'revision': os.environ.get('FIXTURE_REVISION', 'one')}
class FixtureChecker:
    def __init__(self, api):
        self.policy = os.environ.get('FIXTURE_POLICY', 'fixture')
    def close(self):
        pass
    def check(self, wav, text, key, cache_dir):
        return {'status': 'pass', 'heard': text, 'expected': text,
                'wav_sha256': module.file_hash(wav), 'policy': self.policy}
module.ContentChecker = FixtureChecker
def synth(text, *args, **kwargs):
    with open('.synth-calls', 'a') as target:
        target.write(json.dumps(text, ensure_ascii=False) + '\n')
    buffer = io.BytesIO()
    samples = array.array('h', [int(12000 * math.sin(2 * math.pi * 220 * i / 24000)) for i in range(24000)])
    with wave.open(buffer, 'wb') as target:
        target.setnchannels(1); target.setsampwidth(2); target.setframerate(24000)
        target.writeframes(samples.tobytes())
    return buffer.getvalue()
module.synth = synth
sys.argv = sys.argv[1:] + ['--cache-dir', str(Path.cwd() / 'raw-cache')]
module.main()
''')
    wrapper.chmod(0o755)
    # 冷却包装由 test_voice_cooldown.py 单独覆盖；流水线测试直连夹具入口。
    return {**os.environ, 'TTS_PYTHON': str(wrapper), 'GLM_VOICE_COOLDOWN': '0'}
