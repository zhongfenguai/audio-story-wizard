"""隔离合成后端验证生产命令的计划、缓存和字幕契约。"""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_cli_production import GLM, ROOT, make_project, run_glm
from tts_fixture import install_tts_fixture


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('node'), '需要 ffmpeg 和 node')
class TestSpeechPlanCLI(unittest.TestCase):
    def test_legacy_config_enters_plan_and_downstream_rejects_stale_timing(self):
        with tempfile.TemporaryDirectory() as temp:
            project = make_project(temp)
            config = project / 'episode.yaml'
            config.write_text(config.read_text().replace('mode: semantic', 'mode: group')
                              .replace('profile_id: a7d55d25', 'profile_id: fixture-speech-plan'))
            (project / 'SCRIPT.md').write_text('## 旁白\n\n### 节拍 1\n那几行字删掉了，饭桌上的那句话，却还留在你心里。你以为时间会带走一切，可它只教会你沉默，那些没说出口的话，最后都变成了深夜里的一声叹息。\n')
            for stage in ['BRIEF', 'SCRIPT']:
                for args in [['advance', '--to', stage],
                             ['advance', '--to', stage, '--closing-status', '已确认']]:
                    result = run_glm(args, project)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            env = install_tts_fixture(temp)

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

            config.write_text(config.read_text().replace('clause_gap: 0.18', 'clause_gap: 0.45'))
            voice()
            self.assertEqual(len((project / '.synth-calls').read_text().splitlines()), 3)
            changed = json.loads(timing.read_text())
            self.assertAlmostEqual(changed[2]['start'] - changed[1]['end'], 0.45 / 0.85, places=4)
            english = [{'zh': '那几行字删掉了，饭桌上的那句话，却还留在你心里。', 'en': 'Those lines were deleted, but the remark at the table still stays in your heart.'},
                       {'zh': '你以为时间会带走一切，可它只教会你沉默，那些没说出口的话，', 'en': 'You thought time would take everything away, but it only taught you silence. The unspoken words,'},
                       {'zh': '最后都变成了深夜里的一声叹息。', 'en': 'In the end, they all became a sigh in the deep night.'}]
            (project / 'subtitles' / 'ep.en.json').write_text(json.dumps(english, ensure_ascii=False))
            result = run_glm(['subtitle'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            subtiming = project / 'subtitles' / 'ep.timing.json'
            subtitles = json.loads(subtiming.read_text())
            self.assertGreater(len(subtitles), 0)
            # subtitle 会在 unit 内按标点进一步拆分，验证每条字幕的 unit_id 和时间范围与配音一致
            voice_by_id = {cue['unit_id']: cue for cue in changed}
            for sub in subtitles:
                vc = voice_by_id[sub['unit_id']]
                self.assertGreaterEqual(sub['start'], vc['start'] - 0.01)
                self.assertLessEqual(sub['end'], vc['end'] + 0.01)
            previous_subtitle = subtiming.read_bytes()
            audit_script = ROOT / 'scripts/audit_voice_acceptance.py'
            audit = subprocess.run([sys.executable, str(audit_script), temp],
                                   capture_output=True, text=True, check=True)
            self.assertIn('全部最新', audit.stdout)
            # 同一语义计划下改变生成和后处理参数，必须阻止旧配音进入字幕。
            baseline = config.read_text()
            clips = project / 'visual/clips'
            clips.mkdir(parents=True, exist_ok=True)
            (clips / 'fixture.mp4').write_bytes(b'not probed before the voice gate')
            for args in [['advance', '--to', 'VISUAL'],
                         ['advance', '--to', 'VISUAL', '--closing-status', '已确认']]:
                result = run_glm(args, project)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            for before, after in [('speed: 0.9', 'speed: 1.2'),
                                  ('profile_id: fixture-speech-plan', 'profile_id: another-fixture'),
                                  ('pause_threshold: 0.45', 'pause_threshold: 0.2'),
                                  ('seed: 3', 'seed: 4'), ('guidance: 2', 'guidance: 3'),
                                  ('num_step: 32', 'num_step: 48'),
                                  ('engine: voicestudio', 'engine: edge')]:
                config.write_text(baseline.replace(before, after))
                result = run_glm(['subtitle'], project)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn('配音生成配置或处理判据已变化', result.stdout + result.stderr)
                self.assertEqual(subtiming.read_bytes(), previous_subtitle)
                assembled = run_glm(['assemble'], project)
                self.assertEqual(assembled.returncode, 1, assembled.stdout + assembled.stderr)
                self.assertIn('配音生成配置或处理判据已变化', assembled.stdout + assembled.stderr)
                self.assertFalse((project / 'renders/preview.pending.mp4').exists())
            config.write_text(baseline.replace('clause_gap: 0.45', 'clause_gap: 0.2'))
            result = run_glm(['subtitle'], project)
            self.assertEqual(result.returncode, 1)
            self.assertIn('当前文稿或节奏配置不一致', result.stdout + result.stderr)
            self.assertEqual(subtiming.read_bytes(), previous_subtitle)
            audit = subprocess.run([sys.executable, str(audit_script), temp],
                                   capture_output=True, text=True, check=True)
            self.assertIn('过期分集', audit.stdout)


if __name__ == '__main__':
    unittest.main()
