"""大书封的白底验收、输出版本绑定和失败回滚。"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_cli_production import FFMPEG, GLM, make_project, run_glm


@unittest.skipUnless(FFMPEG and shutil.which('node'), '需要ffmpeg和node')
class TestCoverFocus(unittest.TestCase):
    def image(self, file, text=True):
        filters = 'drawbox=x=40:y=200:w=220:h=8:color=black:t=fill' if text else 'null'
        subprocess.run([FFMPEG, '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=white:size=300x400',
                        '-vf', filters, '-frames:v', '1', str(file)], check=True, capture_output=True)

    def command(self, project, source, env=None):
        return subprocess.run(['node', str(GLM), 'cover', '--style', 'book-focus', '--cover-src', str(source)],
                              cwd=project, capture_output=True, text=True, env=env)

    def fingerprints(self, project):
        files = [project / 'renders' / name for name in
                 ['cover_vertical.jpg', 'cover_horizontal.jpg', 'cover_manifest.json']]
        return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in files}

    def test_white_book_with_sparse_text_passes_and_tampering_invalidates_pair(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            source = Path(tmp) / 'source.jpg'
            self.image(source)
            result = self.command(project, source)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            record = json.loads((project / 'renders/cover_manifest.json').read_text())
            self.assertEqual(record['style'], 'book-focus')
            self.assertEqual(set(record['outputs']), {'cover_vertical.jpg', 'cover_horizontal.jpg'})
            self.assertEqual(run_glm(['cover', '--style','book-focus','--check'], project).returncode, 0)
            (project / 'renders/cover_vertical.jpg').write_bytes((project / 'renders/cover_horizontal.jpg').read_bytes())
            failed = run_glm(['cover', '--style','book-focus','--check'], project)
            self.assertEqual(failed.returncode, 1)
            self.assertIn('指纹已变化', failed.stdout + failed.stderr)

    def test_blank_source_is_rejected_without_overwriting_existing_pair(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            source = Path(tmp) / 'source.jpg'
            self.image(source)
            self.assertEqual(self.command(project, source).returncode, 0)
            before = self.fingerprints(project)
            blank = Path(tmp) / 'blank.jpg'
            self.image(blank, text=False)
            failed = self.command(project, blank)
            self.assertEqual(failed.returncode, 1)
            self.assertIn('近纯色', failed.stdout + failed.stderr)
            self.assertEqual(self.fingerprints(project), before)

    def test_second_render_failure_preserves_existing_pair_and_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            source = Path(tmp) / 'source.jpg'
            self.image(source)
            self.assertEqual(self.command(project, source).returncode, 0)
            before = self.fingerprints(project)
            wrapper = Path(tmp) / 'ffmpeg-failure'
            wrapper.write_text('#!' + sys.executable + '\nimport os,sys\n'
                               'if sys.argv[-1].endswith("cover_horizontal.jpg"): sys.exit(77)\n'
                               f'os.execv({FFMPEG!r}, [{FFMPEG!r}]+sys.argv[1:])\n')
            wrapper.chmod(0o755)
            failed = self.command(project, source, env={**os.environ, 'GLM_FFMPEG': str(wrapper)})
            self.assertEqual(failed.returncode, 1)
            self.assertEqual(self.fingerprints(project), before)
            self.assertEqual(list((project / 'renders').glob('.cover-focus-*')), [])


if __name__ == '__main__':
    unittest.main()
