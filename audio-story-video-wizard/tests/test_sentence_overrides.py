"""局部节奏覆盖的匹配、停顿保护和真实音频装配验证。"""
import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import regulate_pauses as rp
import voicestudio_tts as vt


class TestSentenceOverrides(unittest.TestCase):
    def test_unique_match_and_validation(self):
        sentences = ['示例第一句。', '示例第二句。']
        result = vt.resolve_sentence_overrides(sentences, [
            {'text': '示例 第一 句。', 'preserve_pauses': True},
            {'text': sentences[1], 'pace': 0.9},
        ])
        self.assertTrue(result[0]['preserve_pauses'])
        self.assertEqual(result[1]['pace'], 0.9)
        for rules in [None, [{}], [{'text': '不存在。'}],
                      [{'text': sentences[0]}, {'text': sentences[0]}],
                      [{'text': sentences[0], 'pace': float('nan')}],
                      [{'text': sentences[0], 'pace': True}],
                      [{'text': sentences[0], 'pace': 0.1}],
                      [{'text': sentences[0], 'preserve_pauses': 'true'}],
                      [{'text': sentences[0], 'unknown': 1}]]:
            with self.subTest(rules=rules), self.assertRaises(ValueError):
                vt.resolve_sentence_overrides(sentences, rules)
        with self.assertRaisesRegex(ValueError, '匹配 2 处'):
            vt.resolve_sentence_overrides([sentences[0]] * 2, [{'text': sentences[0]}])

    def test_protected_pause_keeps_samples_and_other_pause_is_shortened(self):
        sr = 24000
        tone = (np.sin(np.arange(sr // 4) * 2 * np.pi * 220 / sr) * 12000).astype('<i2')
        silence = np.zeros(int(sr * 0.6), dtype='<i2')
        data = np.concatenate([tone, silence, tone, silence, tone]).tobytes()
        fixed, changes = rp.regulate_pcm_bytes(data, sr, 0.5, 0.3,
                                               protected_ranges=[(0, 1.0)])
        self.assertEqual(len(changes), 1)
        self.assertGreater(changes[0]['at_s'], 1.0)
        self.assertEqual(fixed[:int(sr * 1.0) * 2], data[:int(sr * 1.0) * 2])
        self.assertAlmostEqual((len(data) - len(fixed)) / (2 * sr), 0.3, delta=0.03)

    @unittest.skipUnless(shutil.which('ffmpeg'), '需要 ffmpeg')
    def test_cached_group_assembly_updates_only_selected_cues(self):
        sr = 24000
        tone = (np.sin(np.arange(sr // 4) * 2 * np.pi * 220 / sr) * 12000).astype('<i2')
        data = np.concatenate([tone, np.zeros(int(sr * 0.6), dtype='<i2'), tone]).tobytes()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'raw.wav'
            with wave.open(str(source), 'wb') as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(sr)
                w.writeframes(data)
            sentences = ['「示例第一句。', '」示例第二句。', '「示例第三句。']

            def cached(_directory, _key, dst):
                shutil.copyfile(source, dst)
                return 1.1

            def assemble(name, rules):
                args = ['voicestudio_tts.py', '--text', ''.join(sentences),
                        '-o', str(root / f'{name}.mp3'), '--srt', str(root / f'{name}.srt'),
                        '--timing', str(root / f'{name}.json'), '--pause-threshold', '0.5',
                        '--pause-target', '0.3', '--sentence-overrides', json.dumps(rules)]
                with mock.patch.object(sys, 'argv', args), \
                        mock.patch.object(vt, 'health', return_value={'version': 'test', 'device': 'test'}), \
                        mock.patch.object(vt, 'check_budget'), \
                        mock.patch.object(vt, 'cache_get', side_effect=cached), \
                        mock.patch.object(vt, 'synth', side_effect=AssertionError('缓存装配不应调用合成')), \
                        mock.patch.object(vt.tempfile, 'mkdtemp', return_value=directory), \
                        contextlib.redirect_stdout(io.StringIO()):
                    vt.main()
                return json.loads((root / f'{name}.json').read_text())

            baseline = assemble('before', [])
            rules = [{'text': sentences[0], 'preserve_pauses': True},
                     {'text': sentences[1], 'pace': 0.9}]
            changed = assemble('after', rules)
            repeated = assemble('again', rules)
            self.assertEqual(changed, repeated)
            self.assertEqual(source.read_bytes()[-len(data):], data)
            durations = lambda cues: [c['end'] - c['start'] for c in cues]
            before, after = durations(baseline), durations(changed)
            self.assertAlmostEqual(after[0] - before[0], 0.3, delta=0.03)
            self.assertGreater(after[1], before[1] * 1.05)
            self.assertAlmostEqual(after[2], before[2], places=3)
            self.assertGreater(changed[2]['start'], baseline[2]['start'])
            self.assertEqual([c['text'] for c in changed], sentences)


if __name__ == '__main__':
    unittest.main()
