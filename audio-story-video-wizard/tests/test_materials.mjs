import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareMaterials, auditMaterials, readMaterials, materialVerdict } from '../cli/lib/materials.mjs';
import { EPISODE_DEFAULTS, defaultEpisode, resolveColorBaseline } from '../cli/lib/project.mjs';
import { visualPlan, auditAssets } from '../cli/lib/assets.mjs';
import { hashFile } from '../cli/lib/cache.mjs';

function fixture(t, { images = 2 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-materials-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'assets', 'covers'), { recursive: true });
  for (const n of [1, 2]) fs.writeFileSync(path.join(root, 'assets', 'covers', `${n}.jpg`), `cover-${n}`);
  const episode = defaultEpisode('example', '测试');
  // 这些用例专测 hybrid(实拍+图) 的取料语义;默认已改 static,这里显式开 hybrid。
  episode.visual.mode = 'hybrid';
  episode.visual.material_source = 'quark';
  episode.visual.min_image_count = images;
  episode.visual.images = images;
  const calls = [];
  const request = (command, options) => {
    calls.push({ command, options });
    if (command === 'index') return { pages: 3, complete: true, items: options.kind === 'video'
      ? [{ fid: 'v1', kind: 'video' }] : [{ fid: 'low', kind: 'image' }, ...Array.from({ length: images }, (_, i) => ({ fid: `i${i}`, kind: 'image' }))] };
    const file = path.join(options.output, `${options.target}.${options.target === 'v1' ? 'mp4' : 'jpg'}`);
    fs.mkdirSync(options.output, { recursive: true }); fs.writeFileSync(file, `media-${options.target}`);
    return { path: file };
  };
  const verdict = (file) => ({ ok: !file.includes('low.'), errors: file.includes('low.') ? ['有效尺寸不足'] : [], width: 2000, height: 3000, duration: 15, color: { hue: 170, value: 0.5, sat: 0.3 } });
  const dependencies = { request, verdict, color: () => ({ hue: 170 }), contact: () => {}, ledger: path.join(root, 'ledger.md') };
  return { root, episode, calls, dependencies };
}

const log = { info() {} };

test('书目和分类不影响默认色域或取料缺口，演练不访问网络和写文件', (t) => {
  const f = fixture(t);
  const before = fs.readdirSync(f.root);
  const first = prepareMaterials(f.root, f.episode, { 'dry-run': true }, log, f.dependencies);
  f.episode.book = { name: '另一种题材' }; f.episode.visual.motif_pack = 'sunset';
  const second = prepareMaterials(f.root, f.episode, { 'dry-run': true }, log, f.dependencies);
  assert.deepEqual(first, second);
  assert.equal(resolveColorBaseline(f.episode).palette, EPISODE_DEFAULTS.visual.color_palette);
  assert.equal(f.calls.length, 0); assert.deepEqual(fs.readdirSync(f.root), before);
});

test('空目录直接从夸克补齐，低清图拒收后继续选择，重跑不重复下载和记账', (t) => {
  const f = fixture(t);
  prepareMaterials(f.root, f.episode, {}, log, f.dependencies);
  const plan = visualPlan(f.root, f.episode);
  assert.equal(plan.selectedClips.length, 1); assert.equal(plan.selectedImages.length, 2);
  assert.equal(readMaterials(f.root).assets.find((entry) => entry.source_id === 'low').status, 'rejected');
  assert.equal(auditMaterials(f.root, f.episode).errors.length, 0);
  const count = f.calls.length, ledger = fs.readFileSync(f.dependencies.ledger, 'utf8');
  prepareMaterials(f.root, f.episode, {}, log, f.dependencies);
  assert.equal(f.calls.length, count);
  assert.equal(fs.readFileSync(f.dependencies.ledger, 'utf8'), ledger);
  assert.ok(!fs.existsSync(path.join(f.root, 'visual', 'prompts.json')));
});

test('来源指纹支持文件更名，并拒绝内容篡改与重复素材', (t) => {
  const f = fixture(t); prepareMaterials(f.root, f.episode, {}, log, f.dependencies);
  const file = visualPlan(f.root, f.episode).selectedImages[0];
  const renamed = path.join(path.dirname(file), 'renamed.jpg'); fs.renameSync(file, renamed);
  assert.deepEqual(auditMaterials(f.root, f.episode).errors, []);
  fs.copyFileSync(renamed, path.join(path.dirname(file), 'duplicate.jpg'));
  assert.ok(auditMaterials(f.root, f.episode).errors.some((error) => error.includes('重复')));
  fs.writeFileSync(renamed, 'tampered');
  assert.ok(auditMaterials(f.root, f.episode).errors.some((error) => error.includes('来源')));
});

