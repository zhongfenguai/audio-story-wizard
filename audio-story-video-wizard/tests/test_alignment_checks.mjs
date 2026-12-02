import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { packagingParams, packagingDiff, loadEpisode } from '../cli/lib/project.mjs';
import { greenShareVerdict } from '../cli/lib/assets.mjs';
import { peopleIndex, enforcePeopleQuota } from '../cli/lib/pool.mjs';
import { meanAbsDiff, coverFramePixelDiff } from '../cli/lib/frame-cover.mjs';
import { cmdCheck } from '../cli/lib/commands.mjs';
import { run } from '../cli/lib/project.mjs';
import { ffmpegBin } from '../cli/lib/media.mjs';
import { recordPreviewBuild, previewInputs } from '../cli/lib/artifact-contract.mjs';
import { fileURLToPath } from 'node:url';

const EP033_DIR = process.env.GLM_TEST_EPISODE ||
  fileURLToPath(new URL('../../episodes/ep033', import.meta.url));

/** HSV → ffmpeg color 十六进制(测试素材生成用)。 */
function hsvHex(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return Math.max(0, Math.min(255, Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))))));
  };
  const hex = (x) => x.toString(16).padStart(2, '0');
  return `0x${hex(f(5))}${hex(f(3))}${hex(f(1))}`;
}
const GREEN_HUES = [80, 95, 110, 122, 134, 145, 152, 158, 155, 157];
const WARM_HUES = [25, 32, 40, 47, 53, 58, 36, 44, 22, 28];

function mockLog(sink = { errors: [], warnings: [] }) {
  return {
    info: () => {},
    warn: (msg) => sink.warnings.push(msg),
    err: (msg) => sink.errors.push(msg),
    ok: () => {},
    budget: {},
  };
}

test('packagingParams/packagingDiff: 只取 allowlist 键,逐键报差异', () => {
  const a = { visual: { canvas: '1080x1920', flash_slot_s: 0.12, motif_pack: 'sunset' }, subtitle: { max_chars: 12 } };
  const b = { visual: { canvas: '1080x1920', flash_slot_s: 0.15, motif_pack: 'example_pack' }, subtitle: { max_chars: 12 } };
  const pa = packagingParams(a);
  assert.ok(pa['visual.canvas'], 'allowlist 键被抽出');
  assert.equal(pa['visual.motif_pack'], undefined, '内容键(motif_pack)不入包装表');
  assert.equal(pa['visual.flash_covers'], 11, '缺键取 EPISODE_DEFAULTS 的生效值(inkflow 11 本)');
  const diff = packagingDiff(pa, packagingParams(b));
  assert.equal(diff.length, 1);
  assert.ok(diff[0].includes('visual.flash_slot_s'), diff[0]);
  assert.deepEqual(packagingDiff(packagingParams(a), packagingParams(a)), []);
});

/**
 * 2026-10-26 用户裁决「快闪时间固定就好，没那么复杂」：
 * flash_hold_s(识别段停住时长)随书名念白长度走，**不入** C5 恒定点表；
 * 快闪四把尺子(本数/刀距/转场/黑场)仍必须锁死 —— 它们分叉才是"换了节奏"。
 */
test('flash_hold_s 允许逐集不同(书名长短决定识别段),快闪四把尺子仍锁死', () => {
  const base = { visual: { flash_covers: 12, flash_slot_s: 0.1, flash_xfade_s: 0, flash_black_s: 0.2 } };
  const longerBook = { visual: { ...base.visual, flash_hold_s: 1.8 } };
  const shorterBook = { visual: { ...base.visual, flash_hold_s: 1.5 } };
  assert.deepEqual(packagingDiff(packagingParams(longerBook), packagingParams(shorterBook)), [],
    'flash_hold_s 不参与 C5 比对');
  assert.equal(packagingParams(longerBook)['visual.flash_hold_s'], undefined,
    'flash_hold_s 不在包装表里');
  for (const [key, value] of [['flash_covers', 16], ['flash_slot_s', 0.22],
    ['flash_xfade_s', 0.11], ['flash_black_s', 0]]) {
    const drift = { visual: { ...base.visual, flash_hold_s: 1.5, [key]: value } };
    const diff = packagingDiff(packagingParams(base), packagingParams(drift));
    assert.equal(diff.length, 1, `快闪尺子 ${key} 分叉必须被 C5 抓到`);
    assert.ok(diff[0].includes(`visual.${key}`), diff[0]);
  }
});

