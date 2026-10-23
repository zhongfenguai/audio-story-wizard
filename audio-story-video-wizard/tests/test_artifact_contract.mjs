import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultEpisode, saveEpisode, stateCommand, statePath } from '../cli/lib/project.mjs';
import { previewInputs, recordPreviewBuild, previewBuildVersion, checkedPreviewVersion,
  previouslyApprovedPreviewVersion, previewRecordPath, writeArtifactRecord } from '../cli/lib/artifact-contract.mjs';
import { cmdRender } from '../cli/lib/commands.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-artifact-'));
  const result = stateCommand(['init', root, '--title', '示例', '--host', 'test']);
  assert.ok(result.ok, result.stderr);
  saveEpisode(root, defaultEpisode('sample', '示例'));
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), '示例文稿');
  fs.writeFileSync(path.join(root, 'renders', 'preview.mp4'), 'preview A');
  return root;
}

function machineProof(root) {
  // 这里只隔离版本门控，媒体是否合法由真实媒体测试验证。
  const version = recordPreviewBuild(root, previewInputs(root));
  writeArtifactRecord(previewRecordPath(root, 'check'), { schema_version: 1, version, result: 'pass' });
  return version;
}

function advance(root, stage, ...args) {
  return stateCommand(['advance', statePath(root), '--to', stage, ...args]);
}

