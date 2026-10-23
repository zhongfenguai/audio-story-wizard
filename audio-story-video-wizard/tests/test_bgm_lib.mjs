import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveBgmRef, findBgmFile, readBgmManifest, patchBgmBlock,
  BGM_ROOT, BGM_SEARCH_DIRS, BGM_VOL_FALLBACK,
} from '../cli/lib/bgm.mjs';

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const tmpYaml = (text) => {
  const root = tmpDir('glm-bgm-');
  fs.writeFileSync(path.join(root, 'episode.yaml'), text);
  return root;
};
const readYaml = (root) => fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8');
const absOf = (t) => (path.isAbsolute(t.file) ? t.file : path.join(BGM_ROOT, t.file));

// ---------------------------------------------------------------- 解析规则

test('resolveBgmRef: 裸名落到 assets/sfx（默认 track 的实际位置）', () => {
  const abs = resolveBgmRef(null, 'old-old-love-1038.mp3');
  assert.ok(abs, '裸名必须能解析 —— 默认 EPISODE_DEFAULTS 就是这种形态');
  assert.ok(abs.endsWith('assets/sfx/old-old-love-1038.mp3'), abs);
  assert.equal(resolveBgmRef(null, 'old-old-love-1038'), abs, '不带扩展名应自动补 .mp3');
});

test('resolveBgmRef: candidates/ 前缀落到曲库，而不是 sfx/candidates', () => {
  const abs = resolveBgmRef(null, 'candidates/05-sacred-play-secret-place.mp3');
  assert.ok(abs, '候选曲必须能解析');
  assert.equal(abs, path.join(BGM_ROOT, 'candidates', '05-sacred-play-secret-place.mp3'));
});

test('resolveBgmRef: 分集目录优先于曲库', () => {
  const root = tmpDir('glm-bgm-root-');
  fs.writeFileSync(path.join(root, 'local.mp3'), 'x');
  assert.equal(resolveBgmRef(root, 'local.mp3'), path.join(root, 'local.mp3'));
});

test('resolveBgmRef: 绝对路径与不存在/空值', () => {
  const abs = path.join(BGM_ROOT, 'candidates', '01-track-in-time-piano.mp3');
  assert.equal(resolveBgmRef(null, abs), abs);
  assert.equal(resolveBgmRef(null, 'definitely-not-here.mp3'), null);
  assert.equal(resolveBgmRef(null, ''), null);
  assert.equal(resolveBgmRef(null, null), null);
});

test('findBgmFile 只搜曲库 —— 授权曲目返回 null，不能拿它判"本集引用是否可解析"', () => {
  // 这条锁的是 2026-10-23 审查发现的 bug：check 曾用 findBgmFile 解析 episode 引用，
  // 而授权曲住在 assets/sfx，于是现役 27 集全部误报 exit 2。
  assert.equal(findBgmFile('old-old-love-1038.mp3'), null);
  assert.ok(findBgmFile('05-sacred-play-secret-place'));
  assert.ok(BGM_SEARCH_DIRS.includes('candidates'));
});

// ---------------------------------------------------------------- 清单自洽

test('manifest: 每首 track_ref 都能解析，且与 file 指向同一文件', () => {
  const doc = readBgmManifest();
  assert.ok(doc.tracks.length >= 16, `曲库只有 ${doc.tracks.length} 首`);
  for (const t of doc.tracks) {
    assert.ok(t.track_ref, `${t.id} 缺 track_ref（use 会把 ../ 形态写进老集）`);
    const viaRef = resolveBgmRef(null, t.track_ref);
    assert.equal(viaRef, absOf(t), `${t.id}: track_ref=${t.track_ref} 解析到 ${viaRef}`);
    assert.ok(fs.existsSync(absOf(t)), `${t.id} 文件不存在：${t.file}`);
    assert.equal(typeof t.volume, 'number', `${t.id} 缺 volume 定标`);
    assert.equal(typeof t.publish_safe, 'boolean', `${t.id} 缺 publish_safe`);
  }
});

