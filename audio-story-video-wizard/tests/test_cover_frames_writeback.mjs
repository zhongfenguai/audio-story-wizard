/**
 * 封面选帧写回（2026-10-26 立，ep036 实案）：
 * `glm cover --at-v 6 --at-h 6` 出图正确，但 episode.yaml 停在默认 6.5 ——
 * 交付页与 `glm status` 读 yaml，于是审核人拿 6.5s 去核一张实为 6s 的封面。
 * 产物与配置脱节比缺功能更坏：它看起来是「已用 6s」，记录里却是 6.5s。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { patchCoverFramesBlock } from '../cli/lib/cover-output.mjs';

function mkroot(yaml) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-coverframes-'));
  fs.writeFileSync(path.join(root, 'episode.yaml'), yaml, 'utf8');
  return root;
}

const BASE = [
  'episode: ep000',
  'title: "第0集·测试书"',
  'publish:',
  '  platform: douyin',
  '  cover_style: video-frame',
  '  cover_frames:',
  '    vertical:',
  '      at: 6.5',
  '      crop: null',
  '    horizontal:',
  '      at: 6.5',
  '      crop: null',
  'tools:',
  '  bench_root: /tmp/x',
  '',
].join('\n');

test('patchCoverFramesBlock: 改横竖秒数，其余字节与注释原样保留', () => {
  const yaml = [
    '# 顶部注释要活下来',
    BASE.replace('  platform: douyin', '  platform: douyin   # 行内注释也要活下来'),
    '# 尾部注释',
  ].join('\n');
  const root = mkroot(yaml);
  const ok = patchCoverFramesBlock(root, { vertical: { at: 6 }, horizontal: { at: 6 } });
  assert.equal(ok, true);

  const after = fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8');
  assert.match(after, /vertical:\n\s+at: 6\n/);
  assert.match(after, /horizontal:\n\s+at: 6\n/);
  assert.doesNotMatch(after, /at: 6\.5/);
  assert.match(after, /# 顶部注释要活下来/);
  assert.match(after, /# 行内注释也要活下来/);
  assert.match(after, /# 尾部注释/);
  // 其它行不变（除被替换的两行 at）
  const beforeLines = yaml.split('\n').filter((l) => !/^\s+at:/.test(l));
  const afterLines = after.split('\n').filter((l) => !/^\s+at:/.test(l));
  assert.deepEqual(afterLines, beforeLines);
});

test('patchCoverFramesBlock: 横竖可以是不同秒数，互不影响', () => {
  const root = mkroot(BASE);
  assert.equal(patchCoverFramesBlock(root, { vertical: { at: 6.2 }, horizontal: { at: 6.9 } }), true);
  const after = fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8');
  assert.match(after, /vertical:\n\s+at: 6\.2\n\s+crop: null/);
  assert.match(after, /horizontal:\n\s+at: 6\.9\n\s+crop: null/);
});

test('patchCoverFramesBlock: 只给一版时不把另一版改成别的值', () => {
  const root = mkroot(BASE);
  assert.equal(patchCoverFramesBlock(root, { vertical: { at: 7 } }), true);
  const after = fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8');
  assert.match(after, /vertical:\n\s+at: 7\n/);
  assert.match(after, /horizontal:\n\s+at: 6\.5\n/);
});

test('patchCoverFramesBlock: 写 crop 数组与复位 null', () => {
  const root = mkroot(BASE);
  assert.equal(patchCoverFramesBlock(root, { vertical: { at: 6, crop: [0, 240, 1080, 1440] } }), true);
  let after = fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8');
  assert.match(after, /crop: \[0, 240, 1080, 1440\]/);

  assert.equal(patchCoverFramesBlock(root, { vertical: { at: 6, crop: null } }), true);
  after = fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8');
  assert.doesNotMatch(after, /crop: \[/);
  assert.match(after, /vertical:\n\s+at: 6\n\s+crop: null/);
});

test('patchCoverFramesBlock: 结构不认识时返回 false，不破坏文件', () => {
  const flow = mkroot('episode: ep000\npublish:\n  cover_frames: {vertical: {at: 6.5}, horizontal: {at: 6.5}}\n');
  const before = fs.readFileSync(path.join(flow, 'episode.yaml'), 'utf8');
  assert.equal(patchCoverFramesBlock(flow, { vertical: { at: 6 } }), false);
  assert.equal(fs.readFileSync(path.join(flow, 'episode.yaml'), 'utf8'), before);

  const none = mkroot('episode: ep000\npublish:\n  platform: douyin\n');
  assert.equal(patchCoverFramesBlock(none, { vertical: { at: 6 } }), false);
});

test('patchCoverFramesBlock: 缺文件返回 false', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-nofile-'));
  assert.equal(patchCoverFramesBlock(root, { vertical: { at: 6 } }), false);
});
