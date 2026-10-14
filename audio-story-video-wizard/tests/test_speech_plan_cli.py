"""隔离合成后端验证生产命令的计划、缓存和字幕契约。"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_cli_production import GLM, make_project, run_glm


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('node'), '需要 ffmpeg 和 node')
class TestSpeechPlanCLI(unittest.TestCase):
    def test_legacy_config_enters_plan_and_downstream_rejects_stale_timing(self):
        with tempfile.TemporaryDirectory() as temp:
            project = make_project(temp)
            config = project / 'episode.yaml'
            config.write_text(config.read_text().replace('mode: semantic', 'mode: group')
                              .replace('profile_id: a7d55d25', 'profile_id: fixture-speech-plan'))
            (project / 'SCRIPT.md').write_text('## 旁白\n\n### 节拍 1\n那几行字删掉了，饭桌上的那句话，却还留在你心里。\n')
            for stage in ['BRIEF', 'SCRIPT']:
                for args in [['advance', '--to', stage],
                             ['advance', '--to', stage, '--closing-status', '已确认']]:
                    result = run_glm(args, project)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            wrapper = Path(temp) / 'test-tts-python'
            wrapper.write_text('#!' + sys.executable + '\n' + '''
import array, importlib.util, io, json, math, os, sys, wave
from pathlib import Path
if sys.argv[1] == '-c':
    exec(sys.argv[2])
    raise SystemExit(0)
path = Path(sys.argv[1])
sys.path.insert(0, str(path.parent))
spec = importlib.util.spec_from_file_location('fixture_tts', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.health = lambda: {'version': 'fixture', 'device': 'cpu'}
module.check_budget = lambda: None
module.generation_context = lambda api, profile: {'engine': 'fixture', 'revision': 'one'}
class FixtureChecker:
    def __init__(self, api):
        self.policy = 'fixture'
    def close(self):
        pass
    def check(self, wav, text, key, cache_dir):
        return {'status': 'pass', 'heard': text, 'expected': text,
                'wav_sha256': module.file_hash(wav), 'policy': 'fixture'}
module.ContentChecker = FixtureChecker
def synth(text, *args, **kwargs):
    with open('.synth-calls', 'a') as target:
        target.write(json.dumps(text, ensure_ascii=False) + '\\n')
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
            env = {**os.environ, 'TTS_PYTHON': str(wrapper)}

            def voice():
                result = subprocess.run(['node', str(GLM), 'voice'], cwd=project,
                                        env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                return result

            voice()
            plan = json.loads((project / 'audio' / 'ep.speech-plan.json').read_text())
            timing = project / 'audio' / 'ep.timing.json'
            cues = json.loads(timing.read_text())
            self.assertEqual(len(plan['units']), 3)
            self.assertEqual([cue['text'] for cue in cues], [unit['text'] for unit in plan['units']])
            self.assertTrue(all(cue['timing_source'] == 'samples' for cue in cues))
            before = (project / 'audio' / 'ep.mp3').read_bytes(), timing.read_bytes(), timing.stat().st_mtime_ns
            self.assertIn('命中缓存', voice().stdout)
            self.assertEqual(before, ((project / 'audio' / 'ep.mp3').read_bytes(), timing.read_bytes(), timing.stat().st_mtime_ns))
            self.assertEqual(len((project / '.synth-calls').read_text().splitlines()), 3)

            # 缺少内容验收时不能命中整条配音缓存，但已合格原声可以继续复用。
            quality = project / 'audio' / 'ep.mp3.quality.json'
            quality.unlink()
            self.assertNotIn('命中缓存,跳过合成', voice().stdout)
            self.assertEqual(len((project / '.synth-calls').read_text().splitlines()), 3)
            report = json.loads(quality.read_text())
            report['units'][0]['status'] = 'review'
            quality.write_text(json.dumps(report))
            result = run_glm(['subtitle'], project)
            self.assertEqual(result.returncode, 1)
            self.assertIn('内容缺少有效验收', result.stdout + result.stderr)
            voice()

            config.write_text(config.read_text().replace('clause_gap: 0.3', 'clause_gap: 0.45'))
            voice()
            self.assertEqual(len((project / '.synth-calls').read_text().splitlines()), 3)
            changed = json.loads(timing.read_text())
            self.assertAlmostEqual(changed[1]['start'] - changed[0]['end'], 0.45 / 0.85, places=4)
            english = [{'zh': '那几行字删掉了', 'en': 'Those lines were deleted'},
                       {'zh': '饭桌上的那句话', 'en': 'The remark at the table'},
                       {'zh': '却还留在你心里', 'en': 'Still stays in your heart'}]
            (project / 'subtitles' / 'ep.en.json').write_text(json.dumps(english, ensure_ascii=False))
            result = run_glm(['subtitle'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            subtiming = project / 'subtitles' / 'ep.timing.json'
            subtitles = json.loads(subtiming.read_text())
            self.assertEqual(len(subtitles), 3)
            self.assertEqual([(cue['start'], cue['end'], cue['unit_id']) for cue in subtitles],
                             [(cue['start'], cue['end'], cue['unit_id']) for cue in changed])
            previous_subtitle = subtiming.read_bytes()
            config.write_text(config.read_text().replace('clause_gap: 0.45', 'clause_gap: 0.2'))
            result = run_glm(['subtitle'], project)
            self.assertEqual(result.returncode, 1)
            self.assertIn('当前文稿或节奏配置不一致', result.stdout + result.stderr)
            self.assertEqual(subtiming.read_bytes(), previous_subtitle)


if __name__ == '__main__':
    unittest.main()