test('greenShareVerdict: 绿带 [70,160] 占比与 ≥50% 门槛', () => {
  const rows = [
    { name: 'a', hue: 88 }, { name: 'b', hue: 130 }, { name: 'c', hue: 70 },
    { name: 'd', hue: 160 }, { name: 'e', hue: 35 }, { name: 'f', hue: 200 },
  ];
  const v = greenShareVerdict(rows);
  assert.equal(v.green.length, 4);
  assert.ok(Math.abs(v.share - 4 / 6) < 1e-9);
  assert.equal(v.ok, true);
  assert.equal(greenShareVerdict(rows.slice(4)).ok, false, '0/2 绿 = 不达标');
  assert.equal(greenShareVerdict([]).ok, false, '无数据不判绿');
  assert.equal(greenShareVerdict([{ name: 'g', hue: 160.5 }]).green.length, 0, '带外上界');
});

test('enforcePeopleQuota: 尾部非人物项被同窗口人物素材原位替换', () => {
  const peopleOf = (e) => e.people || 0;
  const picked = [
    { file: 'a.jpg', people: 0 }, { file: 'b.jpg', people: 0 },
    { file: 'c.jpg', people: 1 }, { file: 'd.jpg', people: 0 },
  ];
  const eligible = [...picked, { file: 'p1.jpg', people: 2 }, { file: 'p2.jpg', people: 1 }];
  const out = enforcePeopleQuota({ picked, eligible, peopleOf, minPeople: 3 });
  assert.equal(out.filter((e) => peopleOf(e) >= 1).length, 3, '应凑满 3 个人物件');
  assert.equal(out[0].file, 'a.jpg', '头部最优解不受影响');
  assert.equal(out[2].file, 'c.jpg', '已有人物件保留原位');
  assert.ok(out[1].people >= 1 && out[3].people >= 1, '替换发生在尾部非人物位');
  assert.deepEqual(enforcePeopleQuota({ picked, eligible, peopleOf, minPeople: 1 }), picked, '已满足配额原样返回');
  const starved = enforcePeopleQuota({ picked, eligible: picked, peopleOf, minPeople: 3 });
  assert.equal(starved.filter((e) => peopleOf(e) >= 1).length, 1, '候选不足时能换几个换几个');
  assert.deepEqual(enforcePeopleQuota({ picked, eligible, peopleOf, minPeople: 0 }), picked, '配额 0 = 不启用');
});

