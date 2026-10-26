"""真实媒体合成与恢复测试，配音/识别后端隔离，不连接发布平台。"""
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from test_cli_production import FFMPEG, GLM, GOOD_SCRIPT, ROOT, make_project
from tts_fixture import install_tts_fixture


def smoke_script(script, book='测试集'):
    """把旧 GOOD_SCRIPT 升到当前发布面：去掉标题行，补文案摘录与四词+书名标签。"""
    text = '\n'.join(line for line in script.splitlines()
                     if not line.startswith('- 标题:') and not line.startswith('- 标签:'))
    caption = ('人这一生最怕的,不是走错路,而是走到最后才发现,自己一直在替别人赶路。'
               '我们的身体,一天三顿饭就够;可我们的心,要的是旷野,是远方,是那口一直没说出口的气。'
               '去爱,去生活,去受伤,去把那个被生活磨钝的你,一点一点重新捡回来。')
    marker = '## 发布信息(不进旁白)'
    return text.replace(marker, f'{marker}\n\n- 文案:{caption}\n- 标签:读书分享 文字共鸣 文学 情感共鸣 {book}', 1)


@unittest.skipUnless(os.environ.get('GLM_MEDIA_TEST') == '1' and FFMPEG, '设 GLM_MEDIA_TEST=1 并提供 ffmpeg')
class TestMediaSmoke(unittest.TestCase):
    def ffmpeg(self, *args):
        subprocess.run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', *map(str, args)],
                       check=True, capture_output=True, timeout=90)

    def command(self, project, *args, env=None, expected=0):
        result = subprocess.run(['node', str(GLM), *args], cwd=project,
                                env=env or self.env, text=True, capture_output=True, timeout=180)
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        return result

    def confirm(self, project, stage):
        self.command(project, 'advance', '--to', stage)
        self.command(project, 'advance', '--to', stage, '--closing-status', '已确认')

    def configure(self, project, values):
        script = """
import {loadEpisode,saveEpisode} from './cli/lib/project.mjs';
const root=process.argv[1], values=JSON.parse(process.argv[2]), ep=loadEpisode(root);
for(const [key,value] of Object.entries(values)) {
  if(value && typeof value==='object' && !Array.isArray(value)) Object.assign(ep[key],value);
  else ep[key]=value;
}
saveEpisode(root,ep);
"""
        subprocess.run(['node', '--input-type=module', '-e', script, str(project), json.dumps(values)],
                       cwd=ROOT, check=True)

    def prepare(self, temp, canvas='720x1280', script=GOOD_SCRIPT, book='测试集'):
        """默认 VoiceStudio 入口产出合法计划、内容验收和样本时间轴。"""
        project = make_project(temp)
        config = project / 'episode.yaml'
        config.write_text(config.read_text())
        self.env = install_tts_fixture(temp)
        (project / 'SCRIPT.md').write_text(smoke_script(script, book).replace('测试标题', f'《{book}》'), encoding='utf-8')
        self.configure(project, {'book': {'name': book},
                                 'visual': {'montage_s': 0, 'body_groups': 2, 'canvas': canvas, 'grade': 'none',
                                  'material_source': None, 'color_window': None, 'min_people': 0,
                                  'hue': [0, 360], 'min_value': 0, 'max_spread': 360,
                                  'images': 10, 'min_image_count': 10},
                                 'subtitle': {'bilingual': False, 'max_chars': 24, 'max_lines': 3},
                                 'audio': {'bgm': {}, 'sfx': {}, 'tail_s': 1.5}})
        self.command(project, 'script', '--check')
        self.confirm(project, 'BRIEF')
        self.confirm(project, 'SCRIPT')
        self.command(project, 'voice')
        plan = json.loads((project / 'audio/ep.speech-plan.json').read_text())
        timing = json.loads((project / 'audio/ep.timing.json').read_text())
        self.assertEqual(len(plan['units']), len(timing))
        self.assertTrue(all(cue['timing_source'] == 'samples' for cue in timing))
        self.confirm(project, 'VOICE')
        clips = project / 'visual/clips'
        clips.mkdir(parents=True, exist_ok=True)
        for i in range(6):
            self.ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=180x240:rate=30', '-t', 6,
                        '-vf', f'hue=h={i * 20}', '-c:v', 'libx264', '-preset', 'ultrafast',
                        clips / f'sample_{i}.mp4')
        self.confirm(project, 'VISUAL')
        self.command(project, 'subtitle')
        return project

    def test_default_voice_assemble_check_confirm_and_delivery(self):
        with tempfile.TemporaryDirectory() as temp:
            project = self.prepare(temp)
            master = project / 'renders/ep.mp4'
            master.write_bytes(b'previous delivered master')
            preview = master.parent / 'preview.mp4'
            preview.symlink_to(master.name)
            self.command(project, 'assemble')
            self.assertEqual(master.read_bytes(), b'previous delivered master')
            self.assertFalse(preview.is_symlink())
            self.assertFalse((master.parent / 'preview.pending.mp4').exists())

            # 未机检的预览不能通过人工确认，检查失败也不能产生可交付证据。
            self.command(project, 'advance', '--to', 'PREVIEW')
            self.command(project, 'advance', '--to', 'PREVIEW', '--closing-status', '已确认', expected=3)
            self.command(project, 'check')
            self.confirm(project, 'PREVIEW')
            self.command(project, 'render')
            self.assertEqual(master.read_bytes(), preview.read_bytes())
            self.assertEqual(len(list((master.parent / 'frames').glob('*.jpg'))), 3)
            self.assertTrue((master.parent / 'DELIVERY.md').exists())
            inspect = "import {probe} from './cli/lib/media.mjs';console.log(JSON.stringify(probe(process.argv[1])));"
            result = subprocess.run(['node', '--input-type=module', '-e', inspect, str(master)], cwd=ROOT,
                                    check=True, capture_output=True, text=True)
            info = json.loads(result.stdout)
            self.assertEqual((info['width'], info['height']), (720, 1280))
            self.assertTrue(info['hasAudio'] and info['hasVideo'])

            approved_master = master.read_bytes()
            approved_history = json.loads((project / 'PROJECT_STATE.json').read_text())['stage_history']
            self.configure(project, {'visual': {'grade': 'film-faded'}})
            # run 重建并通过机检，也不能自动把旧人工确认绑定到新预览。
            self.command(project, 'run', '--to', 'FINAL_RENDER', expected=4)
            self.assertEqual(json.loads((project / 'PROJECT_STATE.json').read_text())['stage_history'], approved_history)
            self.assertEqual(master.read_bytes(), approved_master)
            self.confirm(project, 'PREVIEW')
            self.command(project, 'render')
            approved_master = master.read_bytes()
            self.ffmpeg('-f', 'lavfi', '-i', 'color=red:size=64x64:rate=30',
                        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000',
                        '-t', 3, '-c:v', 'libx264', '-c:a', 'aac', preview)
            self.command(project, 'render', expected=3)
            self.command(project, 'check', expected=1)
            self.command(project, 'advance', '--to', 'FINAL_RENDER', expected=3)
            self.assertEqual(master.read_bytes(), approved_master)

    def test_segment_cache_recovers_after_interrupted_version_and_detects_corruption(self):
        with tempfile.TemporaryDirectory() as temp:
            project = self.prepare(temp, canvas='180x320')
            self.command(project, 'assemble')
            manifest = project / '.cache/assemble/manifest.json'
            original_manifest = manifest.read_bytes()
            key = json.loads(original_manifest)['key'].split(':')[1]
            segment = project / '.cache/assemble/segments' / key / 'seg_00.mp4'
            original = hashlib.sha256(segment.read_bytes()).hexdigest()

            # B 在第二段失败；A 的分段和索引必须保持完整。
            wrapper = Path(temp) / 'fail-ffmpeg'
            wrapper.write_text('#!/usr/bin/env python3\nimport os,sys\n'
                               'if sys.argv[-1].endswith("seg_01.mp4"): sys.exit(77)\n'
                               f'os.execv({FFMPEG!r}, [{FFMPEG!r}]+sys.argv[1:])\n')
            wrapper.chmod(0o755)
            self.configure(project, {'visual': {'grade': 'film-faded'}})
            self.command(project, 'assemble', env={**self.env, 'GLM_FFMPEG': str(wrapper)}, expected=1)
            self.assertEqual(manifest.read_bytes(), original_manifest)
            self.assertEqual(hashlib.sha256(segment.read_bytes()).hexdigest(), original)

            self.configure(project, {'visual': {'grade': 'none'}})
            self.command(project, 'assemble')
            self.assertEqual(hashlib.sha256(segment.read_bytes()).hexdigest(), original)

            # 长度合格也不能代替输出内容指纹。
            other = segment.with_name('seg_01.mp4')
            segment.write_bytes(other.read_bytes())
            self.assertNotEqual(hashlib.sha256(segment.read_bytes()).hexdigest(), original)
            self.command(project, 'assemble')
            self.assertEqual(hashlib.sha256(segment.read_bytes()).hexdigest(), original)

    def test_hybrid_selection_and_photo_color_audit(self):
        with tempfile.TemporaryDirectory() as temp:
            project = self.prepare(temp, canvas='360x640')
            clips = sorted((project / 'visual/clips').glob('*.mp4'))
            for clip in clips[1:]:
                clip.unlink()
            images = project / 'visual/images'
            images.mkdir(parents=True, exist_ok=True)
            for index in range(10):
                self.ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=360x480:rate=1',
                            '-vf', f'hue=h={index * 17}', '-frames:v', 1,
                            images / f'photo_{index}.jpg')
            self.configure(project, {'visual': {'mode': 'hybrid', 'body_groups': 0}})
            self.command(project, 'assemble')
            result = self.command(project, 'check')
            self.assertIn('hybrid', result.stdout)
            self.assertIn('静图 10 张', result.stdout)
            self.assertEqual(len(list((project / '.cache/assemble/segments').glob('*/seg_*.mp4'))), 11)

            # 多一条视频不能悄悄只取首条；失败时保留已有预览。
            preview = project / 'renders/preview.mp4'
            previous = hashlib.sha256(preview.read_bytes()).hexdigest()
            self.ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=180x240:rate=30', '-t', 1,
                        project / 'visual/clips/candidate.mp4')
            failed = self.command(project, 'assemble', expected=1)
            self.assertIn('恰好 1 段', failed.stderr)
            self.assertEqual(hashlib.sha256(preview.read_bytes()).hexdigest(), previous)

    def test_enabled_opening_frames_and_narration_window(self):
        with tempfile.TemporaryDirectory() as temp:
            first = '人这一生最怕的,不是走错路,而是走到最后才发现,自己一直在替别人赶路。'
            script = GOOD_SCRIPT.replace('测试标题', '《开场时序测试作品》').replace(first, first + '今天分享的是[+2.5]《开场时序测试作品》。')
            project = self.prepare(temp, canvas='180x320', script=script, book='开场时序测试作品')
            self.configure(project, {'book': {'name': '开场时序测试作品'}})
            covers = project / 'assets/covers'
            covers.mkdir(parents=True, exist_ok=True)
            self.configure(project, {'visual': {'montage_s': 'auto', 'bookplate': False,
                                                'particles': False, 'grain': False, 'vignette': False,
                                                'zoom_supersample': 1, 'intro_dissolve_s': 0}})
            for count, xfade, black in [(3, 0, 0), (9, 0, 0), (2, 0, 0.1)]:
                with self.subTest(covers=count, xfade=xfade, black=black):
                    for cover in covers.glob('*.jpg'):
                        cover.unlink()
                    for index in range(count):
                        self.ffmpeg('-f', 'lavfi', '-i', f'color=c=0x{40+index*15:02x}8070:s=120x160',
                                    '-frames:v', 1, covers / f'{index:02d}_开场时序测试作品.jpg')
                    self.configure(project, {'visual': {'flash_xfade_s': xfade, 'flash_black_s': black}})
                    self.command(project, 'subtitle')
                    self.command(project, 'assemble')
                    layout_js = "import {loadEpisode} from './cli/lib/project.mjs';import {introPresentation} from './cli/lib/media.mjs';console.log(JSON.stringify(introPresentation(process.argv[1],loadEpisode(process.argv[1]),'ep')));"
                    result = subprocess.run(['node', '--input-type=module', '-e', layout_js, str(project)],
                                            cwd=ROOT, check=True, capture_output=True, text=True)
                    opening = json.loads(result.stdout)
                    self.assertTrue(opening['active'])
                    # 解码输出逐帧计数，不依赖容器宣称的时长或合成日志。
                    for name, expected in [('flash', opening['layout']['flashRaw']), ('intro', opening['montageS'])]:
                        video = project / f'.cache/assemble/{name}.mp4'
                        decoded = subprocess.run([FFMPEG, '-v', 'error', '-i', str(video), '-map', '0:v:0',
                                                  '-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
                                                 check=True, capture_output=True, timeout=60)
                        frames = len(decoded.stdout) / (180 * 240)
                        self.assertAlmostEqual(frames / 30, expected, delta=1/30 + 0.001)
                        if name == 'flash':
                            self.assertEqual(frames, round(expected * 30))
                    checked = self.command(project, 'check')
                    self.assertNotIn('与旁白撞车', checked.stdout)
                    self.assertIn('识别段可读书名', checked.stdout)


    @unittest.skip('end_card 已于 2026-10-08 产品退役；保留夹具但不纳入当前冒烟')
    def test_end_card_follows_looping_particles_and_bookplate(self):
        """微粒与书名卡是无限循环输入；正片必须按时结束，片尾卡才能接上。"""
        with tempfile.TemporaryDirectory() as temp:
            project = self.prepare(temp, canvas='180x320')
            self.ffmpeg('-f', 'lavfi', '-i', 'color=c=red:s=180x320', '-frames:v', 1, project / 'card.png')
            self.configure(project, {'audio': {'end_card': 'card.png', 'tail_s': 1.5},
                                     'visual': {'particles': True, 'bookplate': True}})
            self.command(project, 'assemble')
            preview = project / 'renders/preview.mp4'
            duration = float(subprocess.run([shutil.which('ffprobe'), '-v', 'error', '-show_entries',
                                             'format=duration', '-of', 'csv=p=0', str(preview)],
                                            check=True, capture_output=True, text=True).stdout)
            pixel = subprocess.run([FFMPEG, '-v', 'error', '-ss', f'{duration - 0.5:.3f}', '-i', str(preview),
                                    '-frames:v', '1', '-vf', 'crop=20:20:80:150,scale=1:1,format=rgb24',
                                    '-f', 'rawvideo', '-'], check=True, capture_output=True).stdout
            red, green, blue = pixel
            self.assertGreater(red, 180, f'尾段不是片尾卡: rgb={tuple(pixel)}')
            self.assertLess(max(green, blue), 90, f'尾段不是片尾卡: rgb={tuple(pixel)}')


@unittest.skipUnless(os.environ.get('GLM_MEDIA_TEST') == '1' and FFMPEG, '设 GLM_MEDIA_TEST=1 并提供 ffmpeg')
class TestMaterialAcquisitionMedia(unittest.TestCase):
    def test_new_episode_acquires_one_clip_and_ten_photos_with_real_checks(self):
        with tempfile.TemporaryDirectory() as temp:
            project = make_project(temp)
            sources = Path(temp) / 'source'
            sources.mkdir()
            subprocess.run([FFMPEG, '-v', 'error', '-y', '-f', 'lavfi', '-i',
                            'color=c=0x448070:s=1920x1080:r=25', '-t', '1',
                            '-c:v', 'libx264', '-preset', 'ultrafast', str(sources / 'clip.mp4')], check=True)
            for index in range(10):
                subprocess.run([FFMPEG, '-v', 'error', '-y', '-f', 'lavfi', '-i',
                                f'gradients=s=1080x1440:c0=0x{68+index:02x}8070:c1=0x509080:d=1',
                                '-frames:v', '1', str(sources / f'photo_{index}.jpg')], check=True)
            script = """
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {loadEpisode,saveEpisode} from './cli/lib/project.mjs';
import {prepareMaterials,auditMaterials} from './cli/lib/materials.mjs';
const [root,sources]=process.argv.slice(1), episode=loadEpisode(root);
episode.visual.mode='hybrid';episode.visual.material_source='quark';episode.visual.images=10;episode.visual.min_image_count=10;episode.visual.color_window=null;episode.visual.min_people=0;episode.visual.hue=[0,360];episode.visual.min_value=0;episode.visual.max_spread=360;saveEpisode(root,episode);
fs.mkdirSync(path.join(root,'assets/covers'),{recursive:true});
for(const i of [1,2])fs.copyFileSync(path.join(sources,'photo_0.jpg'),path.join(root,'assets/covers',i+'.jpg'));
const state=fs.readFileSync(path.join(root,'PROJECT_STATE.json'),'utf8');
let downloads=0;
const request=(command,options)=>{
  if(command==='index')return {pages:1,complete:true,items:options.kind==='video'
    ? [{fid:'clip',kind:'video'}] : Array.from({length:10},(_,i)=>({fid:'photo_'+i,kind:'image'}))};
  downloads+=1;fs.mkdirSync(options.output,{recursive:true});
  const name=options.target+(options.target==='clip'?'.mp4':'.jpg'),target=path.join(options.output,name);
  fs.copyFileSync(path.join(sources,name),target);return {path:target};
};
const dependencies={request,ledger:path.join(root,'usage.md')};
const first=prepareMaterials(root,episode,{}, {info(){}},dependencies);
assert.equal(first.plan.selectedClips.length,1);assert.equal(first.plan.selectedImages.length,10);
assert.deepEqual(auditMaterials(root,episode).errors,[]);
assert.ok(fs.statSync(path.join(root,'review/materials/contact-sheet.jpg')).size>0);
prepareMaterials(root,episode,{}, {info(){}},dependencies);assert.equal(downloads,11);
assert.equal(fs.readFileSync(path.join(root,'PROJECT_STATE.json'),'utf8'),state);
console.log('1 clip + 10 photos, contact sheet and source fingerprints verified; rerun made no downloads');
"""
            result = subprocess.run(['node', '--input-type=module', '-e', script, str(project), str(sources)],
                                    cwd=ROOT, text=True, capture_output=True, timeout=120)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