test('manifest: 授权曲目的 track_ref 是裸名（不写 ../sfx/）', () => {
  const doc = readBgmManifest();
  for (const t of doc.tracks.filter((x) => x.publish_safe)) {
    assert.ok(!t.track_ref.includes('..'), `${t.id} 的 track_ref 不该带 ..：${t.track_ref}`);
    assert.ok(!t.track_ref.includes('/'), `${t.id} 的授权曲应写裸名：${t.track_ref}`);
  }
});

test('manifest: bytes 校验位与磁盘一致（文件被换/截断必须能被 check 抓到）', () => {
  const doc = readBgmManifest();
  for (const t of doc.tracks) {
    const size = fs.statSync(absOf(t)).size;
    assert.equal(typeof t.bytes, 'number', `${t.id} 缺 bytes 校验位`);
    assert.equal(t.bytes, size, `${t.id}: 清单 ${t.bytes}B ≠ 磁盘 ${size}B`);
  }
});

// ---------------------------------------------------------------- 写盘

test('patchBgmBlock: 只改 bgm 块，注释与其它段原样保留', () => {
  const src = `# 顶注释
audio:
  target_lufs: -14
  bgm:
    # 这段注释记录定标依据，不能被抹掉
    # 第二行也一样
    track: old-old-love-1038.mp3
    volume: 1.0
  sfx:
    intro: a.mp3
subtitle:
  bilingual: true
`;
  const root = tmpYaml(src);
  const ok = patchBgmBlock(root, {
    track: 'candidates/05-sacred-play-secret-place.mp3', volume: 0.86, tail_devoice: null,
  });
  assert.equal(ok, true);
  const out = readYaml(root);
  assert.match(out, /# 这段注释记录定标依据，不能被抹掉/);
  assert.match(out, /# 第二行也一样/);
  assert.match(out, /track: candidates\/05-sacred-play-secret-place\.mp3/);
  assert.match(out, /volume: 0\.86/);
  assert.match(out, /tail_devoice: null/);
  assert.match(out, /intro: a\.mp3/, 'sfx 段不能被碰');
  assert.match(out, /bilingual: true/, 'subtitle 段不能被碰');
  // 只多了一行（新增 tail_devoice），不是整份重写
  assert.equal(out.split('\n').length, src.split('\n').length + 1);
});

test('patchBgmBlock: 已有键就替换，不新增重复行', () => {
  const src = `audio:
  bgm:
    track: a.mp3
    volume: 1
    gain_db: 11
`;
  const root = tmpYaml(src);
  assert.equal(patchBgmBlock(root, { track: 'b.mp3', volume: 0.5, gain_db: 0 }), true);
  const out = readYaml(root);
  assert.equal(out.match(/^    track:/gm).length, 1);
  assert.equal(out.match(/^    gain_db:/gm).length, 1);
  assert.match(out, /track: b\.mp3/);
  assert.match(out, /gain_db: 0/);
});

test('patchBgmBlock: 结构不认（无 bgm 块 / flow 写法）返回 false 供调用方回退', () => {
  const noBgm = tmpYaml('audio:\n  target_lufs: -14\nsubtitle:\n  bilingual: true\n');
  assert.equal(patchBgmBlock(noBgm, { track: 'x.mp3' }), false);

  const flow = tmpYaml('audio:\n  bgm: { track: a.mp3, volume: 1 }\n');
  assert.equal(patchBgmBlock(flow, { track: 'b.mp3' }), false);
});

// ---------------------------------------------------------------- 常量单一来源

test('混音链与 check 共用同一个兜底比例，不再各写一个数', () => {
  const src = fs.readFileSync(new URL('../cli/lib/commands.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('BGM_VOL_FALLBACK'), 'commands.mjs 应引用共享常量');
  assert.ok(!/bgmCfg\.volume \?\? 0\.23/.test(src), '不该再硬编码 0.23');
  assert.equal(BGM_VOL_FALLBACK, 0.23, '兜底值本身保持不变（老集行为不能变）');
});
