import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readOpeningManifest, resolveOpening, OPENING_MANIFEST } from '../cli/lib/brand.mjs';
import { resolveIntroClip, resolveIntroPlan } from '../cli/lib/commands.mjs';

const manifest = readOpeningManifest();
const BRAND_CLIP = (() => {
  try { return resolveIntroClip('/tmp', { visual: {} }); } catch { return null; }
})();
const HAS_BRAND_CLIP = Boolean(BRAND_CLIP && fs.existsSync(BRAND_CLIP));

test('品牌清单存在且字段完整', () => {
  assert.ok(manifest, `缺 ${OPENING_MANIFEST}`);
  assert.match(manifest.clip, /\.mp4$/);
  assert.ok(manifest.out > manifest.in, 'out 必须大于 in');
  assert.ok(manifest.out - manifest.in <= 8, '开场窗口不该超过 8s(钩子≤5s + 报名约 1.5s,留余量)');
});

test('分集没写任何键 → 用品牌值', () => {
  const p = resolveOpening({ visual: {} }, manifest);
  assert.equal(p.source, 'brand');
  assert.equal(p.clip, manifest.clip);
  assert.equal(p.in, manifest.in);
  assert.equal(p.ignoredEpisodeValue, null);
});

test('分集偷偷写了别的素材 → 被忽略,并记录下来告警', () => {
  const p = resolveOpening({ visual: { intro_clip: 'river/mixkit_2187.mp4' } }, manifest);
  assert.equal(p.source, 'brand');
  assert.equal(p.clip, manifest.clip, '品牌值必须赢');
  assert.equal(p.ignoredEpisodeValue, 'river/mixkit_2187.mp4', '要能报出被忽略了什么');
});

test('分集写的是同一个值 → 不算分叉', () => {
  const p = resolveOpening({ visual: { intro_clip: manifest.clip } }, manifest);
  assert.equal(p.source, 'brand');
  assert.equal(p.ignoredEpisodeValue, null);
});

test('显式 brand_override: true 才允许覆盖', () => {
  const p = resolveOpening({ visual: { brand_override: true, intro_clip: 'river/mixkit_2187.mp4', intro_clip_in: 2, intro_clip_out: 5 } }, manifest);
  assert.equal(p.source, 'episode');
  assert.equal(p.clip, 'river/mixkit_2187.mp4');
  assert.equal(p.in, 2);
  assert.equal(p.out, 5);
});

test('品牌清单缺失 → 退回分集配置(兼容老环境)', () => {
  const tmp = path.join(fs.mkdtempSync(path.join('/tmp', 'brand-')), 'opening.json');
  assert.equal(readOpeningManifest(tmp), null);
  const p = resolveOpening({ visual: { intro_clip: 'river/mixkit_2187.mp4' } }, null);
  assert.equal(p.source, 'episode');
  assert.equal(p.clip, 'river/mixkit_2187.mp4');
});

test('resolveIntroClip 能解析品牌素材到真实文件', { skip: !HAS_BRAND_CLIP }, () => {
  const hit = resolveIntroClip('/tmp', { visual: {} });
  assert.ok(hit && fs.existsSync(hit), `解析失败: ${hit}`);
  assert.ok(hit.includes('江南开场'), `应指向江南素材: ${hit}`);
});

test('resolveIntroPlan 带回窗口与来源', { skip: !HAS_BRAND_CLIP }, () => {
  const plan = resolveIntroPlan('/tmp', { visual: {} });
  assert.equal(plan.source, 'brand');
  assert.equal(plan.in, manifest.in);
  assert.equal(plan.out, manifest.out);
  assert.ok(plan.file && fs.existsSync(plan.file));
});

test('架构约束:没有任何分集在未声明 brand_override 时自带 intro_clip', async () => {
  const fsx = await import('node:fs');
  const px = await import('node:path');
  const { loadEpisode } = await import('../cli/lib/project.mjs');
  const episodesDir = px.resolve(import.meta.dirname, '..', '..', 'episodes');
  const dirs = fsx.existsSync(episodesDir)
    ? fsx.readdirSync(episodesDir).filter((d) => /^ep\d{3}$/.test(d)) : [];
  const offenders = [];
  for (const d of dirs) {
    const root = px.join(episodesDir, d);
    if (!fsx.existsSync(px.join(root, 'episode.yaml'))) continue;
    const ep = loadEpisode(root);
    const hasClip = ep.visual?.intro_clip !== undefined && String(ep.visual.intro_clip).trim() !== '';
    if (hasClip && ep.visual?.brand_override !== true) offenders.push(d);
  }
  assert.deepEqual(offenders, [], `这些集私自定义了 intro_clip 却没写 brand_override: ${offenders.join(', ')}`);
});

test('架构约束:品牌素材文件必须真实存在,且所有集解析到同一个', { skip: !HAS_BRAND_CLIP }, async () => {
  const fsx = await import('node:fs');
  const px = await import('node:path');
  const { loadEpisode } = await import('../cli/lib/project.mjs');
  const { resolveOpening } = await import('../cli/lib/brand.mjs');
  const resolved = resolveIntroClip('/tmp', { visual: {} });
  assert.ok(fsx.existsSync(resolved), `品牌素材不存在: ${resolved}`);

  const episodesDir = px.resolve(import.meta.dirname, '..', '..', 'episodes');
  const dirs = fsx.existsSync(episodesDir) ? fsx.readdirSync(episodesDir).filter((d) => /^ep\d{3}$/.test(d)) : [];
  const clips = new Set();
  for (const d of dirs) {
    const root = px.join(episodesDir, d);
    if (!fsx.existsSync(px.join(root, 'episode.yaml'))) continue;
    clips.add(resolveOpening(loadEpisode(root), manifest).clip);
  }
  assert.equal(clips.size, 1, `不同集解析出了不同开场: ${[...clips].join(' / ')}`);
  assert.deepEqual([...clips], [manifest.clip]);
});

test('架构约束:正文默认纯图(一个作品 = 1 条品牌视频 + 多张图)', async () => {
  const { EPISODE_DEFAULTS } = await import('../cli/lib/project.mjs');
  assert.equal(EPISODE_DEFAULTS.visual.mode, 'static',
    '正文默认必须是 static(纯图);hybrid 会让作品多出一条实拍视频');
  assert.ok(EPISODE_DEFAULTS.visual.min_image_count >= 10, '纯图模式下图片下限不能低于 10');
});
