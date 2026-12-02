import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveBgmRef, findBgmFile, readBgmManifest, patchBgmBlock, cmdBgm, bgmConfigForTrack,
  BGM_ROOT, BGM_SEARCH_DIRS, BGM_VOL_FALLBACK,
} from '../cli/lib/bgm.mjs';
import { defaultEpisode, saveEpisode, loadEpisode } from '../cli/lib/project.mjs';

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const tmpYaml = (text) => {
  const root = tmpDir('glm-bgm-');
  fs.writeFileSync(path.join(root, 'episode.yaml'), text);
  return root;
};
const readYaml = (root) => fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8');
const absOf = (t) => (path.isAbsolute(t.file) ? t.file : path.join(BGM_ROOT, t.file));
const SFX_DIR = path.join(BGM_ROOT, '..', 'sfx');
const HAS_DEFAULT_SFX = fs.existsSync(path.join(SFX_DIR, 'old-old-love-1038.mp3'));
const CANDIDATE_DIR = path.join(BGM_ROOT, 'candidates');
const HAS_CANDIDATES = fs.existsSync(CANDIDATE_DIR)
  && fs.readdirSync(CANDIDATE_DIR).some((f) => /\.(mp3|wav|m4a)$/i.test(f));
const HAS_BGM_ASSETS = HAS_DEFAULT_SFX && HAS_CANDIDATES;

// ---------------------------------------------------------------- 解析规则

test('resolveBgmRef: 裸名落到 assets/sfx（默认 track 的实际位置）', { skip: !HAS_DEFAULT_SFX }, () => {
  const abs = resolveBgmRef(null, 'old-old-love-1038.mp3');
  assert.ok(abs, '裸名必须能解析 —— 默认 EPISODE_DEFAULTS 就是这种形态');
  assert.ok(abs.endsWith('assets/sfx/old-old-love-1038.mp3'), abs);
  assert.equal(resolveBgmRef(null, 'old-old-love-1038'), abs, '不带扩展名应自动补 .mp3');
});

test('resolveBgmRef: candidates/ 前缀落到曲库，而不是 sfx/candidates', { skip: !HAS_CANDIDATES }, () => {
  const abs = resolveBgmRef(null, 'candidates/05-sacred-play-secret-place.mp3');
  assert.ok(abs, '候选曲必须能解析');
  assert.equal(abs, path.join(BGM_ROOT, 'candidates', '05-sacred-play-secret-place.mp3'));
});

test('resolveBgmRef: 分集目录优先于曲库', () => {
  const root = tmpDir('glm-bgm-root-');
  fs.writeFileSync(path.join(root, 'local.mp3'), 'x');
  assert.equal(resolveBgmRef(root, 'local.mp3'), path.join(root, 'local.mp3'));
});

test('resolveBgmRef: 绝对路径与不存在/空值', { skip: !HAS_CANDIDATES }, () => {
  const abs = path.join(BGM_ROOT, 'candidates', '01-track-in-time-piano.mp3');
  assert.equal(resolveBgmRef(null, abs), abs);
  assert.equal(resolveBgmRef(null, 'definitely-not-here.mp3'), null);
  assert.equal(resolveBgmRef(null, ''), null);
  assert.equal(resolveBgmRef(null, null), null);
});

test('findBgmFile 只搜曲库 —— 授权曲目返回 null，不能拿它判"本集引用是否可解析"', { skip: !HAS_BGM_ASSETS }, () => {
  // 这条锁的是 2026-10-23 审查发现的 bug：check 曾用 findBgmFile 解析 episode 引用，
  // 而授权曲住在 assets/sfx，于是现役 27 集全部误报 exit 2。
  assert.equal(findBgmFile('old-old-love-1038.mp3'), null);
  assert.ok(findBgmFile('05-sacred-play-secret-place'));
  assert.ok(BGM_SEARCH_DIRS.includes('candidates'));
});

// ---------------------------------------------------------------- 清单自洽

test('manifest: 每首 track_ref 都能解析，且与 file 指向同一文件', { skip: !HAS_BGM_ASSETS }, () => {
  const doc = readBgmManifest();
  assert.ok(doc.tracks.length >= 10, `曲库只有 ${doc.tracks.length} 首`);
  for (const t of doc.tracks) {
    assert.ok(t.track_ref, `${t.id} 缺 track_ref（use 会把 ../ 形态写进老集）`);
    const viaRef = resolveBgmRef(null, t.track_ref);
    assert.equal(viaRef, absOf(t), `${t.id}: track_ref=${t.track_ref} 解析到 ${viaRef}`);
    assert.ok(fs.existsSync(absOf(t)), `${t.id} 文件不存在：${t.file}`);
    assert.equal(typeof t.volume, 'number', `${t.id} 缺 volume 定标`);
  }
});

