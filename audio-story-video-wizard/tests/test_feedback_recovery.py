"""复盘应呈现实拍产物和状态事件，不能从返工记录虚构阶段跳转。"""
import tempfile
import unittest
from test_cli_production import make_project, run_glm


class TestFeedbackRecovery(unittest.TestCase):
    def test_real_clip_inventory_and_rework_events(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            clips = project / 'visual' / 'clips'
            clips.mkdir()
            (clips / 'example.mp4').write_bytes(b'fixture')
            result = run_glm(['advance', '--to', 'SUBTITLE', '--status', '需要返工'], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            result = run_glm(['feedback', '--interventions', '1'], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            text = (project / 'review' / 'FEEDBACK.md').read_text(encoding='utf-8')
            self.assertIn('visual/clips(1 段)', text)
            self.assertNotIn('visual/images(0 张)', text)
            self.assertIn('| SUBTITLE | 需要返工 |', text)
            self.assertIn('| PREVIEW | 需要返工 |', text)
            self.assertNotIn('| 离开 | 进入 |', text)
