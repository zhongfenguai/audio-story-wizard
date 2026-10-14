"""配音内容门控回归：错声拦截、缓存指纹和失败时保护已有交付。"""
import importlib.util
import io
import json
import shutil
import sys
import tempfile
import unittest
import queue
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
from voice_content import ContentChecker, compare_texts, file_hash
import voicestudio_tts as vt
from test_speech_plan import audio


@unittest.skipUnless(importlib.util.find_spec('pypinyin') and importlib.util.find_spec('cn2an'),
                     '需要 requirements-voice-check.txt 中的依赖')
class TestContentComparison(unittest.TestCase):
    def test_independent_observation_cannot_be_reused_after_audio_changes(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.secondary_signature, checker.secondary = 'fixture', None
        checker.worker_python, checker.secondary_root = sys.executable, Path('/fixture')
        with tempfile.TemporaryDirectory() as temp:
            wav = Path(temp) / 'unit.wav'; wav.write_bytes(audio(0.8))
            previous = {'wav_sha256': file_hash(wav), 'secondary_signature': 'fixture',
                        'secondary_transcript': {'text': '完整短句'}}
            wav.write_bytes(audio(1.2))
            process = mock.Mock()
            process.stdin = io.StringIO()
            process.stdout = io.StringIO(json.dumps({'text': '不同内容'}) + '\n')
            with mock.patch('voice_content.subprocess.Popen', return_value=process) as launch:
                report = checker.secondary_check(wav, '完整短句', previous)
                launch.assert_called_once()
                self.assertNotEqual(report['secondary_comparison']['status'], 'pass')

    def test_independent_asr_can_resolve_substitution_but_cannot_mask_extra_syllables(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.policy, checker.asr_signature = 'independent', 'one'
        confidence = {'avg_logprob': -0.1, 'no_speech_prob': 0.01}
        with tempfile.TemporaryDirectory() as temp:
            wav = Path(temp) / 'unit.wav'; wav.write_bytes(audio(0.8))
            transcript = {'text': '梭罗的椅子', 'segments': [confidence]}
            evidence = {'secondary_signature': 'fixture', 'secondary_transcript': transcript,
                'secondary_comparison': compare_texts('梭罗的椅子。', transcript['text'])}
            with (mock.patch.object(checker, 'transcribe',
                    return_value={'text': '搜罗的椅子', 'segments': [confidence]}),
                  mock.patch.object(checker, 'secondary_check', return_value=evidence) as secondary):
                self.assertEqual(checker.check(wav, '梭罗的椅子。', 'name', temp)['status'], 'pass')
                secondary.assert_called_once()
            with (mock.patch.object(checker, 'transcribe',
                    return_value={'text': '我不分不清海跟天', 'segments': [confidence]}),
                  mock.patch.object(checker, 'secondary_check', return_value=evidence) as secondary):
                self.assertNotEqual(checker.check(wav, '我分不清海跟天。', 'repeat', temp)['status'], 'pass')
                secondary.assert_not_called()

    def test_explicit_pronunciation_preserves_content_and_still_rejects_different_vowels(self):
        hints = [{'from': '哀乐', 'to': '哀、乐'}]
        self.assertEqual(compare_texts('哀、乐', '哀乐', hints)['status'], 'pass')
        self.assertNotEqual(compare_texts('哀、乐', '哀怨', hints)['status'], 'pass')
        hints = [{'from': '抔', 'to': 'póu'}]
        self.assertEqual(compare_texts('一póu净土', '一抔净土', hints)['status'], 'pass')
        self.assertNotEqual(compare_texts('一póu净土', '一部净土', hints)['status'], 'pass')
        hints = [{'from': '一抔净土', 'to': '一 pou 净土'}]
        self.assertEqual(compare_texts('一 pou 净土掩风流', '一抔净土掩风流', hints)['status'], 'pass')
        self.assertNotEqual(compare_texts('一 pou 净土掩风流', '一部净土掩风流', hints)['status'], 'pass')

    def test_rule_change_rejudges_an_observation_but_a_model_change_requires_new_asr(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.policy, checker.asr_signature = 'one', 'model-one'
        response = {'text': '完整句子', 'segments': [{'avg_logprob': -0.1, 'no_speech_prob': 0.01}]}
        with tempfile.TemporaryDirectory() as temp:
            wav = Path(temp) / 'unit.wav'; wav.write_bytes(audio(0.8))
            with mock.patch.object(checker, 'transcribe', return_value=response) as transcribe:
                checker.check(wav, '完整句子。', 'key', temp)
                checker.policy = 'two'
                self.assertEqual(checker.check(wav, '完整句子。', 'key', temp)['status'], 'pass')
                self.assertEqual(transcribe.call_count, 1)
                checker.policy, checker.asr_signature = 'three', 'model-two'
                checker.check(wav, '完整句子。', 'key', temp)
                self.assertEqual(transcribe.call_count, 2)
    def test_numbers_and_homophones_do_not_trigger_a_retry(self):
        for expected, heard in [('十七岁。', '17岁'), ('二〇〇四年。', '2004年'),
                                ('他看着窗外。', '她看着窗外'), ('第十七次。', '第17次'),
                                ('十七年后。', '17年后'), ('一年三百六十日。', '一年360日')]:
            with self.subTest(expected=expected):
                self.assertEqual(compare_texts(expected, heard)['status'], 'pass')

    def test_repetition_omission_and_distinct_vowels_are_detected(self):
        self.assertEqual(compare_texts('你才会听懂。', '你才会紧紧的会听懂')['status'], 'reject')
        self.assertEqual(compare_texts('你才会听懂。', '听懂')['status'], 'reject')
        self.assertEqual(compare_texts('船在河里走。', '离船在河里走')['status'], 'review')
        self.assertEqual(compare_texts('梭罗。', '搜罗')['status'], 'review')
        self.assertNotEqual(compare_texts('完整句子。', '')['status'], 'pass')

    def test_adverbial_de_does_not_hide_a_noun_pronunciation_error(self):
        self.assertEqual(compare_texts('深深地凝望。', '深深的凝望')['status'], 'pass')
        self.assertEqual(compare_texts('有意识地生活。', '有意识的生活')['status'], 'pass')
        self.assertNotEqual(compare_texts('土地。', '土的')['status'], 'pass')

    def test_context_must_match_all_syllables_and_remain_bound_to_neighbors(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.policy = 'context-policy'
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            wav, left = root / 'unit.wav', root / 'left.wav'
            wav.write_bytes(audio(0.8)); left.write_bytes(audio(1))
            checker.context = [(str(left), '前面一句。'), (None, '船到辰河。')]
            good = {'text': '前面一句船到辰河',
                    'segments': [{'avg_logprob': -0.1, 'no_speech_prob': 0.01}]}
            bad = {**good, 'text': '传道成河'}
            with mock.patch.object(checker, 'transcribe', side_effect=[bad, good]) as transcribe:
                report = checker.check(wav, '船到辰河。', 'key', temp)
                self.assertEqual(report['status'], 'pass')
                self.assertEqual(transcribe.call_count, 2)
            with mock.patch.object(checker, 'transcribe', side_effect=AssertionError('复用有效证据')):
                self.assertEqual(checker.check(wav, '船到辰河。', 'key', temp)['status'], 'pass')
            left.write_bytes(audio(1.2))
            with mock.patch.object(checker, 'transcribe', side_effect=[bad, bad]):
                self.assertNotEqual(checker.check(wav, '船到辰河。', 'key', temp)['status'], 'pass')

    def test_context_cannot_override_insertions_omissions_or_repeated_syllables(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.policy = 'strict-content-policy'
        checker.context = [(None, '船在河里走。')]
        with tempfile.TemporaryDirectory() as temp:
            wav = Path(temp) / 'unit.wav'
            wav.write_bytes(audio(0.8))
            for index, heard in enumerate(['离船在河里走', '船在河里', '船船在河里走走']):
                transcript = {'text': heard,
                    'segments': [{'avg_logprob': -0.1, 'no_speech_prob': 0.01}]}
                with mock.patch.object(checker, 'transcribe', return_value=transcript), \
                     mock.patch.object(checker, 'check_context', return_value={'comparison': {'status': 'pass'}}) as context:
                    self.assertNotEqual(checker.check(wav, '船在河里走。', str(index), temp)['status'], 'pass')
                    context.assert_not_called()

    def test_cached_audit_is_bound_to_audio_text_policy_and_confidence(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.policy = 'policy-one'
        response = {'text': '完整句子', 'segments': [{'avg_logprob': -0.1, 'no_speech_prob': 0.01}]}
        with tempfile.TemporaryDirectory() as temp:
            wav = Path(temp) / 'unit.wav'
            wav.write_bytes(audio(0.4))
            with mock.patch.object(checker, 'transcribe', return_value=response) as transcribe:
                self.assertEqual(checker.check(wav, '完整句子。', 'key', temp)['status'], 'pass')
                checker.check(wav, '完整句子。', 'key', temp)
                self.assertEqual(transcribe.call_count, 1)
                wav.write_bytes(audio(0.8))
                checker.check(wav, '完整句子。', 'key', temp)
                checker.policy = 'policy-two'
                checker.check(wav, '完整句子。', 'key', temp)
                checker.check(wav, '另一句子。', 'key', temp)
                self.assertEqual(transcribe.call_count, 4)
            response['segments'][0]['avg_logprob'] = -2
            with mock.patch.object(checker, 'transcribe', return_value=response):
                self.assertEqual(checker.check(wav, '完整句子。', 'other', temp)['status'], 'review')


@unittest.skipUnless(shutil.which('ffmpeg'), '需要 ffmpeg')
class TestContentGate(unittest.TestCase):
    def test_bad_cached_voice_retries_and_reuses_the_accepted_take(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            checker = mock.Mock()
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2.0, seed=3,
                                   num_step=32, out=str(root / 'out.mp3'),
                                   content_checker=checker, quality_reports={})
            cache = root / 'cache'
            raw = root / 'raw.wav'
            raw.write_bytes(audio(0.8))
            key = vt.cache_key('船在河里走。', args, namespace='semantic-unit-v1-trim2')
            vt.cache_put(str(cache), key, raw, 0.8, '船在河里走。', args)
            checker.check.side_effect = [{'status': 'review', 'heard': '离船在河里走'},
                                         {'status': 'pass', 'heard': '船在河里走'}]
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth:
                _, cached, seed = vt.obtain_unit_wav('船在河里走。', 'u1', args, 'ffmpeg', temp, str(cache))
            self.assertFalse(cached)
            self.assertEqual(seed, 4)
            self.assertEqual(synth.call_args.args[4], 4)
            self.assertTrue(Path(args.out + '.u1.seed3.content-review.wav.json').exists())
            self.assertEqual(args.quality_reports['u1']['seed'], 4)
            checker.check.side_effect = [{'status': 'review', 'heard': '离船在河里走'},
                                         {'status': 'pass', 'heard': '船在河里走'}]
            with mock.patch.object(vt, 'synth', side_effect=AssertionError('必须复用合格候选')):
                self.assertEqual(vt.obtain_unit_wav('船在河里走。', 'u1', args,
                                 'ffmpeg', temp, str(cache))[1:], (True, 4))

    def test_registered_human_acceptance_releases_unjudgeable_candidate(self):
        # 识别器词表外的音节：机器判不了，登记「已听审的那条原声」后放行。
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            checker = mock.Mock()
            checker.check.return_value = {'status': 'review', 'heard': '一步净土掩风流'}
            raw = root / 'raw.wav'
            raw.write_bytes(audio(0.8))
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2.0, seed=3,
                num_step=32, out=str(root / 'out.mp3'), content_checker=checker,
                quality_reports={}, acceptances=[{'unit_id': 'u1',
                    'wav_sha256': vt.file_hash(raw), 'reason': 'póu 词表外，已人耳听审'}])
            cache = root / 'cache'
            key = vt.cache_key('一抔净土掩风流。', args, namespace='semantic-unit-v1-trim2')
            vt.cache_put(str(cache), key, raw, 0.8, '一抔净土掩风流。', args)
            _, cached, seed = vt.obtain_unit_wav('一抔净土掩风流。', 'u1', args, 'ffmpeg', temp, str(cache))
            self.assertTrue(cached)
            self.assertEqual(seed, 3)
            self.assertEqual(args.quality_reports['u1']['status'], 'accepted')
            self.assertIn('póu 词表外', args.quality_reports['u1']['accept']['reason'])

    def test_acceptance_must_match_this_audio(self):
        # 登记绑的是具体音频；换了音频（指纹不符）不能放行。
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            checker = mock.Mock()
            checker.check.return_value = {'status': 'review', 'heard': '一步净土掩风流'}
            raw = root / 'raw.wav'
            raw.write_bytes(audio(0.8))
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2.0, seed=3,
                num_step=32, out=str(root / 'out.mp3'), content_checker=checker,
                quality_reports={}, acceptances=[{'unit_id': 'u1',
                    'wav_sha256': 'different-audio', 'reason': 'x'}])
            cache = root / 'cache'
            key = vt.cache_key('一抔净土掩风流。', args, namespace='semantic-unit-v1-trim2')
            vt.cache_put(str(cache), key, raw, 0.8, '一抔净土掩风流。', args)
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)):
                with self.assertRaisesRegex(RuntimeError, '内容验收未通过'):
                    vt.obtain_unit_wav('一抔净土掩风流。', 'u1', args, 'ffmpeg', temp, str(cache))

    def test_three_failed_candidates_preserve_audio_and_timing(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            checker = mock.Mock()
            checker.check.return_value = {'status': 'reject', 'heard': '重复重复内容'}
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2.0, seed=3,
                num_step=32, pause_threshold=0, out=str(root / 'out.mp3'),
                srt=str(root / 'out.srt'), timing=str(root / 'out.json'),
                content_checker=checker, quality_reports={})
            for path in [args.out, args.srt, args.timing, args.out + '.quality.json']:
                Path(path).write_bytes(b'previous-delivery')
            plan = {'hash': 'hash', 'pace': 1, 'units': [{'id': 'u1', 'sentence_id': 's1',
                'text': '完整短句。', 'boundary': 'start', 'pause_before_s': 0,
                'pace': 1, 'preserve_pauses': False}]}
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth:
                with self.assertRaisesRegex(RuntimeError, '内容验收未通过'):
                    vt.synthesize_speech_plan(plan, args, 'ffmpeg', temp, str(root / 'cache'))
            self.assertEqual(synth.call_count, 3)
            for path in [args.out, args.srt, args.timing, args.out + '.quality.json']:
                self.assertEqual(Path(path).read_bytes(), b'previous-delivery')
            self.assertEqual(len(list(root.glob('*.content-review.wav'))), 3)

    def test_transcription_error_does_not_accept_voice_or_generate_more(self):
        with tempfile.TemporaryDirectory() as temp:
            checker = mock.Mock()
            checker.check.side_effect = RuntimeError('语音识别响应缺少原始文字')
            args = SimpleNamespace(profile_id='test', speed=0.9, guidance=2.0, seed=3,
                num_step=32, out=str(Path(temp) / 'out.mp3'), content_checker=checker, quality_reports={})
            with mock.patch.object(vt, 'synth', return_value=audio(0.8)) as synth:
                with self.assertRaisesRegex(RuntimeError, '语音识别响应'):
                    vt.obtain_unit_wav('完整短句。', 'u1', args, 'ffmpeg', temp, None)
            self.assertEqual(synth.call_count, 1)


class TestRecognitionWorker(unittest.TestCase):
    def test_model_process_is_reused_and_only_its_own_process_is_closed(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.worker = None
        checker.worker_python = sys.executable
        checker.model = 'fixture'
        response = {'text': '完整句子', 'segments': []}
        process = mock.Mock()
        process.stdin = io.StringIO()
        process.stdout = io.StringIO((json.dumps(response) + '\n') * 2)
        with mock.patch('voice_content.subprocess.Popen', return_value=process) as launch:
            self.assertEqual(checker._local_transcribe('first.wav'), response)
            self.assertEqual(checker._local_transcribe('second.wav'), response)
            self.assertEqual(launch.call_count, 1)
            checker.close()
            process.terminate.assert_not_called()
            process.wait.assert_called_once()
            self.assertIsNone(checker.worker)

    def test_worker_timeout_closes_the_process_and_cannot_pass_content(self):
        checker = ContentChecker.__new__(ContentChecker)
        checker.worker = mock.Mock()
        checker.responses = mock.Mock()
        checker.responses.get.side_effect = queue.Empty
        with mock.patch.object(checker, 'close') as close:
            with self.assertRaisesRegex(RuntimeError, '内容验收未完成'):
                checker._local_transcribe('unit.wav')
            close.assert_called_once()


class TestVoiceAccept(unittest.TestCase):
    """人工确认清单的解析与校验（不依赖识别依赖）。"""

    def test_missing_file_is_empty(self):
        self.assertEqual(vt.load_acceptances('/no/such/file.json'), [])
        self.assertEqual(vt.load_acceptances(''), [])

    def test_valid_items_load(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'ep.voice-accept.json'
            path.write_text(json.dumps({'version': 1, 'items': [
                {'unit_id': 'u49', 'wav_sha256': 'abc', 'reason': 'póu 词表外，已听审'},
            ]}), encoding='utf-8')
            items = vt.load_acceptances(str(path))
            self.assertEqual(items[0]['unit_id'], 'u49')

    def test_item_without_reason_or_sha_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'ep.voice-accept.json'
            for bad in [
                {'unit_id': 'u49', 'wav_sha256': 'abc'},
                {'unit_id': 'u49', 'reason': 'why'},
                {'wav_sha256': 'abc', 'reason': 'why'},
            ]:
                path.write_text(json.dumps({'version': 1, 'items': [bad]}), encoding='utf-8')
                with self.assertRaisesRegex(ValueError, 'unit_id、wav_sha256、reason'):
                    vt.load_acceptances(str(path))

    def test_items_must_be_list(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'ep.voice-accept.json'
            path.write_text(json.dumps({'version': 1, 'items': {'u49': 'x'}}), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, '必须是列表'):
                vt.load_acceptances(str(path))


if __name__ == '__main__':
    unittest.main()
