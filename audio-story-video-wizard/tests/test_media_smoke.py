"""隔离的本地媒体体验：真实 ffmpeg 合成，不调用 TTS、素材站或发布平台。"""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from test_cli_production import FFMPEG, GOOD_SCRIPT, ROOT, make_project, run_glm


@unittest.skipUnless(os.environ.get('GLM_MEDIA_TEST') == '1' and FFMPEG, '设 GLM_MEDIA_TEST=1 并提供 ffmpeg')
class TestMediaSmoke(unittest.TestCase):
    def ffmpeg(self, *args):
        subprocess.run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', *map(str, args)],
                       check=True, capture_output=True, timeout=90)

    def command(self, project, *args):
        result = run_glm(list(args), project)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def confirm(self, project, stage):
        self.command(project, 'advance', '--to', stage)
        self.command(project, 'advance', '--to', stage, '--closing-status', '已确认')

    def test_assemble_preserves_linked_master_and_delivers_complete_media(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            script = project / 'SCRIPT.md'
            script.write_text(GOOD_SCRIPT, encoding='utf-8')
            configure = """
import {loadEpisode,saveEpisode} from './cli/lib/project.mjs';
const root=process.argv[1]; const ep=loadEpisode(root);
ep.visual.montage_s=0; ep.visual.body_groups=2; ep.subtitle.bilingual=false;
saveEpisode(root,ep);
"""
            subprocess.run(['node', '--input-type=module', '-e', configure, str(project)], cwd=ROOT, check=True)
            self.command(project, 'script', '--check')
            self.confirm(project, 'BRIEF')
            self.confirm(project, 'SCRIPT')

            audio = project / 'audio' / 'ep.mp3'
            self.ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', 54, audio)
            timing = [{'start': i * 9, 'end': (i + 1) * 9, 'text': f'示例旁白第{i + 1}句。'} for i in range(6)]
            (audio.parent / 'ep.timing.json').write_text(json.dumps(timing, ensure_ascii=False), encoding='utf-8')
            self.confirm(project, 'VOICE')
            clips = project / 'visual' / 'clips'
            clips.mkdir(parents=True, exist_ok=True)
            for i in range(6):
                self.ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=180x240:rate=30', '-t', 6,
                            '-vf', f'hue=h={i * 20}', '-c:v', 'libx264', '-preset', 'ultrafast',
                            clips / f'sample_{i}.mp4')
            self.confirm(project, 'VISUAL')
            self.command(project, 'subtitle')

            master = project / 'renders' / 'ep.mp4'
            master.write_bytes(b'previous delivered master')
            preview = master.parent / 'preview.mp4'
            preview.symlink_to(master.name)
            self.command(project, 'assemble')
            self.assertEqual(master.read_bytes(), b'previous delivered master')
            self.assertFalse(preview.is_symlink())
            self.assertFalse((master.parent / 'preview.pending.mp4').exists())

            self.confirm(project, 'PREVIEW')
            self.command(project, 'render')
            self.assertEqual(master.read_bytes(), preview.read_bytes())
            self.assertEqual(len(list((master.parent / 'frames').glob('*.jpg'))), 3)
            self.assertTrue((master.parent / 'DELIVERY.md').exists())
            self.assertIn('句中文', (master.parent / 'DELIVERY.md').read_text(encoding='utf-8'))
            inspect = """
import {probe} from './cli/lib/media.mjs'; console.log(JSON.stringify(probe(process.argv[1])));
"""
            result = subprocess.run(['node', '--input-type=module', '-e', inspect, str(master)], cwd=ROOT,
                                    check=True, capture_output=True, text=True)
            info = json.loads(result.stdout)
            self.assertEqual((info['width'], info['height']), (720, 1280))
            self.assertTrue(info['hasAudio'] and info['hasVideo'])
            self.assertGreater(info['duration'], 54)
            self.assertLess(info['duration'], 60)


if __name__ == '__main__':
    unittest.main()