test('manifest: 曲库不携带授权/发布状态字段（2026-10-24 用户裁决：全部本地资源）', () => {
  const doc = readBgmManifest();
  for (const t of doc.tracks) {
    for (const k of ['publish_safe', 'license', 'role', 'feasible']) {
      assert.ok(!(k in t), `${t.id} 仍带 ${k} —— 授权标签已废除，不该再长回来`);
    }
    // track_ref 形态约定仍在：曲库根下的曲写裸名，candidates/ 的写目录前缀，都不带 ..
    assert.ok(!t.track_ref.includes('..'), `${t.id} 的 track_ref 不该带 ..：${t.track_ref}`);
    if (!t.file.startsWith('candidates/')) {
      assert.ok(!t.track_ref.includes('/'), `${t.id} 曲库根下的曲应写裸名：${t.track_ref}`);
    }
  }
});

test('manifest: bytes 校验位与磁盘一致（文件被换/截断必须能被 check 抓到）', { skip: !HAS_BGM_ASSETS }, () => {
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

test('pickRandomBgm: 随机池只含垫得住的曲、排除上一集同款、多次抽取均合法（2026-10-24 机制）', { skip: !HAS_BGM_ASSETS }, async () => {
  const { pickRandomBgm, readBgmManifest, resolveBgmRef } = await import('../cli/lib/bgm.mjs');
  const doc = readBgmManifest();
  const quiet = new Set(doc.tracks.filter((t) => Number(t.gain_db ?? 0) > 15).map((t) => t.id));
  const prevRef = 'candidates/07-qifengle-piano.mp3';
  const seen = new Set();
  for (let i = 0; i < 200; i += 1) {
    const drawn = pickRandomBgm(prevRef);
    assert.ok(drawn, '随机池不该为空');
    assert.ok(!quiet.has(drawn.track.id), `抽中垫不住的曲：${drawn.track.id}`);
    assert.notEqual(drawn.track.id, '07-qifengle-piano', '不该抽中上一集同款');
    assert.equal(typeof drawn.track.volume, 'number', `抽中未定标的曲：${drawn.track.id}`);
    assert.ok(fs.existsSync(resolveBgmRef(null, drawn.track.track_ref)), `抽中的曲文件缺失：${drawn.track.id}`);
    seen.add(drawn.track.id);
  }
  // 池内每首都可能被抽到（200 次抽不满 6+ 首说明实现有偏）
  assert.ok(seen.size >= Math.min(6, drawn_pool_size(doc)), `随机分布可疑：200 次只抽到 ${seen.size} 首`);
  function drawn_pool_size(m) {
    return m.tracks.filter((t) => Number(t.gain_db ?? 0) <= 15
      && t.track_ref !== prevRef).length;
  }
});

test('defaultEpisode: --no-random-bgm 的默认曲也跟 manifest 定标（不再回 1.0）', () => {
  const ep = defaultEpisode('ep999', '示例');
  const t = readBgmManifest().tracks.find((x) => x.id === 'old-old-love-1038');
  assert.ok(t, 'manifest 必须有默认曲 old-old-love');
  assert.equal(ep.audio.bgm.track, 'old-old-love-1038.mp3');
  assert.equal(ep.audio.bgm.volume, t.volume);
  assert.equal(ep.audio.bgm.gain_db, t.gain_db);
  assert.equal(ep.audio.bgm.ritual_swell_db, 0);
  assert.equal(ep.audio.bgm.ritual_flash_boost_db, 0);
});

test('bgmConfigForTrack: 每曲带 ritual/peak；热曲 peak -6.5、普通曲 -4', () => {
  const doc = readBgmManifest();
  const hot = doc.tracks.find((t) => t.id === '01-track-in-time-piano');
  const cool = doc.tracks.find((t) => t.id === '07-qifengle-piano');
  const h = bgmConfigForTrack(hot, {});
  assert.equal(h.patch.ritual_swell_db, 0);
  assert.equal(h.patch.ritual_flash_boost_db, 0);
  assert.equal(h.peak, -6.5);
  assert.equal(h.patch.tail_devoice, null);
  const c = bgmConfigForTrack(cool, {});
  assert.equal(c.patch.ritual_swell_db, 0);
  assert.equal(c.patch.ritual_flash_boost_db, 0);
  assert.equal(c.peak, -4);
});

test('cmdBgm use: 写 track/ritual/peak，且不改视觉段', () => {
  const root = tmpDir('glm-bgm-use-');
  try {
    saveEpisode(root, defaultEpisode('ep999', '示例'));
    const before = readYaml(root);
    assert.match(before, /^visual:/m);
    const log = { info(){}, ok(){}, warn(){} };
    const code = cmdBgm(root, { positional: ['use', '01-track-in-time-piano'], flags: {} }, log);
    assert.equal(code, 0);
    const ep = loadEpisode(root);
    const manifestTrack = readBgmManifest().tracks.find((t) => t.id === '01-track-in-time-piano');
    assert.equal(ep.audio.bgm.track, 'candidates/01-track-in-time-piano.mp3');
    assert.equal(ep.audio.bgm.volume, manifestTrack.volume);
    assert.equal(ep.audio.bgm.gain_db, manifestTrack.gain_db);
    assert.equal(ep.audio.bgm.ritual_swell_db, 0);
    assert.equal(ep.audio.bgm.ritual_flash_boost_db, 0);
    assert.equal(ep.audio.bgm.tail_devoice, null);
    assert.equal(ep.audio.peak_tamer_threshold_db, -6.5);
    assert.match(readYaml(root), /^visual:/m, 'visual 段不应被重写');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
