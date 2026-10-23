/**
 * 画面「机器感」护栏(2026-10-17 立)。
 *
 * 跑法:node audio-story-video-wizard/tests/test_motion_smoothness.mjs
 *
 * ── 为什么要有这个文件 ──────────────────────────────────────────────
 * 用户反馈「图片还是一抖一抖的,机器感很重」。逐帧拆对标(对标账号A《人性的弱点》)
 * 后定位到**两条独立根因**,都是我们自己的、不是素材的问题:
 *
 *   A. **zoompan 把裁剪窗口坐标取整到整像素** —— 缓推 z 1.00→1.10 跨 ~150 帧时,
 *      窗口每帧只挪 0.33 输出像素 ⇒ 连续几帧画面完全不动,然后"咯噔"跳 1 个整像素。
 *      修法:zoompan **之前**把输入放大 N 倍(visual.zoom_supersample,框架默认 3)。
 *      ep027 实测:开场 7.9s 内 ≥0.5px 跳帧 16 次 → 1 次(剩下那次是书封转场本身)。
 *
 *   B. **低帧率素材直接 `fps=30` 是复制帧** —— 24fps 素材在 30fps 时间轴上 3:2 抽拉,
 *      有的源帧显示 2 次、有的 1 次 ⇒ 逐帧差异忽大忽小 = 节奏不匀。
 *      修法:源帧率低于成片时用 `minterpolate:mi_mode=blend` 混合补帧(不是 mci,见源码注释)。
 *      ep027 实测:开场帧差变异系数 0.664 → 0.450,周期性 1.2~1.45 尖峰整段消失。
 *
 * 两条**都不会报错**:画面抖/不匀在成片里只有人眼能发现,`glm check` 也看不出来
 * (它是逐帧像素指标,不在任何既有判据里)。所以必须钉成可执行判据,
 * 拦的是"有人把参数调回旧值"或"新加的 zoompan 忘了上采样"。
 *
 * ⚠️ 判据盯**具体值 + 旧写法的字符串**:只断言"键存在"是拦不住回归的
 *    (把 zoom_supersample 写成 1 也能通过)—— 同 test_config_single_source 的教训。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EPISODE_DEFAULTS, defaultEpisode } from '../cli/lib/project.mjs';
import { buildAss } from '../cli/lib/media.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const CLI = fs.readFileSync(path.join(ROOT, 'cli', 'lib', 'commands.mjs'), 'utf8');
const RUNBOOK = fs.readFileSync(path.join(ROOT, 'references', 'production-runbook.md'), 'utf8');

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}

console.log('画面消抖 / 补帧');
// ── 1. 默认值必须是已验证过的数值 ──────────────────────────────────
check('visual.zoom_supersample === 3(1 = 退回旧行为,2 = 半程)',
  EPISODE_DEFAULTS.visual.zoom_supersample === 3,
  `实测 ${EPISODE_DEFAULTS.visual.zoom_supersample}`);
check('subtitle.progressive_char_s === 0.09(对标 0.08,留小屏可读性)',
  EPISODE_DEFAULTS.subtitle.progressive_char_s === 0.09,
  `实测 ${EPISODE_DEFAULTS.subtitle.progressive_char_s}`);
check('subtitle.progressive_char_s 不慢于 0.11(慢了就是"一字一蹦")',
  EPISODE_DEFAULTS.subtitle.progressive_char_s <= 0.11,
  `实测 ${EPISODE_DEFAULTS.subtitle.progressive_char_s}`);
check('subtitle.progressive_fade_ms === 90(≈3 帧,对标 3~4 帧)',
  EPISODE_DEFAULTS.subtitle.progressive_fade_ms === 90,
  `实测 ${EPISODE_DEFAULTS.subtitle.progressive_fade_ms}`);

// ── 2. 新集必须带出这三个键(防「只在某一集 yaml 里」)──────────────
const fresh = defaultEpisode();
check('glm init 出来的新集带 zoom_supersample',
  fresh.visual?.zoom_supersample === EPISODE_DEFAULTS.visual.zoom_supersample,
  `实测 ${fresh.visual?.zoom_supersample}`);
check('glm init 出来的新集带 progressive_char_s',
  fresh.subtitle?.progressive_char_s === EPISODE_DEFAULTS.subtitle.progressive_char_s,
  `实测 ${fresh.subtitle?.progressive_char_s}`);
check('glm init 出来的新集带 progressive_fade_ms',
  fresh.subtitle?.progressive_fade_ms === EPISODE_DEFAULTS.subtitle.progressive_fade_ms,
  `实测 ${fresh.subtitle?.progressive_fade_ms}`);

// ── 3. 旧写法必须已经消失(反向判据:改回去就被抓)─────────────────
const OLD_ZOOM_INPUTS = [
  'crop=${sw}:${sh}',                                                        // 正文图片段
  'scale=${Math.round(cw * 1.4)}:${Math.round(ch * 1.4)}:force_original_aspect_ratio=increase', // 铺垫/栏目语
  'const norm = `scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch}`;',     // 书封识别段
  // ⚠️ `cw * 1.3` 还有一处残留是**代码封面卡兜底**(slideleft 滚动,不走 zoompan),那条不用上采样。
];
for (const old of OLD_ZOOM_INPUTS) {
  check(`旧的非上采样 zoompan 输入已移除:${old.slice(0, 46)}…`, !CLI.includes(old));
}
check('zoompan 输入走 supersampled()(上采样尺寸 helper 在)', CLI.includes('function supersampled('));
check('正文段用 swSs/shSs 上采样', CLI.includes('const [swSs, shSs] = supersampled(sw, sh, zss)'));
check('开场段用 introSsW/introSsH 上采样', CLI.includes('supersampled(Math.round(cw * 1.4), Math.round(ch * 1.4), zss)'));
check('书名开窗/书封底用 cardSsW/cardSsH 上采样', CLI.includes('supersampled(cw, ch, zss)'));
check('兜底快切(走 zoompan 那条)用 flashSs 上采样',
  CLI.includes('supersampled(Math.round(cw * 1.3), Math.round(ch * 1.3), zss)'));

// ── 4. 补帧口径 ────────────────────────────────────────────────────
check('fpsNormalize() 存在', CLI.includes('function fpsNormalize('));
check('补帧用 blend 不用 mci(mci 慢一个量级且光流错误更伤画面)',
  CLI.includes('minterpolate=fps=${fps}:mi_mode=blend'));
check('补帧只认真视频容器(静图被误判成 25fps 会白做一遍)',
  /\\\.\(mp4\|mov\|mkv\|webm\|m4v\|mts\)/i.test(CLI));
check('补帧只在源**低于**目标时启用(源高于目标是正常抽帧)',
  CLI.includes('src < fps - 0.5'));

// ── 5. buildAss 实测:逐字间隔与淡入标签 ────────────────────────────
const cues = [
  { start: 0.0, end: 1.10, zh: '真正让人疲惫的', unit_id: 'u1' },
  { start: 1.30, end: 2.40, zh: '从来不是路途遥远', unit_id: 'u2' },
];
const assText = buildAss(cues, {
  width: 720, height: 1280, progressive: true,
  progressiveCharS: EPISODE_DEFAULTS.subtitle.progressive_char_s,
  progressiveFadeMs: EPISODE_DEFAULTS.subtitle.progressive_fade_ms,
  zhMaxChars: 12, zhMaxLines: 2,
});
const starts = [...assText.matchAll(/^Dialogue: 0,(\d+):(\d\d):(\d\d)\.(\d\d)/gm)]
  .map((m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 100);
const gaps = [];
for (let i = 1; i < starts.length; i += 1) {
  const g = starts[i] - starts[i - 1];
  if (g > 0.001 && g < 0.5) gaps.push(g);
}
check('ASS 里确实生成了逐字 Dialogue', gaps.length > 0, `实测 ${gaps.length} 个间隔`);
const median = gaps.length ? gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : 0;
check('逐字间隔 ≈ 配置的 0.09s(30fps 量化到 0.10 也不算错)',
  Math.abs(median - EPISODE_DEFAULTS.subtitle.progressive_char_s) <= 0.02, `实测 ${median.toFixed(3)}s`);
check('每字带 \\t( 淡入动画(硬切 = 机器感)', assText.includes('\\t(0,'));
check('淡入起始 alpha 是全透明(写在 \\t 前面,否则会先不透明闪一下)',
  assText.includes('{\\alpha&HFF&\\t(0,'));
// 短句兜底:句窗/字数 < 目标速度时不能让字出不完
const shortAss = buildAss([{ start: 0, end: 0.2, zh: '一句话', unit_id: 's1' }], {
  width: 720, height: 1280, progressive: true,
  progressiveCharS: EPISODE_DEFAULTS.subtitle.progressive_char_s,
  progressiveFadeMs: EPISODE_DEFAULTS.subtitle.progressive_fade_ms,
});
const shortEnds = [...shortAss.matchAll(/^Dialogue: 0,(\d+):(\d\d):(\d\d)\.(\d\d)/gm)]
  .map((m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 100);
check('短句(0.2s / 3 字)不超出句窗 —— 字必须出得完',
  shortEnds.length === 0 || Math.max(...shortEnds) <= 0.2 + 0.001,
  `最晚起点 ${Math.max(...shortEnds).toFixed(3)}s`);

// ── 6. glm check 有对应判据(参数被改回去要能被机检发现)───────────
check('check 会 warn「zoom_supersample < 2」', CLI.includes('visual.zoom_supersample=${zssCfg}(<2)'));
check('check 会实测并打出「字幕逐字节奏」', CLI.includes('字幕逐字节奏实测'));
check('check 会列出被补帧的低帧率素材', CLI.includes('已**混合补帧**'));

// ── 7. 文档口径 ────────────────────────────────────────────────────
check('runbook 记了这条(消抖 + 补帧)', RUNBOOK.includes('zoom_supersample')
  && RUNBOOK.includes('机器感'));

console.log(failed ? `\n✗ ${failed} 项未通过` : '\n✓ 全部通过');
process.exit(failed ? 1 : 0);
