"""断点恢复与人工确认的行为回归，所有产物只写临时目录。"""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from test_cli_production import GOOD_SCRIPT, make_project, run_glm

NEW_SCRIPT = '''## 发布信息(不进旁白)
- 文案:深夜打好的字，停在聊天框里。有人不催你给答案，只等你说完。
- 标签:读书分享 文字共鸣 文学 情感共鸣 测试书
## 旁白
### 节拍 1 · 钩子
人最难说出口的，往往是心事的开头。
### 节拍 2 · 报名
今天分享的是。
### 节拍 3 · 书名
《测试书》。
### 节拍 4 · 处境
深夜打好的字，停在聊天框里。
### 节拍 5 · 陪伴
有人不催你给答案，只等你说完。
'''


@unittest.skipUnless(shutil.which('node'), '需要 node')
class TestRuntimeIntegrity(unittest.TestCase):
    def confirm(self, project, stage):
        if stage == 'SCRIPT' and (project / 'episode.yaml').read_text().startswith('# 本集'):
            import re
            episode = re.search(r'^episode:\s*(\S+)', (project / 'episode.yaml').read_text(), re.M)
            number = int(re.search(r'\d+', episode.group(1)).group()) if episode and re.search(r'\d+', episode.group(1)) else 0
            if number >= 46:
                self.assertEqual(run_glm(['script', '--pack-only'], project).returncode, 0)
                (project / 'review' / 'SCRIPT-REVIEW.md').write_text(
                    '- 认领/指认结论：通过\n- 来源与选书关联结论：通过\n- 阻塞项：无\n'
                    '- 复核结论：通过\n\n## 判定依据\n已核对材料与选书关联。\n', encoding='utf-8')
        entered = run_glm(['advance', '--to', stage], project)
        self.assertEqual(entered.returncode, 0, entered.stderr)
        confirmed = run_glm(['advance', '--to', stage, '--closing-status', '已确认'], project)
        self.assertEqual(confirmed.returncode, 0, confirmed.stderr)

    def test_force_does_not_erase_script(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            script = project / 'SCRIPT.md'
            script.write_text(GOOD_SCRIPT, encoding='utf-8')
            result = run_glm(['script', '--force'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(script.read_text(encoding='utf-8'), GOOD_SCRIPT)

    def test_run_does_not_confirm_script_after_machine_check(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            self.confirm(project, 'BRIEF')
            (project / 'SCRIPT.md').write_text(GOOD_SCRIPT, encoding='utf-8')
            result = run_glm(['run', '--to', 'VOICE'], project)
            self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
            state = json.loads((project / 'PROJECT_STATE.json').read_text())
            self.assertEqual(state['current_stage'], 'SCRIPT')
            self.assertFalse(any(h['stage'] == 'SCRIPT' and h['status'] == '已确认'
                                 for h in state['stage_history']))
            self.assertFalse((project / 'audio' / 'ep.narration.txt').exists())

    def test_new_episode_run_builds_pack_then_waits_for_script_review(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2, episode='ep046')
            (project / 'SCRIPT.md').write_text(NEW_SCRIPT, encoding='utf-8')
            self.confirm(project, 'BRIEF')
            result = run_glm(['run', '--to', 'VOICE'], project)
            self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
            self.assertTrue((project / 'writing-pack' / 'manifest.md').exists())
            self.assertFalse((project / 'audio' / 'ep.narration.txt').exists())
            state = json.loads((project / 'PROJECT_STATE.json').read_text())
            self.assertEqual(state['current_stage'], 'SCRIPT')

    def test_entered_script_without_pack_run_still_builds_pack(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2, episode='ep046')
            (project / 'SCRIPT.md').write_text(NEW_SCRIPT, encoding='utf-8')
            self.confirm(project, 'BRIEF')
            run_glm(['advance', '--to', 'SCRIPT'], project)
            result = run_glm(['run', '--to', 'SCRIPT'], project)
            self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
            self.assertTrue((project / 'writing-pack' / 'manifest.md').exists())

    def test_new_episode_script_confirmation_requires_closed_review(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2, episode='ep046')
            (project / 'SCRIPT.md').write_text(NEW_SCRIPT, encoding='utf-8')
            self.confirm(project, 'BRIEF')
            run_glm(['advance', '--to', 'SCRIPT'], project)
            before = (project / 'PROJECT_STATE.json').read_bytes()
            blocked = run_glm(['advance', '--to', 'SCRIPT', '--closing-status', '已确认'], project)
            self.assertEqual(blocked.returncode, 3, blocked.stdout + blocked.stderr)
            self.assertIn('写作包', blocked.stderr)
            self.assertEqual((project / 'PROJECT_STATE.json').read_bytes(), before)
            run_glm(['script', '--pack-only'], project)
            (project / 'review' / 'SCRIPT-REVIEW.md').write_text(
                '- 认领/指认结论：通过\n- 来源与选书关联结论：通过\n'
                '- 阻塞项：选书咬合待判断\n- 复核结论：通过\n\n## 判定依据\n仍需人工判断。\n', encoding='utf-8')
            blocked = run_glm(['advance', '--to', 'SCRIPT', '--closing-status', '已确认'], project)
            self.assertEqual(blocked.returncode, 3, blocked.stdout + blocked.stderr)
            self.assertIn('阻塞项', blocked.stderr)
            self.assertEqual((project / 'PROJECT_STATE.json').read_bytes(), before)

    def test_script_change_invalidates_confirmation_before_voice(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2, episode='ep046')
            (project / 'SCRIPT.md').write_text(NEW_SCRIPT, encoding='utf-8')
            self.confirm(project, 'BRIEF')
            self.confirm(project, 'SCRIPT')
            with (project / 'SCRIPT.md').open('a', encoding='utf-8') as fp:
                fp.write('\n### 节拍 6 · 新材料\n窗边的衣服已经收好。\n')
            result = run_glm(['voice'], project)
            self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
            self.assertIn('重新确认', result.stderr)
            self.assertFalse((project / 'audio' / 'ep046.narration.txt').exists())
            advanced = run_glm(['advance', '--to', 'VOICE'], project)
            self.assertEqual(advanced.returncode, 3, advanced.stdout + advanced.stderr)
            self.assertIn('重新确认', advanced.stderr)

    def test_returning_to_script_cannot_bypass_review_contract(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2, episode='ep046')
            (project / 'SCRIPT.md').write_text(NEW_SCRIPT, encoding='utf-8')
            self.confirm(project, 'BRIEF')
            run_glm(['advance', '--to', 'SCRIPT'], project)
            run_glm(['advance', '--to', 'VOICE'], project)
            before = (project / 'PROJECT_STATE.json').read_bytes()
            result = run_glm(['advance', '--to', 'SCRIPT', '--closing-status', '已确认'], project)
            self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
            self.assertEqual((project / 'PROJECT_STATE.json').read_bytes(), before)

    def test_same_stage_confirmation_is_visible(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            self.confirm(project, 'BRIEF')
            state = json.loads((project / 'PROJECT_STATE.json').read_text())
            self.assertEqual(state['stage_status'], '已确认')

    def test_rework_revokes_old_confirmation_and_downstream(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            for stage in ['BRIEF', 'SCRIPT', 'VOICE', 'VISUAL', 'SUBTITLE']:
                self.confirm(project, stage)
            result = run_glm(['advance', '--to', 'SCRIPT', '--status', '需要返工'], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            for target in ['VOICE', 'PREVIEW', 'FINAL_RENDER']:
                blocked = run_glm(['advance', '--to', target], project)
                self.assertEqual(blocked.returncode, 3, blocked.stdout + blocked.stderr)

    def test_invalid_run_target_or_start_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            self.confirm(project, 'BRIEF')
            for args in [['run', '--from', 'SCRPT'], ['run', '--to', 'BRIEF']]:
                result = run_glm(args, project)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_run_keeps_validation_failure_exit_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            self.confirm(project, 'BRIEF')
            (project / 'SCRIPT.md').write_text('## 旁白\n\n无效稿。\n', encoding='utf-8')
            result = run_glm(['run'], project)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_voice_requires_script_confirmation_before_any_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            (project / 'SCRIPT.md').write_text(GOOD_SCRIPT, encoding='utf-8')
            result = run_glm(['voice'], project)
            self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
            self.assertEqual(list((project / 'audio').iterdir()), [])

    def test_incomplete_bilingual_subtitles_stop_before_rendering(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            config = project / 'episode.yaml'
            config.write_text(
                config.read_text(encoding='utf-8')
                .replace('engine: voicestudio', 'engine: edge')
                .replace('bilingual: false', 'bilingual: true'),
                encoding='utf-8')
            for stage in ['BRIEF', 'SCRIPT', 'VISUAL']:
                self.confirm(project, stage)
            images = project / 'visual' / 'images'
            images.mkdir()
            (images / 'shot.png').write_bytes(b'fixture')
            (project / 'audio' / 'ep.mp3').write_bytes(b'fixture')
            (project / 'subtitles' / 'ep.ass').write_text('Dialogue: 0,0:00:00.00,0:00:01.00,ZH,,0,0,0,,中文\n')
            result = run_glm(['assemble'], project)
            self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
            self.assertFalse((project / 'renders' / 'preview.pending.mp4').exists())

    def test_invalid_pool_count_or_pack_fails_before_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            for args in [['pool', '--n', 'NaN'], ['pool', '--n', '-1'],
                         ['pool', '--n', '2.5'], ['pool', '--pack', '../../other']]:
                result = run_glm(args, project)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertFalse((project / 'visual' / 'clips').exists())


if __name__ == '__main__':
    unittest.main()