test('peopleIndex: 池根目录 PEOPLE.json 按文件名建索引,坏文件跳过', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'people-idx-'));
  try {
    fs.mkdirSync(path.join(tmp, 'example_pack'));
    fs.writeFileSync(path.join(tmp, 'example_pack', 'PEOPLE.json'), JSON.stringify({ 'a.jpg': 2, 'b.jpg': 0, 'bad.jpg': 'x' }));
    fs.mkdirSync(path.join(tmp, 'empty'));
    const idx = peopleIndex(tmp);
    assert.equal(idx.get('a.jpg'), 2);
    assert.equal(idx.get('b.jpg'), 0);
    assert.equal(idx.has('bad.jpg'), false, '非数字标注不入索引');
    assert.equal(idx.size, 2);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('meanAbsDiff: 等长 RGB 缓冲逐字节均值差', () => {
  const a = Buffer.from([10, 20, 30, 40]);
  assert.equal(meanAbsDiff(a, a), 0);
  assert.ok(Math.abs(meanAbsDiff(a, Buffer.from([12, 20, 33, 48])) - 3.25) < 1e-9);
  assert.equal(meanAbsDiff(a, Buffer.from([1, 2, 3])), null, '长度不等返回 null');
});

test('coverFramePixelDiff: 同源同参重抽差 ≈0,换图后超 8/255 阈值', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-diff-test-'));
  try {
    const renders = path.join(tmp, 'renders');
    fs.mkdirSync(renders, { recursive: true });
    const src = path.join(renders, 'src.mp4');
    // 前 1s 红、后 1s 蓝 —— 两时刻画面截然不同,均值差必然拉满
    run(ffmpegBin(), ['-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=1080x1920:d=1',
      '-f', 'lavfi', '-i', 'color=c=blue:s=1080x1920:d=1',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[out]', '-map', '[out]',
      '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
    const crop = { x: 0, y: 0, w: 1080, h: 1440 };
    run(ffmpegBin(), ['-y', '-ss', '0.5', '-i', src, '-frames:v', '1',
      '-vf', 'crop=1080:1440:0:0,scale=1080:1440,setsar=1', '-q:v', '2',
      path.join(renders, 'cover_vertical.jpg')]);
    const record = { project_root: tmp, source: src, frames: { vertical: { at: 0.5, crop } } };
    const clean = coverFramePixelDiff(record);
    assert.deepEqual(clean.errors, [], `同帧重抽应一致: ${clean.errors.join(';')}`);
    assert.ok(clean.maxDiff < 8, `maxDiff ${clean.maxDiff} 应 < 8`);
    run(ffmpegBin(), ['-y', '-ss', '1.5', '-i', src, '-frames:v', '1',
      '-vf', 'crop=1080:1440:0:0,scale=1080:1440,setsar=1', '-q:v', '2',
      path.join(renders, 'cover_vertical.jpg')]);
    const stale = coverFramePixelDiff(record);
    assert.ok(stale.errors.length === 1 && stale.errors[0].includes('重新 glm cover'),
      `换帧应被拦: ${stale.errors.join(';')} / maxDiff=${stale.maxDiff}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

/**
 * 搭一个能过 cmdCheck 其余判据的最小集:static 模式(不碰台账)、8 张去重同系图、
 * 12 本本集书封。开场按真实 ep033 结构(legacy/sloganOn):旁白轴上 栏目语(0–1.0) →
 * 书名(3.25–4.19) → 钩子(4.77+),无平移。
 * signupShift = 报名段整体后移秒数(造 C3/C4 违规);covers 造 C1 缺段。
 */
function writeEpisode(root, { episode, covers = 12, signupShift = 0, colorWindow = false, palette = 'warm', flashHold = 1.8, flashSlot = 0.10, flashCovers = 12, audioS = null, coldOpenS = 0 } = {}) {
  for (const d of ['renders', 'audio', 'subtitles', 'visual/images', 'assets/covers']) {
    fs.mkdirSync(path.join(root, d), { recursive: true });
  }
  const hues = palette === 'green' ? GREEN_HUES : WARM_HUES;
  fs.writeFileSync(path.join(root, 'episode.yaml'), `
episode: ${episode}
title: 测试集
book:
  name: "自在独行"
  author: "贾平凹"
visual:
  mode: static
  images: 10
  min_image_count: 10
  canvas: '1080x1920'
  content_ratio: '3:4'
  color_palette: warm
  ${colorWindow ? 'color_window: [20, 240]\n  max_spread: 220' : 'max_spread: 90'}
  intro_slogan: 今天分享的是
  intro_style: classic
  intro_slogan_s: auto
  intro_word_s: 0
  flash_slot_s: ${flashSlot.toFixed(2)}
  flash_covers: ${flashCovers}
  flash_xfade_s: 0
  flash_black_s: 0.2
  flash_hold_s: ${flashHold.toFixed(2)}
  montage_s: auto
subtitle:
  bilingual: false
  max_chars: 12
audio:
  tail_s: 0
`);
  // 报名段(栏目语+书名)在轴上 = legacy 路径;每句 ≤12 字(字幕容量)
  // coldOpenS: 报名段之前的前置钩子(2026-10-30 裁决 B)。钩子句先念,报名整体后移。
  const s = signupShift + coldOpenS;
  const cues = [
    ...(coldOpenS > 0 ? [{ zh: '有一种累，叫记账单', start: 0, end: coldOpenS - 0.1 }] : []),
    { zh: '今天分享的是', start: 0 + s, end: 1.0 + s },
    { zh: '自在独行', start: 3.25 + s, end: 4.19 + s },
    { zh: '不合群的人', start: 4.77 + s, end: 6.0 + s },
    { zh: '心里早就退了群', start: 6.1 + s, end: 7.8 + s },
    { zh: '热闹是他们的', start: 7.9 + s, end: 9.2 + s },
    { zh: '独处是自己的清欢', start: 9.3 + s, end: 11.2 + s },
    { zh: '不是孤僻', start: 11.3 + s, end: 12.2 + s },
  ].map((c) => ({ ...c, text: c.zh }));
  const audioSeconds = audioS ?? (s > 0 ? 14.5 + coldOpenS : 12.3);
  fs.writeFileSync(path.join(root, 'audio', `${episode}.timing.json`), JSON.stringify(cues));
  fs.writeFileSync(path.join(root, 'subtitles', `${episode}.timing.json`),
    JSON.stringify(cues.map(({ zh, start, end }) => ({ zh, start, end }))));
  fs.writeFileSync(path.join(root, 'subtitles', `${episode}.ass`), [
    '[Script Info]', 'Title: t', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...cues.map((c) => {
      const ts = (v) => `0:00:${String(Math.floor(v)).padStart(2, '0')}.${String(Math.round((v % 1) * 100)).padStart(2, '0')}`;
      return `Dialogue: 0,${ts(c.start)},${ts(c.end)},Default,,0,0,0,,${c.zh}`;
    }),
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), `
# SCRIPT — 测试集

## 发布信息(不进旁白)

- 文案:不合群的人，心里早就退了群。热闹是他们的，独处才是自己的清欢。独来独往，不是孤僻，是与自己和解。一个人吃饭、走路回家的晚上，是你攒下的清醒。把热闹还回去，你本就不需要那么多观众。
- 标签:读书分享 文字共鸣 文学 情感共鸣 自在独行

## 旁白

### 节拍 1 · 报名

今天分享的是。[+2.2]自在独行。[+0.5]

### 节拍 2 · 钩子

不合群的人，心里早就退了群。[+0.5]热闹是他们的，独处才是自己的清欢。[+0.5]

### 节拍 3 · 认知

独来独往，不是孤僻，是与自己和解。[+0.5]一个人吃饭、走路回家的晚上，是你攒下的清醒。

### 节拍 4 · 收尾

把热闹还回去，你本就不需要那么多观众。
`);
  for (let i = 0; i < 10; i += 1) {
    run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', `color=c=${hsvHex(hues[i], 0.5, 0.5)}:s=1080x1920`, '-frames:v', '1',
      path.join(root, 'visual', 'images', `c${String(i + 1).padStart(2, '0')}.jpg`)]);
  }
  for (let i = 1; i <= covers; i += 1) {
    const name = i === covers ? `${String(i).padStart(2, '0')}_自在独行.jpg` : `${String(i).padStart(2, '0')}_别的书.jpg`;
    fs.writeFileSync(path.join(root, 'assets', 'covers', name), 'fake-cover');
  }
  run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', String(audioSeconds),
    path.join(root, 'audio', `${episode}.mp3`)]); // introPresentation 用它判开场是否启用
  run(ffmpegBin(), ['-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', String(audioSeconds + 0.1), '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p',
    path.join(root, 'renders', 'preview.mp4')]);
  recordPreviewBuild(root, previewInputs(root));
}

/** 前集 yaml = 复制本集的再改名,保证包装参数一致(可再叠加指定改键)。 */
function copyAlignedYaml(fromDir, toDir, overrides = {}) {
  let yaml = fs.readFileSync(path.join(fromDir, 'episode.yaml'), 'utf8');
  for (const [from, to] of Object.entries(overrides)) yaml = yaml.replace(from, to);
  fs.mkdirSync(toDir, { recursive: true });
  fs.writeFileSync(path.join(toDir, 'episode.yaml'), yaml);
}

test('cmdCheck: C1 四段齐/C3 进场 2.85s/C4 钩子 4.77s/C5 同参 —— 全过', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'alignment-checks-'));
  try {
    const ep034 = path.join(base, 'ep034');
    writeEpisode(ep034, { episode: 'ep034' });
    copyAlignedYaml(ep034, path.join(base, 'ep033'));
    const sink = { errors: [], warnings: [] };
    const code = cmdCheck(ep034, { flags: {} }, mockLog(sink));
    assert.equal(code, 0, `机检应通过,实际错误: ${sink.errors.join(' | ')}`);
    assert.ok(!sink.errors.some((e) => e.includes('C1')), 'C1 不应报');
    assert.ok(!sink.errors.some((e) => e.includes('C3')), 'C3 不应报');
    assert.ok(!sink.warnings.some((w) => w.includes('C4')), 'C4 不应警告');
    assert.ok(!sink.errors.some((e) => e.includes('C5')), 'C5 同参不应报');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('cmdCheck: 快闪缺本→C1、报名段后移→C3/C4、参数分叉→C5', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'alignment-checks-bad-'));
  try {
    const ep034a = path.join(base, 'a');
    writeEpisode(ep034a, { episode: 'ep034', covers: 6 });
    // 前集须声明 color_window 才算"同范式"可比(C5 口径),并留一处包装分叉
    copyAlignedYaml(ep034a, path.join(base, 'ep033'), {
      'flash_slot_s: 0.10': 'flash_slot_s: 0.15',
      'max_spread: 90': 'color_window: [20, 240]\n  max_spread: 220',
    });
    const sinkA = { errors: [], warnings: [] };
    cmdCheck(ep034a, { flags: {} }, mockLog(sinkA));
    assert.ok(sinkA.errors.some((e) => e.includes('C1') && e.includes('6/12')), `C1 应报书封不足: ${sinkA.errors.join(' | ')}`);
    assert.ok(sinkA.errors.some((e) => e.includes('C5') && e.includes('flash_slot_s')), `C5 应报分叉: ${sinkA.errors.join(' | ')}`);
    assert.ok(!sinkA.errors.some((e) => e.includes('C3')), '书封 6 本时快闪缩短,书名卡仍早进,C3 不应报');

    // 2026-10-30 裁决 B(钩子前置):报名段后移不再算违规 —— 它就是"前置钩子"的形态。
    const ep034b = path.join(base, 'b');
    writeEpisode(ep034b, { episode: 'ep034', signupShift: 3.0 });
    const sinkB = { errors: [], warnings: [] };
    cmdCheck(ep034b, { flags: {} }, mockLog(sinkB));
    assert.ok(!sinkB.errors.some((e) => e.includes('C3')), `报名段后移不该报 C3: ${sinkB.errors.join(' | ')}`);
    assert.ok(!sinkB.warnings.some((w) => w.includes('C4')), `C4 应按相对报名起点判,不该出带: ${sinkB.warnings.join(' | ')}`);
    // 但这一段没有任何人声 → A2 必须报"静默铺垫"
    assert.ok(sinkB.warnings.some((w) => w.includes('A2')), `A2 应报静默铺垫: ${sinkB.warnings.join(' | ')}`);

    // C3 仍然要能抓到"识别段被拖长":flash_hold_s 4.6s → 书名卡相对报名起点 > 4.5s
    const ep034c = path.join(base, 'c');
    writeEpisode(ep034c, { episode: 'ep034', covers: 16, flashCovers: 16, flashSlot: 0.22, audioS: 20 });
    const sinkC = { errors: [], warnings: [] };
    cmdCheck(ep034c, { flags: {} }, mockLog(sinkC));
    assert.ok(sinkC.errors.some((e) => e.includes('C3')), `识别段拖长应报 C3: ${sinkC.errors.join(' | ')}`);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('cmdCheck: 钩子前置(2026-10-30 裁决 B) —— 报名段后移仍全绿,A1 记录冷开时长', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'alignment-cold-'));
  try {
    const dir = path.join(base, 'ep034');
    writeEpisode(dir, { episode: 'ep034', coldOpenS: 2.8 });
    copyAlignedYaml(dir, path.join(base, 'ep033'));
    const sink = { errors: [], warnings: [] };
    const code = cmdCheck(dir, { flags: {} }, mockLog(sink));
    assert.equal(code, 0, `钩子前置应通过,实际: ${sink.errors.join(' | ')}`);
    assert.ok(!sink.errors.some((e) => e.includes('C3')), `C3 应按相对报名起点判: ${sink.errors.join(' | ')}`);
    assert.ok(!sink.warnings.some((w) => w.includes('C4')), `C4 应按相对报名起点判: ${sink.warnings.join(' | ')}`);
    assert.ok(!sink.warnings.some((w) => w.includes('A2')), `冷开有人声,不该报 A2: ${sink.warnings.join(' | ')}`);
    assert.ok(!sink.warnings.some((w) => w.includes('A1 前置钩子') && w.includes('上限')), '2.8s 未超 5s 上限');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('cmdCheck: 前置钩子超过 5s 要报 A1', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'alignment-cold-long-'));
  try {
    const dir = path.join(base, 'ep034');
    writeEpisode(dir, { episode: 'ep034', coldOpenS: 6.0, audioS: 24 });
    copyAlignedYaml(dir, path.join(base, 'ep033'));
    const sink = { errors: [], warnings: [] };
    cmdCheck(dir, { flags: {} }, mockLog(sink));
    assert.ok(sink.warnings.some((w) => w.includes('A1') && w.includes('上限')), `应报 A1 超长: ${sink.warnings.join(' | ')}`);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('cmdCheck: C6a 全绿过闸/全金提醒(绿不是硬指标)/未声明 color_window 的存量集不受影响', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'alignment-c6-'));
  try {
    const green = path.join(base, 'a');
    const gold = path.join(base, 'b');
    const legacy = path.join(base, 'c');
    writeEpisode(green, { episode: 'ep034', colorWindow: true, palette: 'green' });
    writeEpisode(gold, { episode: 'ep034', colorWindow: true, palette: 'warm' });
    writeEpisode(legacy, { episode: 'ep034', colorWindow: false, palette: 'warm' });
    const sinkGreen = { errors: [], warnings: [] };
    cmdCheck(green, { flags: {} }, mockLog(sinkGreen));
    assert.ok(!sinkGreen.errors.some((e) => e.includes('C6a')), `全绿素材 C6a 不应报: ${sinkGreen.errors.join(' | ')}`);
    const sinkGold = { errors: [], warnings: [] };
    cmdCheck(gold, { flags: {} }, mockLog(sinkGold));
    assert.ok(sinkGold.warnings.some((e) => e.includes('C6a')), `全金素材应触发 C6a 提醒: ${sinkGold.warnings.join(' | ')}`);
    const sinkLegacy = { errors: [], warnings: [] };
    cmdCheck(legacy, { flags: {} }, mockLog(sinkLegacy));
    assert.ok(!sinkLegacy.errors.some((e) => e.includes('C6a')), '未声明 color_window 的存量集不应触发 C6a');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('packagingParams 覆盖 ep033 实集的键,bgm 曲目不入包装表', { skip: !fs.existsSync(EP033_DIR) }, () => {
  const ep = loadEpisode(EP033_DIR);
  const params = packagingParams(ep);
  assert.equal(params['visual.canvas'], '1080x1920');
  assert.equal(params['visual.watermark_en'], '— SAMPLE READS BOOKS —');
  assert.equal(params['visual.intro_card_fade_s'], 1.05, '未显式写的键也要取生效默认值');
  assert.equal(params['publish.tags_classify']?.length, 4);
  assert.equal(params['audio.bgm'], undefined, 'bgm 曲目是内容键,不入包装表');
});
