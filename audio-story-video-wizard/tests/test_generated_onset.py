"""验证前导异常在裁剪和缓存复用前被拦住，正常弱起音素保持原样。"""
import array
import importlib.util
import json
import math
import shutil
import sys
import tempfile
import unittest
import wave
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / 'scripts' / 'voicestudio_tts.py'
sys.path.insert(0, str(SCRIPT.parent))
spec = importlib.util.spec_from_file_location('onset_tts', SCRIPT)
vt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vt)


@unittest.skipUnless(shutil.which('ffmpeg'), '需要 ffmpeg')
class TestGeneratedOnset(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def wav(self, name, segments):
        sr = 24000
        samples = array.array('h')
        for seconds, amplitude in segments:
            samples.extend(int(amplitude * math.sin(2 * math.pi * 220 * i / sr))
                           for i in range(round(seconds * sr)))
        path = self.root / name
        with wave.open(str(path), 'wb') as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(sr)
            out.writeframes(samples.tobytes())
        return path

    def test_rejects_isolated_short_sound_before_trim(self):
        src = self.wav('raw.wav', [(0.11, 0), (0.09, 1800), (0.28, 0), (0.6, 10000)])
        before = src.read_bytes()
        dst = self.root / 'trimmed.wav'
        with self.assertRaisesRegex(RuntimeError, '疑似前导短声.*换 seed'):
            vt.trim_edges('ffmpeg', str(src), str(dst))
        self.assertEqual(src.read_bytes(), before)
        self.assertFalse(dst.exists())

    def test_rejects_existing_bad_cache_without_copying_it(self):
        src = self.wav('take.wav', [(0.09, 1800), (0.28, 0), (0.6, 10000)])
        (self.root / 'take.json').write_text(json.dumps({'dur': 0.97}))
        dst = self.root / 'copied.wav'
        with self.assertRaisesRegex(RuntimeError, '疑似前导短声'):
            vt.cache_get(str(self.root), 'take', str(dst))
        self.assertTrue(src.exists())
        self.assertFalse(dst.exists())

    def test_keeps_weak_onset_adjacent_to_speech(self):
        for gap in (0, 0.04, 0.12):
            with self.subTest(gap=gap):
                src = self.wav('weak.wav', [(0.1, 0), (0.09, 1800), (gap, 0), (0.6, 10000)])
                vt.validate_onset('ffmpeg', str(src))

    def test_keeps_normal_opening_and_sentence_pause(self):
        src = self.wav('normal.wav', [(0.9, 0), (0.5, 10000), (0.3, 0), (0.6, 10000)])
        dst = self.root / 'trimmed.wav'
        vt.trim_edges('ffmpeg', str(src), str(dst))
        self.assertTrue(dst.exists())

    def test_normal_cached_take_is_copied_unchanged(self):
        src = self.wav('take.wav', [(0.5, 10000), (0.3, 0), (0.6, 10000)])
        (self.root / 'take.json').write_text(json.dumps({'dur': 1.4}))
        dst = self.root / 'copied.wav'
        self.assertEqual(vt.cache_get(str(self.root), 'take', str(dst)), 1.4)
        self.assertEqual(src.read_bytes(), dst.read_bytes())


if __name__ == '__main__':
    unittest.main()