test('图片不足保留已选视频和明确缺口，不改模式或自动调用其他源', (t) => {
  const f = fixture(t);
  const original = f.dependencies.request;
  f.dependencies.request = (command, options) => command === 'index' && options.kind === 'image'
    ? { pages: 60, complete: false, stop_reason: 'budget', items: [] } : original(command, options);
  assert.throws(() => prepareMaterials(f.root, f.episode, {}, log, f.dependencies), /素材准备未完成/);
  assert.equal(f.episode.visual.mode, 'hybrid');
  assert.equal(visualPlan(f.root, f.episode).selectedClips.length, 1);
  assert.equal(readMaterials(f.root).searches.at(-1).complete, false);
});

test('未知分辨率必须实测；横向低清图片不能靠裁切放大通过', (t) => {
  const fixtureData = fixture(t);
  const file = path.join(fixtureData.root, 'image.jpg');
  fs.writeFileSync(file, Buffer.from([255,216,255,224,0,0,0,0,0,0,0,0]));
  const info = { width: 1920, height: 1080 };
  const result = materialVerdict(file, 'image', defaultEpisode('example', 'test'), {
    inspect: () => info, color: () => ({ hue: 170, value: 0.5, sat: 0.3 }),
  });
  assert.ok(result.errors.some((error) => error.includes('有效尺寸')));
});

test('池外有可验真的来源记录可通过，来源不依赖本地缓存同名文件', () => {
  const result = auditAssets({ clips: [{ name: 'renamed.mp4', width: 1920, height: 1080 }], episode: 'ep100', minCount: 1,
    sourceRecords: [{ file: 'visual/clips/renamed.mp4', id: 'quark:example', width: 1920, height: 1080 }] });
  assert.deepEqual(result.errors, []);
});

test('已选暖色皮肤在没有显式调色板时保持暖调，与检索分类无关', () => {
  const episode = { visual: { skin: 'faded-film-warm', motif_pack: 'sea' } };
  assert.equal(resolveColorBaseline(episode).palette, 'warm');
  episode.visual.motif_pack = 'urban';
  assert.equal(resolveColorBaseline(episode).palette, 'warm');
});

test('旧集可按既有规则恢复，新集仍要求每个正式素材都有来源证据', (t) => {
  const f = fixture(t, { images: 1 });
  prepareMaterials(f.root, f.episode, {}, log, f.dependencies);
  const manifest = readMaterials(f.root);
  manifest.assets = manifest.assets.filter((entry) => entry.kind === 'video');
  fs.writeFileSync(path.join(f.root, 'visual/materials.json'), JSON.stringify(manifest));
  assert.ok(auditMaterials(f.root, f.episode).errors.some((error) => error.includes('来源')));
  delete f.episode.visual.material_source;
  assert.deepEqual(auditMaterials(f.root, f.episode).errors, []);
});


test('拒收当前索引批次后，在同一次准备中续查后续目录', (t) => {
  const f = fixture(t, { images: 1 });
  const original = f.dependencies.request;
  let batches = 0;
  f.dependencies.request = (command, options) => {
    if (command === 'index' && options.kind === 'image') {
      batches += 1;
      if (batches === 1) return { pages: 1, complete: false, continuation: { queue: [] }, items: [{ fid: 'low', kind: 'image' }] };
      assert.ok(options.cursor_file);
      return { pages: 1, complete: true, items: [{ fid: 'i0', kind: 'image' }] };
    }
    return original(command, options);
  };
  prepareMaterials(f.root, f.episode, {}, log, f.dependencies);
  assert.equal(batches, 2);
  assert.equal(visualPlan(f.root, f.episode).selectedImages.length, 1);
});

test('正式选用后使用台账写入失败，重跑恢复记录且不再下载', (t) => {
  const f = fixture(t, { images: 1 });
  fs.writeFileSync(f.dependencies.ledger, '');
  fs.chmodSync(f.dependencies.ledger, 0o444);
  try {
    assert.throws(() => prepareMaterials(f.root, f.episode, {}, log, f.dependencies), /使用记录提交失败/);
    assert.equal(visualPlan(f.root, f.episode).selectedClips.length, 1);
    assert.equal(readMaterials(f.root).assets.find((entry) => entry.source_id === 'v1').status, 'selected');
  } finally { fs.chmodSync(f.dependencies.ledger, 0o644); }
  prepareMaterials(f.root, f.episode, {}, log, f.dependencies);
  assert.equal(visualPlan(f.root, f.episode).selectedImages.length, 1);
  assert.equal(f.calls.filter((call) => call.command === 'fetch' && call.options.target === 'v1').length, 1);
});
