"""单元间冷却只在两次合成之间等待，且原样转交 voicestudio_tts 的参数。"""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import voice_cooldown as vc
import voicestudio_tts as vt


class TestVoiceCooldown(unittest.TestCase):
    def test_sleeps_only_between_synth_calls(self):
        events = []
        synth = vc.with_cooldown(lambda text, **kw: events.append(('synth', text)) or b'wav',
                                 12, sleep=lambda s: events.append(('sleep', s)))
        self.assertEqual(synth('一', seed=3), b'wav')
        synth('二')
        synth('三')
        self.assertEqual(events, [('synth', '一'), ('sleep', 12), ('synth', '二'),
                                  ('sleep', 12), ('synth', '三')])

    def test_zero_never_sleeps(self):
        sleeps = []
        synth = vc.with_cooldown(lambda text: text, 0, sleep=sleeps.append)
        synth('一'); synth('二')
        self.assertEqual(sleeps, [])

    def test_main_patches_synth_and_forwards_args(self):
        original = vt.synth
        seen = {}

        def fake_main():
            seen['argv'] = list(sys.argv)
            seen['patched'] = vt.synth is not original
        try:
            with mock.patch.object(vt, 'main', fake_main), \
                 mock.patch.object(sys, 'argv', ['voice_cooldown.py', '15', '--speech-plan', 'p.json', '-o', 'a.mp3']):
                vc.main()
        finally:
            vt.synth = original
        self.assertTrue(seen['patched'])
        self.assertEqual(seen['argv'], [vt.__file__, '--speech-plan', 'p.json', '-o', 'a.mp3'])


if __name__ == '__main__':
    unittest.main()
