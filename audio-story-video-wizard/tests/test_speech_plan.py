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


def audio_with_gap(lead, gap, tail):
    """[浊音 lead][静音 gap][浊音 tail] —— 词组中段硬断的最小复现(文本无标点)。"""
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as target:
        target.setnchannels(1); target.setsampwidth(2); target.setframerate(24000)
        for frames in (array.array('h', [int(12000 * math.sin(2 * math.pi * 220 * i / 24000))
                                         for i in range(round(lead * 24000))]),
                       array.array('h', [0] * round(gap * 24000)),
                       array.array('h', [int(12000 * math.sin(2 * math.pi * 220 * i / 24000))
                                         for i in range(round(tail * 24000))])):
            target.writeframes(frames.tobytes())
    return buffer.getvalue()


@unittest.skipUnless(shutil.which('ffmpeg'), '需要 ffmpeg')
class TestSpeechPlan(unittest.TestCase):
    def test_prefers_break_free_candidate_when_content_passes(self):
        """🔴 2026-10-31(ep041)起候选按「内容通过且无硬断」优先:seed 3 有词组内硬断
        挂起,seed 4 干净 → 必须取 seed 4,不能因为内容过了就止步。"""
        import regulate_pauses as rp
        with tempfile.TemporaryDirectory() as temp:
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2, seed=3,
                num_step=32, out='unused.mp3', srt=None, timing=None,
                pause_threshold=0.45, pause_target=0.3, quality_reports={})
            flagged = audio_with_gap(0.25, 0.12, 0.25)
            clean = audio(0.6)
            text = '五个字的句子啊。'
            with mock.patch.object(vt, 'synth', side_effect=[flagged, clean]) as synth:
                wav, cached, seed = vt.obtain_unit_wav(text, 'u1', args, 'ffmpeg', temp, None, pace=1.0)
            self.assertEqual(seed, 4)
            self.assertFalse(cached)
            self.assertEqual([c.args[0] for c in synth.call_args_list], [text, text])
            with wave.open(wav) as w:
                pcm, sr = w.readframes(w.getnframes()), w.getframerate()
            self.assertEqual(rp.scan_hard_breaks(pcm, sr, text=text), [])

    def test_all_flagged_candidates_fall_back_to_the_lightest_with_report(self):
        """三个候选都有硬断:取断点最轻的(不阻塞装配),断点写入质量报告供听审与机检。"""
        import regulate_pauses as rp
        with tempfile.TemporaryDirectory() as temp:
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2, seed=3,
                num_step=32, out='unused.mp3', srt=None, timing=None,
                pause_threshold=0.45, pause_target=0.3, quality_reports={})
            flagged = audio_with_gap(0.25, 0.12, 0.25)
            text = '五个字的句子啊。'
            with mock.patch.object(vt, 'synth', side_effect=[flagged, flagged, flagged]):
                wav, cached, seed = vt.obtain_unit_wav(text, 'u1', args, 'ffmpeg', temp, None, pace=1.0)
            self.assertEqual(seed, 3)
            breaks = args.quality_reports['u1']['prosody_breaks']
            self.assertEqual([round(b['at_s'], 2) for b in breaks], [0.25])
            self.assertEqual(breaks[0]['band'], 'no-punct',
                             '五个字的句子啊。无标点 → 走 no-punct 带才触发换 take')

    def test_fallback_picks_the_lightest_by_longest_break(self):
        """同断点数的候选之间,取**最长断更短**的那个(2026-10-31 修:符号写反曾取最重的)。"""
        with tempfile.TemporaryDirectory() as temp:
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2, seed=3,
                num_step=32, out='unused.mp3', srt=None, timing=None,
                pause_threshold=0.45, pause_target=0.3, quality_reports={})
            heavy = audio_with_gap(0.25, 0.20, 0.25)   # 0.20s 断
            light = audio_with_gap(0.25, 0.08, 0.25)   # 0.08s 断,更轻
            text = '五个字的句子啊。'
            # seed3 是重断版,seed4 是轻断版,seed5 也是轻断版 → 回退取断更短的 seed4
            with mock.patch.object(vt, 'synth', side_effect=[heavy, light, light]):
                wav, cached, seed = vt.obtain_unit_wav(text, 'u1', args, 'ffmpeg', temp, None, pace=1.0)
            self.assertEqual(seed, 4)
            import regulate_pauses as rp
            with wave.open(wav) as w:
                pcm, sr = w.readframes(w.getnframes()), w.getframerate()
            breaks = rp.scan_hard_breaks(pcm, sr, text=text, edge_margin_s=0.0)
            self.assertEqual(max(b['dur_s'] for b in breaks), 0.08,
                             '回退取的应是最长断 0.08s 的轻断版,而不是 0.20s 的重断版')
            with wave.open(wav) as w:
                pcm, sr = w.readframes(w.getnframes()), w.getframerate()
            self.assertEqual(rp.scan_hard_breaks(pcm, sr, text=text), breaks)

    def test_local_model_controls_do_not_leak_into_the_following_unit(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2., seed=3,
                num_step=32, out=str(root / 'out.mp3'), srt=None, timing=None, pause_threshold=0)
            units = [{'id': f'u{i+1}', 'sentence_id': 's1', 'text': text,
                'boundary': 'start' if i == 0 else 'sentence', 'pause_before_s': 0,
                'pace': 1, 'preserve_pauses': False}
                for i, text in enumerate(['特殊词句。', '普通词句。'])]
            units[0].update(synth_guidance=4, synth_num_step=64)
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth:
                vt.synthesize_speech_plan({'hash': 'fixture', 'pace': 1, 'units': units},
                                          args, 'ffmpeg', temp, str(root / 'cache'))
                self.assertEqual([(c.args[3], c.args[5]) for c in synth.call_args_list], [(4, 64), (2., 32)])
            self.assertEqual((args.guidance, args.num_step), (2., 32))

    def test_controlled_duration_reaches_model_and_cannot_reuse_default_duration_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='fixture', speed=0.9, guidance=2., seed=3,
                num_step=32, out=str(root / 'out.mp3'), srt=None, timing=None, pause_threshold=0)
            cache = str(root / 'cache')
            plan = {'hash': 'fixture', 'pace': 1, 'units': [{'id': 'u1', 'sentence_id': 's1',
                'text': '完整单元。', 'boundary': 'start', 'pause_before_s': 0, 'pace': 1,
                'preserve_pauses': False, 'synth_duration_s': 1.2}]}
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth:
                vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, cache)
                self.assertEqual(synth.call_args.kwargs['duration'], 1.2)
            with mock.patch.object(vt, 'synth', side_effect=AssertionError('应复用相同时长缓存')):
                vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, cache)
            plan['units'][0]['synth_duration_s'] = 1.5
            with mock.patch.object(vt, 'synth', return_value=audio(1.0)) as synth:
                vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, cache)
                self.assertEqual(synth.call_args.kwargs['duration'], 1.5)

    def test_pronunciation_plan_keeps_display_text_and_rejects_content_rewrites(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            plan = {'version': 1, 'strategy': 'semantic-units', 'source_text': '一抔净土。',
                'hash': 'fixture', 'pace': 1, 'units': [{'id': 'u1', 'sentence_id': 's1',
                'text': '一抔净土。', 'tts_text': '一póu净土。',
                'pronunciations': [{'from': '抔', 'to': 'póu'}], 'boundary': 'start',
                'pause_before_s': 0, 'pace': 1, 'preserve_pauses': False}]}
            path = root / 'plan.json'; path.write_text(json.dumps(plan))
            try:
                import pypinyin
            except ImportError:
                self.skipTest('需要读音比较依赖')
            self.assertEqual(vt.load_speech_plan(path, '一抔净土。')['units'][0]['text'], '一抔净土。')
            plan['units'][0]['pronunciations'][0]['to'] = '新词'
            plan['units'][0]['tts_text'] = '一新词净土。'
            path.write_text(json.dumps(plan))
            with self.assertRaisesRegex(ValueError, '不能改写原文'):
                vt.load_speech_plan(path, '一抔净土。')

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

    def test_ideographic_zero_is_spoken_as_ling_while_subtitle_keeps_the_source(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2, seed=3, num_step=32,
                                   pause_threshold=0, out=str(root / 'out.mp3'),
                                   srt=str(root / 'out.srt'), timing=str(root / 'out.json'))
            plan = {'hash': 'hash', 'pace': 1, 'units': [{'id': 'u1', 'sentence_id': 's1',
                'text': '二〇〇八年，', 'boundary': 'start', 'pause_before_s': 0,
                'pace': 1, 'preserve_pauses': False}]}
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth:
                vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, str(root / 'cache'))
            self.assertEqual(synth.call_args.args[0], '二零零八年。')
            cue = json.loads(Path(args.timing).read_text())[0]
            self.assertEqual(cue['text'], '二〇〇八年，')

    def test_registered_bad_take_skips_cache_and_uses_the_next_seed(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            cache = root / 'cache'
            cache.mkdir()
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2.0, seed=3,
                                   num_step=32, out=str(root / 'out.mp3'))
            text = '梭罗的小屋。'
            bad = SimpleNamespace(**vars(args))
            key = vt.cache_key(text, bad, namespace='semantic-unit-v1-trim2')
            (cache / 'rejected-takes.json').write_text(json.dumps({'takes': [{
                'key': key, 'text': text, 'seed': 3, 'reason': '原声读错'}]}), encoding='utf-8')
            (cache / f'{key}.wav').write_bytes(audio(0.4))
            (cache / f'{key}.json').write_text(json.dumps({'dur': 0.4, 'text': text}), encoding='utf-8')
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth:
                _, hit, seed = vt.obtain_unit_wav(text, 'u2', args, 'ffmpeg', temp, str(cache))
            self.assertFalse(hit)
            self.assertEqual(seed, 4)
            self.assertEqual(synth.call_args.args[4], 4)
            self.assertEqual((cache / f'{key}.wav').read_bytes()[:4], b'RIFF')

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
