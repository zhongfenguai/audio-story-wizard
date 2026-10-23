const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {captureMediaEvidence,assertMediaEvidence}=require('../media-evidence.cjs');

test('准备记录绑定视频与封面，发布前同名替换文件必须失效',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'publish-media-'));
  try {
    const video=path.join(root,'video.mp4'),cover=path.join(root,'cover.jpg');
    fs.writeFileSync(video,'video-v1');fs.writeFileSync(cover,'cover-v1');
    const evidence=await captureMediaEvidence(video,[cover]);
    await assertMediaEvidence(evidence);
    fs.writeFileSync(cover,'cover-v2');
    await assert.rejects(()=>assertMediaEvidence(evidence),/MEDIA_CHANGED/);
    fs.writeFileSync(cover,'cover-v1');fs.writeFileSync(video,'video-v2');
    await assert.rejects(()=>assertMediaEvidence(evidence),/MEDIA_CHANGED/);
    await assert.rejects(()=>assertMediaEvidence(null),/MEDIA_EVIDENCE_MISSING/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('选帧分集不允许平台智能封面或缺少当前版本的封面',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'publish-frame-'));
  try {
    fs.writeFileSync(path.join(root,'episode.yaml'),'publish:\n  cover_style: video-frame\n');
    const video=path.join(root,'video.mp4');fs.writeFileSync(video,'video');
    await assert.rejects(()=>captureMediaEvidence(video,[],{smartCover:true}),/FRAME_COVER_SMART_CONFLICT/);
    await assert.rejects(()=>captureMediaEvidence(video,[]),/FRAME_COVER_REQUIRED/);
    await assert.rejects(()=>captureMediaEvidence(video,[video],{requiredDirections:['vertical','horizontal']}),/FRAME_COVER_DIRECTIONS_REQUIRED/);
    await assert.rejects(()=>captureMediaEvidence(video,[video,null],{requiredDirections:['vertical','horizontal']}),/FRAME_COVER_DIRECTIONS_REQUIRED/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
