"""语义单元合成的真实 PCM 装配、时间轴和缓存验证。"""
import array
import io
import json
import math
import shutil
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import voicestudio_tts as vt


def audio(seconds):
    buffer = io.BytesIO()
    samples = array.array('h', [int(12000 * math.sin(2 * math.pi * 220 * index / 24000))
                                for index in range(round(seconds * 24000))])
    with wave.open(buffer, 'wb') as target:
        target.setnchannels(1); target.setsampwidth(2); target.setframerate(24000)
        target.writeframes(samples.tobytes())
    return buffer.getvalue()


@unittest.skipUnless(shutil.which('ffmpeg'), '需要 ffmpeg')
class TestSpeechPlan(unittest.TestCase):
    def test_rejected_unit_changes_seed_and_reuses_the_selected_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2, seed=3,
                                   num_step=32, out=str(root / 'out.mp3'))
            good = vt.trim_edges
            attempts = []

            def trim(ff, raw, wav):
                attempts.append(raw)
                if len(attempts) == 1:
                    raise RuntimeError('疑似前导短声；原声保留在临时目录')
                return good(ff, raw, wav)

            with (mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth,
                  mock.patch.object(vt, 'trim_edges', side_effect=trim)):
                _, hit, seed = vt.obtain_unit_wav('完整短句。', 'u1', args, 'ffmpeg', temp, str(root / 'cache'))
                self.assertFalse(hit)
                self.assertEqual(seed, 4)
                self.assertEqual([call.args[4] for call in synth.call_args_list], [3, 4])
            self.assertTrue(Path(args.out + '.u1.seed3.rejected.wav').exists())
            with mock.patch.object(vt, 'synth', side_effect=AssertionError('应复用合格候选')):
                _, hit, seed = vt.obtain_unit_wav('完整短句。', 'u1', args, 'ffmpeg', temp, str(root / 'cache'))
                self.assertTrue(hit)
                self.assertEqual(seed, 4)

    def test_failed_take_is_retained_and_previous_delivery_is_untouched(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2, seed=6, num_step=32,
                                   pause_threshold=0, out=str(root / 'out.mp3'), srt=None, timing=None)
            Path(args.out).write_bytes(b'previous-delivery')
            plan = {'hash': 'hash', 'pace': 1, 'units': [{'id': 'u1', 'sentence_id': 's1',
                'text': '完整短句。', 'boundary': 'start', 'pause_before_s': 0,
                'pace': 1, 'preserve_pauses': False}]}
            with (mock.patch.object(vt, 'synth', return_value=audio(0.8)),
                  mock.patch.object(vt, 'trim_edges', side_effect=RuntimeError('疑似前导短声；原声保留在临时目录'))):
                with self.assertRaisesRegex(RuntimeError, 'u1.*rejected.wav'):
                    vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, None)
            self.assertEqual(Path(args.out).read_bytes(), b'previous-delivery')
            self.assertTrue(Path(args.out + '.u1.rejected.wav').exists())

    def test_samples_and_protected_gaps_survive_pace_and_cache_reuse(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            cache = root / 'cache'
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2, seed=6, num_step=32,
                                   pause_threshold=0.5, pause_target=0.3, out=str(root / 'out.mp3'),
                                   srt=str(root / 'out.srt'), timing=str(root / 'out.json'))
            units = [{'id': 'u1', 'sentence_id': 's1', 'text': '前一个短句，',
                      'boundary': 'start', 'pause_before_s': 0, 'pace': 1, 'preserve_pauses': False},
                     {'id': 'u2', 'sentence_id': 's1', 'text': '后一个短句。',
                      'boundary': 'clause', 'pause_before_s': 0.3, 'pace': 0.5, 'preserve_pauses': True}]
            plan = {'version': 1, 'strategy': 'semantic-units', 'source_text': '前一个短句，后一个短句。',
                    'hash': 'test-hash', 'pace': 0.85, 'units': units}
            with (mock.patch.object(vt, 'synth', side_effect=[audio(0.8), audio(1.2)]) as synth,
                  mock.patch.object(vt, 'split_whole', side_effect=AssertionError('不得估算句界'))):
                vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, str(cache))
                self.assertEqual([call.args[0] for call in synth.call_args_list], ['前一个短句。', '后一个短句。'])
            cues = json.loads(Path(args.timing).read_text())
            self.assertAlmostEqual(cues[1]['start'] - cues[0]['end'], 0.3 / 0.85, places=4)
            self.assertGreater(cues[1]['end'] - cues[1]['start'], 2.5)
            self.assertEqual(cues[0]['timing_source'], 'samples')
            self.assertTrue(cues[1]['preserve_pauses'])
            first = Path(args.out).read_bytes()
            with mock.patch.object(vt, 'synth', side_effect=AssertionError('应复用缓存')):
                vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, str(cache))
            self.assertEqual(Path(args.out).read_bytes(), first)
            self.assertEqual(json.loads(Path(args.timing).read_text()), cues)

    def test_invalid_plan_is_rejected_before_audio_generation(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'plan.json'
            base = {'version': 1, 'strategy': 'semantic-units', 'source_text': '完整短句。',
                    'hash': 'hash', 'pace': 1, 'units': [{'id': 'u1', 'sentence_id': 's1',
                        'text': '完整短句。', 'boundary': 'start', 'pause_before_s': 0,
                        'pace': 1, 'preserve_pauses': False}]}
            path.write_text(json.dumps(base))
            self.assertEqual(vt.load_speech_plan(path, '完整 短句。'), base)
            for field, value in [('text', '缺字。'), ('pace', True), ('pause_before_s', -1)]:
                changed = json.loads(json.dumps(base))
                changed['units'][0][field] = value
                path.write_text(json.dumps(changed))
                with self.subTest(field=field), self.assertRaises(ValueError):
                    vt.load_speech_plan(path, '完整短句。')


if __name__ == '__main__':
    unittest.main()
