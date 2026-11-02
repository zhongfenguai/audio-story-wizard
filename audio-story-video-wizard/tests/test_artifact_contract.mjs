import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { defaultEpisode, saveEpisode, stateCommand, statePath } from '../cli/lib/project.mjs';
import { previewInputs, recordPreviewBuild, previewBuildVersion, checkedPreviewVersion,
  previouslyApprovedPreviewVersion, previewInputDrift, previewRecordPath, writeArtifactRecord,
  isLinkedFile, isSameFile } from '../cli/lib/artifact-contract.mjs';
import { hashFile } from '../cli/lib/cache.mjs';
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

function previewInputs_fp(root, inputs) {
  // 用与 recordPreviewBuild 相同的口径算整体指纹（键排序后 sha256）
  const canonical = Object.fromEntries(Object.keys(inputs).sort().map((k) => [k, inputs[k]]));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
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

test('输入变化不再作废验收，只记成漂移提示；成片被替换才拦截', () => {
  // 2026-10-27 裁决：版本只绑成片字节。改配置/配音/字幕/素材 → 只提示；
  // 换掉 preview.mp4 本身 → 必须重新 check 并验收。
  const inputMutations = [
    (root) => { const ep=defaultEpisode('sample','示例'); ep.visual.canvas='720x1280'; saveEpisode(root,ep); },
    (root) => fs.writeFileSync(path.join(root, 'audio', 'sample.mp3'), 'new voice'),
    (root) => fs.writeFileSync(path.join(root, 'subtitles', 'sample.ass'), 'new subtitle'),
    (root) => fs.writeFileSync(path.join(root, 'visual', 'new.mp4'), 'new clip'),
    (root) => fs.unlinkSync(path.join(root, 'visual', 'old.mp4')),
  ];
  for (const mutate of inputMutations) {
    const root = fixture();
    try {
      fs.writeFileSync(path.join(root, 'visual', 'old.mp4'), 'old clip');
      machineProof(root);
      const before = checkedPreviewVersion(root);
      mutate(root);
      assert.equal(checkedPreviewVersion(root), before, '输入漂移不得作废已机检的验收对象');
      assert.equal(previewInputDrift(root).stale, true, '漂移必须被记下来，供人判断要不要重出');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
  const root = fixture();
  try {
    machineProof(root);
    assert.ok(checkedPreviewVersion(root));
    fs.writeFileSync(path.join(root, 'renders', 'preview.mp4'), 'different preview');
    assert.throws(() => checkedPreviewVersion(root), /成片已替换/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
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

test('共享音轨与目录软链中的素材变化记为漂移，不直接作废验收', () => {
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
    const version = machineProof(root);
    fs.writeFileSync(track, 'changed track');
    assert.equal(checkedPreviewVersion(root), version, '换曲只提示，不动已验收的成片版本');
    assert.ok(previewInputDrift(root).changed.some((key) => key.endsWith('track.wav')), '漂移清单要点出共享音轨');
    fs.writeFileSync(path.join(shared, 'clip.mp4'), 'changed clip');
    assert.ok(previewInputDrift(root).changed.some((key) => key.endsWith('clip.mp4')), '漂移清单要点出软链素材');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(shared, { recursive: true, force: true });
  }
});

test('仅修改封面选帧与版式不使预览机检失效，改源媒体只记漂移', () => {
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
    assert.equal(checkedPreviewVersion(root),version);
    assert.ok(previewInputDrift(root).changed.some((key)=>key.endsWith('SCRIPT.md')),'改稿要出现在漂移清单');
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('验收凭据认旧口径版本号，只要它指向同一份成片字节', () => {
  const root = fixture();
  const readState = () => JSON.parse(fs.readFileSync(statePath(root)));
  try {
    assert.ok(advance(root, 'VISUAL').ok);
    assert.ok(advance(root, 'VISUAL', '--closing-status', '已确认').ok);
    assert.ok(advance(root, 'PREVIEW').ok);
    // 已构建但未机检、未验收：不能放行。
    recordPreviewBuild(root, previewInputs(root));
    assert.throws(() => previouslyApprovedPreviewVersion(root, readState()), /未通过机检/);
    // 机检通过但未人工确认：同样拦截。
    const version = machineProof(root);
    assert.throws(() => previouslyApprovedPreviewVersion(root, readState()), /尚未人工验收/);
    assert.ok(advance(root, 'PREVIEW', '--closing-status', '已确认').ok);
    // 输入漂移不再影响门控，验收仍然成立。
    fs.writeFileSync(path.join(root, 'SCRIPT.md'), '改过的文稿');
    assert.equal(checkedPreviewVersion(root), version);
    assert.equal(previouslyApprovedPreviewVersion(root, readState()), version);
    // 预览文件本身被替换：不再是验收过的那一版。
    fs.writeFileSync(path.join(root, 'renders', 'preview.mp4'), 'preview B');
    assert.throws(() => previouslyApprovedPreviewVersion(root, readState()), /成片已替换/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---------- 2026-10-26 存储治理：链接态安全 ----------

test('软链与硬链都能被识别为链接态，普通文件不算', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-link-'));
  try {
    const base = path.join(root, 'base.mp4');
    const soft = path.join(root, 'soft.mp4');
    const hard = path.join(root, 'hard.mp4');
    const plain = path.join(root, 'plain.mp4');
    fs.writeFileSync(base, 'MASTER');
    fs.symlinkSync(base, soft);
    fs.linkSync(base, hard);
    fs.writeFileSync(plain, 'OTHER');
    assert.equal(isLinkedFile(soft), true, '软链必须识别');
    assert.equal(isLinkedFile(hard), true, '硬链必须识别');
    assert.equal(isLinkedFile(plain), false, '普通文件不应误判');
    // 同一 inode 判定覆盖软链与硬链
    assert.equal(isSameFile(base, soft), true);
    assert.equal(isSameFile(base, hard), true);
    assert.equal(isSameFile(base, plain), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('链接态预览的 sha256 与母带一致，构建指纹不因链接化而变化', () => {
  const root = fixture();
  try {
    const master = path.join(root, 'renders', 'sample.mp4');
    const preview = path.join(root, 'renders', 'preview.mp4');
    fs.copyFileSync(preview, master);
    const fingerprintBefore = JSON.stringify(previewInputs(root));
    const version = recordPreviewBuild(root, previewInputs(root));
    // 预览改符号链接指向母带：这是清理工具的 --relink 行为
    fs.rmSync(preview);
    fs.symlinkSync('sample.mp4', preview);
    assert.equal(hashFile(preview), hashFile(master), '软链后内容必须一致');
    assert.equal(JSON.stringify(previewInputs(root)), fingerprintBefore, '输入指纹不应变化');
    assert.equal(previewBuildVersion(root), version, '构建版本不应变化');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('硬链预览在重新合成前被解除，不会就地改写母带', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-noclobber-'));
  try {
    const master = path.join(root, 'master.mp4');
    const preview = path.join(root, 'preview.mp4');
    fs.writeFileSync(master, 'MASTER-CONTENT');
    fs.linkSync(master, preview);
    // 模拟 assemble 的防护：是链接就先解除
    if (isLinkedFile(preview)) fs.unlinkSync(preview);
    // 解除后写预览，母带不受影响
    fs.writeFileSync(preview, 'NEW-PREVIEW');
    assert.equal(fs.readFileSync(master, 'utf8'), 'MASTER-CONTENT', '母带必须保持原样');
    assert.equal(fs.readFileSync(preview, 'utf8'), 'NEW-PREVIEW');
    // 反证：若不解除，就地写会污染母带
    fs.unlinkSync(preview);
    fs.linkSync(master, preview);
    fs.writeFileSync(preview, 'CLOBBERED');
    assert.equal(fs.readFileSync(master, 'utf8'), 'CLOBBERED', '这证明解除防护是必需的');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('素材断链不使指纹计算崩溃，按成员缺失判定为已变化', () => {
  const root = fixture();
  try {
    const imagesDir = path.join(root, 'visual', 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    const poolFile = path.join(root, 'pool-source.jpg');
    fs.writeFileSync(poolFile, 'IMGDATA');
    const link = path.join(imagesDir, 'linked.jpg');
    fs.symlinkSync(poolFile, link);
    const before = previewInputs(root);
    // 池被移走 → 断链
    fs.rmSync(poolFile);
    // 不应抛 ENOENT，而应把这一项记为缺失
    const after = previewInputs(root);
    const diff = Object.keys(after).filter((k) => before[k] !== after[k]);
    assert.ok(diff.length > 0, '断链必须体现为指纹变化，才能让下游判过期');
    assert.ok(diff.some((k) => k.endsWith('linked.jpg')), '变化的应是断链那一项');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('配音试听留档不进指纹：删了不判过期，但改 mp3 仍判过期', () => {
  const root = fixture();
  try {
    const audio = path.join(root, 'audio');
    fs.mkdirSync(audio, { recursive: true });
    fs.writeFileSync(path.join(audio, 'sample.mp3'), 'MP3DATA');
    const take = path.join(audio, 'sample.mp3.u7.seed3.content-review.wav');
    fs.writeFileSync(take, 'TAKE');
    fs.writeFileSync(`${take}.json`, '{}');
    const rejected = path.join(audio, 'sample.mp3.u9.rejected.wav');
    fs.writeFileSync(rejected, 'REJ');

    const before = previewInputs(root);
    // 试听留档本就不该出现在指纹里
    assert.ok(!Object.keys(before).some((k) => /content-review|rejected/.test(k)),
      '试听/淘汰留档不应计入预览指纹');

    // 删掉它们，指纹不变（这才是「可直接清理」的前提）
    fs.rmSync(take); fs.rmSync(`${take}.json`); fs.rmSync(rejected);
    assert.equal(previewInputs_fp(root, before), previewInputs_fp(root, previewInputs(root)),
      '删除试听留档后指纹必须不变');

    // 但真正进片的 mp3 一变，必须判过期
    fs.writeFileSync(path.join(audio, 'sample.mp3'), 'MP3-CHANGED');
    assert.notEqual(previewInputs_fp(root, before), previewInputs_fp(root, previewInputs(root)),
      '改 mp3 必须体现为指纹变化');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('预览与母片逐字节相同时，重合成后应恢复为软链（省一份完整视频）', async () => {
  const { relinkPreviewIfDuplicated } = await import('../cli/lib/commands.mjs');
  assert.equal(typeof relinkPreviewIfDuplicated, 'function', 'helper 需导出才可回归');
  const root = fixture();
  try {
    const master = path.join(root, 'renders', 'sample.mp4');
    const preview = path.join(root, 'renders', 'preview.mp4');
    fs.writeFileSync(master, 'SAME');
    fs.writeFileSync(preview, 'SAME');           // 实体副本，内容相同
    relinkPreviewIfDuplicated(root, 'sample', preview);
    assert.ok(fs.lstatSync(preview).isSymbolicLink(), '同内容应改回软链');
    assert.equal(hashFile(preview), hashFile(master), '换链后内容不变');

    // 内容不同则必须保留实体
    fs.rmSync(preview); fs.writeFileSync(preview, 'DIFFERENT');
    relinkPreviewIfDuplicated(root, 'sample', preview);
    assert.ok(!fs.lstatSync(preview).isSymbolicLink(), '内容不同不得换链');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