test('没有构建与机检证据不能登记预览确认，失败不写状态', () => {
  const root = fixture();
  try {
    assert.ok(advance(root, 'VISUAL').ok);
    assert.ok(advance(root, 'VISUAL', '--closing-status', '已确认').ok);
    assert.ok(advance(root, 'PREVIEW').ok);
    const before = fs.readFileSync(statePath(root));
    assert.equal(advance(root, 'PREVIEW', '--closing-status', '已确认').status, 3);
    assert.deepEqual(fs.readFileSync(statePath(root)), before);
    recordPreviewBuild(root, previewInputs(root));
    assert.equal(advance(root, 'PREVIEW', '--closing-status', '已确认').status, 3);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('人工确认绑定版本，重建通过机检后仍需要重新确认', () => {
  const root = fixture();
  try {
    assert.ok(advance(root, 'VISUAL').ok);
    assert.ok(advance(root, 'VISUAL', '--closing-status', '已确认').ok);
    assert.ok(advance(root, 'PREVIEW').ok);
    const version = machineProof(root);
    assert.ok(advance(root, 'PREVIEW', '--closing-status', '已确认').ok);
    const state = JSON.parse(fs.readFileSync(statePath(root)));
    assert.equal(state.stage_history.at(-1).artifact_version, version);
    assert.ok(advance(root, 'FINAL_RENDER').ok);
    fs.writeFileSync(path.join(root, 'renders', 'preview.mp4'), 'preview B');
    machineProof(root);
    assert.equal(advance(root, 'FINAL_RENDER').status, 3);
    assert.throws(() => cmdRender(root, { flags: {} }, {}), /尚未人工验收/);
    assert.ok(advance(root, 'PREVIEW').ok);
    assert.ok(advance(root, 'FINAL_RENDER', '--closing-status', '已确认').ok);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('配置、配音、字幕、素材增删和预览替换都会使证据过期', () => {
  const mutations = [
    (root) => { const ep=defaultEpisode('sample','示例'); ep.visual.canvas='720x1280'; saveEpisode(root,ep); },
    (root) => fs.writeFileSync(path.join(root, 'audio', 'sample.mp3'), 'new voice'),
    (root) => fs.writeFileSync(path.join(root, 'subtitles', 'sample.ass'), 'new subtitle'),
    (root) => fs.writeFileSync(path.join(root, 'visual', 'new.mp4'), 'new clip'),
    (root) => fs.unlinkSync(path.join(root, 'visual', 'old.mp4')),
    (root) => fs.writeFileSync(path.join(root, 'renders', 'preview.mp4'), 'different preview'),
  ];
  for (const mutate of mutations) {
    const root = fixture();
    try {
      fs.writeFileSync(path.join(root, 'visual', 'old.mp4'), 'old clip');
      machineProof(root);
      assert.ok(checkedPreviewVersion(root));
      mutate(root);
      assert.throws(() => checkedPreviewVersion(root), /已变化/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('构建期间变更输入不能提交版本记录', () => {
  const root = fixture();
  try {
    const inputs = previewInputs(root);
    fs.appendFileSync(path.join(root, 'SCRIPT.md'), '修改');
    assert.throws(() => recordPreviewBuild(root, inputs), /合成期间输入发生变化/);
    assert.throws(() => previewBuildVersion(root), /缺少构建版本/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('共享音轨与目录软链中的素材内容也绑定预览版本', () => {
  const root = fixture();
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-shared-'));
  try {
    const track = path.join(shared, 'track.wav');
    fs.writeFileSync(track, 'shared track');
    fs.writeFileSync(path.join(shared, 'clip.mp4'), 'shared clip');
    fs.symlinkSync(shared, path.join(root, 'visual', 'clips'), 'dir');
    const ep = defaultEpisode('sample', '示例');
    ep.audio.bgm = { track };
    saveEpisode(root, ep);
    machineProof(root);
    fs.writeFileSync(track, 'changed track');
    assert.throws(() => checkedPreviewVersion(root), /已变化/);
    machineProof(root);
    fs.writeFileSync(path.join(shared, 'clip.mp4'), 'changed clip');
    assert.throws(() => checkedPreviewVersion(root), /已变化/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(shared, { recursive: true, force: true });
  }
});

test('仅修改封面选帧与版式不使预览机检失效，修改实际源媒体仍会失效', () => {
  const root=fixture();
  try {
    const version=machineProof(root);
    const ep=defaultEpisode('sample','示例');
    ep.publish.cover_style='video-frame';
    ep.publish.cover_frames={vertical:{at:1},horizontal:{at:2}};
    ep.publish.cover_source='renders/preview.mp4';
    saveEpisode(root,ep);
    assert.equal(checkedPreviewVersion(root),version);
    fs.appendFileSync(path.join(root,'SCRIPT.md'),'新旁白');
    assert.throws(()=>checkedPreviewVersion(root),/已变化/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('过期放行只认曾经机检并人工确认过的那版预览', () => {
  const root = fixture();
  const readState = () => JSON.parse(fs.readFileSync(statePath(root)));
  try {
    assert.ok(advance(root, 'VISUAL').ok);
    assert.ok(advance(root, 'VISUAL', '--closing-status', '已确认').ok);
    assert.ok(advance(root, 'PREVIEW').ok);
    // 已构建但未机检、未验收：不能当作「过期」放行。
    recordPreviewBuild(root, previewInputs(root));
    assert.throws(() => previouslyApprovedPreviewVersion(root, readState()), /未通过机检/);
    // 机检通过但未人工确认：同样拦截。
    const version = machineProof(root);
    assert.throws(() => previouslyApprovedPreviewVersion(root, readState()), /尚未人工验收/);
    assert.ok(advance(root, 'PREVIEW', '--closing-status', '已确认').ok);
    // 构建输入变化后，正式门控失效，但已验收的那版仍可被显式放行。
    fs.writeFileSync(path.join(root, 'SCRIPT.md'), '改过的文稿');
    assert.throws(() => checkedPreviewVersion(root), /构建输入已变化/);
    assert.equal(previouslyApprovedPreviewVersion(root, readState()), version);
    // 预览文件本身被替换：不再是验收过的那一版。
    fs.writeFileSync(path.join(root, 'renders', 'preview.mp4'), 'preview B');
    assert.throws(() => previouslyApprovedPreviewVersion(root, readState()), /构建输入已变化/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
