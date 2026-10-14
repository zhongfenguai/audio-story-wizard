"""身份变化必须使原声缓存失效，存量迁移需要完整身份和参数证据。"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import voicestudio_tts as vt
from test_speech_plan import audio


class TestVoiceIdentity(unittest.TestCase):
    def test_modified_audio_is_not_a_cache_hit(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2., seed=3,
                                   num_step=32, generation_context={'revision': 'one'})
            raw = root / 'raw.wav'; raw.write_bytes(audio(0.8))
            key = vt.cache_key('完整短句。', args, namespace='semantic-unit-v1-trim2')
            vt.cache_put(temp, key, raw, 0.8, '完整短句。', args)
            (root / (key + '.wav')).write_bytes(audio(1.2))
            self.assertIsNone(vt.cache_get(temp, key, str(root / 'copy.wav')))
            self.assertFalse((root / 'copy.wav').exists())

    def test_reference_or_model_change_cannot_reuse_the_previous_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2., seed=3,
                num_step=32, generation_context={'engine': 'fixture', 'revision': 'one',
                                               'reference_sha256': 'reference-one'})
            raw = root / 'raw.wav'
            raw.write_bytes(audio(0.8))
            key = vt.cache_key('完整短句。', args, namespace='semantic-unit-v1-trim2')
            vt.cache_put(temp, key, raw, 0.8, '完整短句。', args)
            self.assertIsNotNone(vt.unit_cache_path('完整短句。', args, temp))
            for field, changed in [('reference_sha256', 'reference-two'), ('revision', 'two')]:
                other = SimpleNamespace(**{**vars(args),
                    'generation_context': {**args.generation_context, field: changed}})
                self.assertIsNone(vt.unit_cache_path('完整短句。', other, temp))

    def test_legacy_audio_requires_verified_identity_and_exact_parameters(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2., seed=3,
                num_step=32, generation_context=None)
            raw = root / 'raw.wav'; raw.write_bytes(audio(0.8))
            key = vt.cache_key('完整短句。', args, namespace='semantic-unit-v1-trim2')
            vt.cache_put(temp, key, raw, 0.8, '完整短句。', args)
            args.generation_context = {'engine': 'fixture', 'revision': 'one'}
            self.assertIsNone(vt.unit_cache_path('完整短句。', args, temp))
            (root / 'legacy-context.json').write_text(json.dumps({'fixture': args.generation_context}))
            self.assertEqual(vt.unit_cache_path('完整短句。', args, temp)[0], key)
            meta = root / (key + '.json'); data = json.loads(meta.read_text())
            data['params']['speed'] = 1.0; meta.write_text(json.dumps(data))
            self.assertIsNone(vt.unit_cache_path('完整短句。', args, temp))


if __name__ == '__main__':
    unittest.main()
