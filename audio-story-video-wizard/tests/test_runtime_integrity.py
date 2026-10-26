"""断点恢复与人工确认的行为回归，所有产物只写临时目录。"""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from test_cli_production import GOOD_SCRIPT, make_project, run_glm


@unittest.skipUnless(shutil.which('node'), '需要 node')
class TestRuntimeIntegrity(unittest.TestCase):
    def confirm(self, project, stage):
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
