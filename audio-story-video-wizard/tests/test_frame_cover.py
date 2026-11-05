"""从当前视频选帧的版本边界、候选隔离与失败恢复。"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_cli_production import FFMPEG, GLM, ROOT, make_project, run_glm


@unittest.skipUnless(FFMPEG and shutil.which('node'), '需要ffmpeg和node')
class TestFrameCover(unittest.TestCase):
    def prepare(self, temp):
        project=make_project(temp,framework=2)
        (project/'SCRIPT.md').write_text('## 旁白\n### 开场\n第一句话。\n')
        subprocess.run([FFMPEG,'-v','error','-y','-f','lavfi','-i','testsrc2=size=180x320:rate=10',
                        '-t','4','-c:v','libx264','-pix_fmt','yuv420p',str(project/'renders/preview.mp4')],check=True,capture_output=True)
        self.build(project)
        return project

    def build(self, project):
        script="import {previewInputs,recordPreviewBuild} from './cli/lib/artifact-contract.mjs';recordPreviewBuild(process.argv[1],previewInputs(process.argv[1]));"
        subprocess.run(['node','--input-type=module','-e',script,str(project)],cwd=ROOT,check=True,capture_output=True)

    def hashes(self, project):
        return {name:hashlib.sha256((project/'renders'/name).read_bytes()).hexdigest()
                for name in ['cover_vertical.jpg','cover_horizontal.jpg','cover_manifest.json']}

    def test_separate_times_and_crops_are_recorded_and_render_current_video(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            result=run_glm(['cover','--at-v','0.5','--at-h','2.5'],p)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            record=json.loads((p/'renders/cover_manifest.json').read_text())
            self.assertEqual(record['style'],'video-frame')
            self.assertEqual(record['frames']['vertical']['at'],0.5)
            self.assertEqual(record['frames']['horizontal']['at'],2.5)
            self.assertEqual(record['frames']['vertical']['crop'],{'x':0,'y':40,'w':180,'h':240})
            self.assertEqual(run_glm(['cover','--check'],p).returncode,0)
            # 2026-10-27 裁决：封面绑的是成片字节，不是文稿。改了 SCRIPT.md 但视频没重出，
            # 像素一点没变，封面照旧成立（旧口径在这里判失效，正是今天误伤 5 集的那条）。
            (p/'SCRIPT.md').write_text('## 旁白\n### 正文\n换了一份文稿。\n')
            self.assertEqual(run_glm(['cover','--check'],p).returncode,0)
            # 真正该失效的是「成片被换掉」：换一段内容不同的视频，旧封面必须重出。
            subprocess.run([FFMPEG,'-v','error','-y','-f','lavfi','-i','smptebars=size=180x320:rate=10',
                            '-t','4','-c:v','libx264','-pix_fmt','yuv420p',str(p/'renders/preview.mp4')],
                           check=True,capture_output=True)
            failed=run_glm(['cover','--check'],p)
            self.assertEqual(failed.returncode,1)
            self.assertIn('成片已替换',failed.stdout+failed.stderr)

    def test_candidates_do_not_overwrite_selected_covers_and_stale_video_cannot_generate(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            self.assertEqual(run_glm(['cover','--at','1'],p).returncode,0)
            before=self.hashes(p)
            result=run_glm(['cover','--candidates','0.5,2'],p)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            self.assertEqual(self.hashes(p),before)
            self.assertEqual(len(list((p/'review/cover-candidates').glob('*/*/thumb_vertical.jpg'))),2)
            self.assertEqual(len(list((p/'review/cover-candidates').glob('*/*/thumb_horizontal.jpg'))),2)
            # 改文稿不再作废封面（封面只认成片字节）；换掉成片才必须重出，且不得覆盖已选封面。
            (p/'SCRIPT.md').write_text('## 旁白\n### 新稿\n新的内容。\n')
            self.assertEqual(run_glm(['cover','--at','1'],p).returncode,0)
            subprocess.run([FFMPEG,'-v','error','-y','-f','lavfi','-i','smptebars=size=180x320:rate=10',
                            '-t','4','-c:v','libx264','-pix_fmt','yuv420p',str(p/'renders/preview.mp4')],
                           check=True,capture_output=True)
            self.assertNotEqual(run_glm(['cover','--at','1'],p).returncode,0)
            self.assertEqual(self.hashes(p),before)

    def test_missing_selection_out_of_range_crop_and_foreign_source_fail_before_overwriting(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            self.assertNotEqual(run_glm(['cover'],p).returncode,0)
            self.assertFalse((p/'renders/cover_vertical.jpg').exists())
            self.assertEqual(run_glm(['cover','--at','1'],p).returncode,0)
            before=self.hashes(p)
            foreign=Path(temp)/'foreign.mp4';foreign.write_bytes(b'foreign-video')
            for args in [['--at'],['--at','100'],['--at','NaN'],['--at','1','--crop-v','0,0,2,1'],
                         ['--at','1','--crop-v','0,0,1,0.1'],['--at','1','--src',str(foreign)]]:
                result=run_glm(['cover',*args],p)
                self.assertNotEqual(result.returncode,0,result.stdout+result.stderr)
                self.assertEqual(self.hashes(p),before)

    def test_selection_config_changes_invalidate_cover_but_not_current_preview(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            self.assertEqual(run_glm(['cover','--at','1'],p).returncode,0)
            script="import {loadEpisode,saveEpisode} from './cli/lib/project.mjs';const p=process.argv[1],e=loadEpisode(p);e.publish.cover_frames.vertical.at=2;saveEpisode(p,e);"
            subprocess.run(['node','--input-type=module','-e',script,str(p)],cwd=ROOT,check=True,capture_output=True)
            failed=run_glm(['cover','--check'],p)
            self.assertEqual(failed.returncode,1)
            self.assertIn('选帧配置已变化',failed.stdout+failed.stderr)
            result=run_glm(['cover','--at','2'],p)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)

    def test_hook_changes_expire_cover_without_expiring_preview(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            self.assertEqual(run_glm(['cover','--at','1'],p).returncode,0)
            before=self.hashes(p)
            script="import {loadEpisode,saveEpisode} from './cli/lib/project.mjs';const p=process.argv[1],e=loadEpisode(p);e.cover={hook:'新的封面文案'};saveEpisode(p,e);"
            subprocess.run(['node','--input-type=module','-e',script,str(p)],cwd=ROOT,check=True,capture_output=True)
            failed=run_glm(['cover','--check'],p)
            self.assertEqual(failed.returncode,1)
            self.assertIn('选帧配置已变化',failed.stdout+failed.stderr)
            self.assertEqual(self.hashes(p),before)
            # 新生成的封面绑定实际绘字，视频构建仍可直接选用。
            result=run_glm(['cover','--at','1'],p)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            record=json.loads((p/'renders/cover_manifest.json').read_text())
            self.assertEqual(record['hook'],'新的封面文案')
            self.assertEqual(run_glm(['cover','--check'],p).returncode,0)

    def test_cli_hook_override_can_be_cleared_and_is_recorded(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            self.assertEqual(run_glm(['cover','--at','1','--hook','测试文案'],p).returncode,0)
            record=json.loads((p/'renders/cover_manifest.json').read_text())
            self.assertEqual(record['hook_override'],'测试文案')
            self.assertEqual(run_glm(['cover','--check'],p).returncode,0)
            self.assertEqual(run_glm(['cover','--at','1','--hook',''],p).returncode,0)
            record=json.loads((p/'renders/cover_manifest.json').read_text())
            self.assertEqual(record['hook'],'')

    def test_color_precheck_uses_episode_palette_and_strict_json_exit(self):
        with tempfile.TemporaryDirectory() as temp:
            p=make_project(temp,framework=2)
            image=p/'warm.jpg'
            subprocess.run([FFMPEG,'-v','error','-y','-f','lavfi','-i','color=c=0xa77f55:s=120x160',
                            '-frames:v','1',str(image)],check=True,capture_output=True)
            config=p/'episode.yaml'
            text=config.read_text()
            config.write_text(text.replace('color_window: [20, 240]','color_window: [0, 60]'))
            gate = ROOT / 'scripts'
            precheck_script = "import json,sys;sys.path.insert(0,sys.argv[1]);from color_gate import precheck;print(json.dumps(precheck(sys.argv[2],'warm-fixture')))"
            def precheck():
                result = subprocess.run([sys.executable,'-c',precheck_script,str(gate),str(image)],
                                        cwd=p,check=True,capture_output=True,text=True)
                return json.loads(result.stdout)
            warm=run_glm(['color',str(image),'--strict','--json'],p)
            self.assertEqual(warm.returncode,0,warm.stdout+warm.stderr)
            self.assertTrue(json.loads(warm.stdout)[0]['ok'])
            self.assertTrue(precheck()[0], '下载预检必须接受本集warm调色板内的缩略图')
            # 恢复原始配置后，将色域改为 teal 范围，暖色图(hue=30)应被拒
            config.write_text(text.replace('color_window: [20, 240]','color_window: [160, 260]'))
            teal=run_glm(['color',str(image),'--strict','--json'],p)
            self.assertEqual(teal.returncode,1,teal.stdout+teal.stderr)
            self.assertFalse(json.loads(teal.stdout)[0]['ok'])
            self.assertFalse(precheck()[0], '同一缩略图在teal下应拒收')

    def test_second_frame_failure_keeps_existing_pair(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            self.assertEqual(run_glm(['cover','--at','1'],p).returncode,0)
            before=self.hashes(p)
            wrapper=Path(temp)/'fail-frame'
            wrapper.write_text('#!'+sys.executable+'\nimport os,sys\n'
                               'if sys.argv[-1].endswith("cover_horizontal.jpg"):sys.exit(77)\n'
                               f'os.execv({FFMPEG!r},[{FFMPEG!r}]+sys.argv[1:])\n')
            wrapper.chmod(0o755)
            failed=subprocess.run(['node',str(GLM),'cover','--at','2'],cwd=p,
                env={**os.environ,'GLM_FFMPEG':str(wrapper)},capture_output=True,text=True)
            self.assertNotEqual(failed.returncode,0)
            self.assertEqual(self.hashes(p),before)
            self.assertEqual(list((p/'renders').glob('.cover-pending-*')),[])

    def test_publish_evidence_requires_approved_video_and_rejects_stale_local_files(self):
        with tempfile.TemporaryDirectory() as temp:
            p=self.prepare(temp)
            self.assertEqual(run_glm(['cover','--at','1'],p).returncode,0)
            helper=ROOT.parent/'autopublish/media-evidence.cjs'
            script="""
const {captureMediaEvidence,assertMediaEvidence}=require(process.argv[1]);
const path=require('node:path'),fs=require('node:fs');
const root=process.argv[2];
(async()=>{
  const assert=require('node:assert/strict');
 const video=path.join(root,'renders/preview.mp4');
 const covers=['cover_vertical.jpg','cover_horizontal.jpg'].map(name=>path.join(root,'renders',name));
 const options={requiredDirections:['vertical','horizontal']};
 await assert.rejects(()=>captureMediaEvidence(video,[...covers].reverse(),options),/FRAME_COVER_DIRECTION_MISMATCH/);
 await assert.rejects(()=>captureMediaEvidence(video,[covers[0],covers[0]],options),/FRAME_COVER_DIRECTION_MISMATCH/);
 const channels=await captureMediaEvidence(video,[covers[0]],{requiredDirections:['vertical']});
 await assertMediaEvidence(channels);
 const evidence=await captureMediaEvidence(video,covers,options);
 await assertMediaEvidence(evidence);
 fs.writeFileSync(path.join(root,'review/media-proof.json'),JSON.stringify(evidence));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
"""
            def capture():
                return subprocess.run(['node','-e',script,str(helper),str(p)],capture_output=True,text=True)
            self.assertNotEqual(capture().returncode,0)
            proof="""
import {previewBuildVersion,previewRecordPath,writeArtifactRecord} from './cli/lib/artifact-contract.mjs';
const root=process.argv[1];writeArtifactRecord(previewRecordPath(root,'check'),
 {schema_version:1,version:previewBuildVersion(root),result:'pass'});
"""
            subprocess.run(['node','--input-type=module','-e',proof,str(p)],cwd=ROOT,check=True,capture_output=True)
            for stage in ['VISUAL','PREVIEW']:
                for extra in [[],['--closing-status','已确认']]:
                    result=run_glm(['advance','--to',stage,*extra],p)
                    self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            valid=capture()
            self.assertEqual(valid.returncode,0,valid.stdout+valid.stderr)
            record=json.loads((p/'review/media-proof.json').read_text())
            self.assertTrue(record['managed'])
            (p/'renders/cover_vertical.jpg').write_bytes(b'replaced-cover')
            check="const fs=require('node:fs'),m=require(process.argv[1]);m.assertMediaEvidence(JSON.parse(fs.readFileSync(process.argv[2]))).catch(e=>{console.error(e.message);process.exitCode=1;});"
            failed=subprocess.run(['node','-e',check,str(helper),str(p/'review/media-proof.json')],capture_output=True,text=True)
            self.assertNotEqual(failed.returncode,0)
            self.assertIn('MEDIA_CHANGED',failed.stderr)


if __name__=='__main__':unittest.main()
