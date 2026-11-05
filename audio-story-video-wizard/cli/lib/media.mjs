/**
 * 音视频底座:ffmpeg / ffprobe 封装、SRT 与 ASS 生成、中文断句。
 * 所有错误都以异常抛出 —— "错误写成断言"而不是写在散文里。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, ttsPython, EPISODE_DEFAULTS, SKILL_ROOT } from './project.mjs';

// ---------------------------------------------------------------- 二进制定位
//
// 本机 PATH 上没有 ffmpeg / ffprobe(2026-10-01 实测),只有 python 的
// imageio-ffmpeg 包自带的一个 ffmpeg 二进制(v7.1),而且它**不含 ffprobe**。
// 所以:ffmpeg 走「环境变量 → PATH → imageio 自带」;
//       ffprobe 的功能用 `ffmpeg -i` 的输出解析自实现(实测能拿到
//       duration / 分辨率 / 编码 / 有无音频流,字段够用)。
//
// 想换回完整版:brew install ffmpeg,然后 export GLM_FFMPEG=/opt/homebrew/bin/ffmpeg
let _ffmpegBin = null;
export function ffmpegBin() {
  if (_ffmpegBin) return _ffmpegBin;
  const env = process.env.GLM_FFMPEG;
  if (env && fs.existsSync(env)) return (_ffmpegBin = env);
  if (run('ffmpeg', ['-version']).ok) return (_ffmpegBin = 'ffmpeg');
  try {
    const r = run(ttsPython('imageio_ffmpeg'), ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']);
    const p = (r.stdout || '').trim().split('\n').pop();
    if (r.ok && p && fs.existsSync(p)) return (_ffmpegBin = p);
  } catch { /* 落到下面的统一报错 */ }
  throw new Error(
    '找不到 ffmpeg。任选一种:\n' +
    '  1) brew install ffmpeg(完整版,自带 ffprobe)\n' +
    '  2) export GLM_FFMPEG=/绝对路径/ffmpeg\n' +
    '  3) pip install imageio-ffmpeg(本机已装,默认就走这条)'
  );
}

// ---------------------------------------------------------------- 线程上限
//
// ffmpeg/x264 默认吃满全部核心 —— 渲染期间风扇拉满、机器没法干别的(2026-10-24
// ep033 实测:一遍终编把所有核打满 ~81s)。
//
// 🔴 2026-10-26 默认值从 `核数-2` 降到 `核数/2`:`-filter_threads N` 与 `-threads N`
// 是**两套**线程池,同一进程里会叠加。8 核机上 N=6 就是 6+6=12 线程,实测 load 打到
// 10.30 —— 上限写了等于没写。取一半(8 核 → 4,合计约 8 线程)才真正留出余量。
// 想要更快:GLM_FFMPEG_THREADS=N 覆盖,=0 不设限(赶时间出母片可用)。
export function ffmpegThreads() {
  const env = Number(process.env.GLM_FFMPEG_THREADS);
  if (Number.isFinite(env)) return env > 0 ? Math.floor(env) : 0;
  return Math.max(2, Math.floor(os.cpus().length / 2));
}

/**
 * 全局滤镜线程参数(简单/复杂滤镜图共用,位置不限)。
 *
 * 对外导出:素材测色 / 封面体检 / 解码体检这些**跑在自己进程里的** ffmpeg 也要贴,
 * 否则取料阶段会绕过上限偷偷打满(2026-10-26 复核发现四个调用点都没贴)。
 */
export function filterThreadArgs() {
  const n = ffmpegThreads();
  return n > 0 ? ['-filter_threads', String(n), '-filter_complex_threads', String(n)] : [];
}

/** `-threads N`:编码趟贴输出文件(输出选项),解码/分析趟贴 -i(输入选项)。 */
export function threadArgs() {
  const n = ffmpegThreads();
  return n > 0 ? ['-threads', String(n)] : [];
}

export function ffmpeg(args) {
  const threads = threadArgs();
  const head = ['-hide_banner', '-loglevel', 'error', '-y', ...filterThreadArgs()];
  // 末参是输出文件(全部编码调用都是这个形态)时把 -threads 贴过去;
  // 末参是 `-` 的分析趟(frame-cover 的 signalstats)只加滤镜线程,不硬塞输出选项。
  const argv = threads.length && args.at(-1) !== '-'
    ? [...head, ...args.slice(0, -1), ...threads, args.at(-1)]
    : [...head, ...args];
  const result = run(ffmpegBin(), argv);
  if (!result.ok) {
    throw new Error(`ffmpeg 失败:${(result.stderr || result.error || '').split('\n').slice(-4).join(' ')}`);
  }
  return result;
}

/**
 * 扫出文件里的所有静音段(`silencedetect`),返回 `[[start, end], ...]`。
 *
 * 🔴 为什么必须走这一个函数(2026-10-10 立):「可听停顿」的口径只有一处 ——
 *    在调用点各自写一遍 ffmpeg 参数,阈值一改就分叉。
 *
 * 🔴 **别用 `next.start − prev.end` 量停顿**:cue 边界坐在静音**中点**上,那个差值
 *    恒等于插入的 gap(ep014 实测 0.212s),会把「组接缝塌陷」整个掩盖掉 ——
 *    真值是 0.239s(塌陷) vs 0.612s(正常),只有取**跨边界的静音段全长**才看得见。
 */
export function scanSilences(file, { noiseDb = -38, minDur = 0.12 } = {}) {
  const r = run(ffmpegBin(), [...threadArgs(), '-hide_banner', '-i', file,
    '-af', `silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-']);
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  const starts = [...text.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...text.matchAll(/silence_end:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  return starts.map((s, i) => [s, ends[i] ?? s]).filter(([a, b]) => b > a);
}

/** 跨某个时刻的那段静音有多长(该处没有可辨识静音 = 0)。 */
export function audiblePauseAt(silences, t, tol = 0.02) {
  const hit = silences.find(([a, b]) => a - tol <= t && t <= b + tol);
  return hit ? hit[1] - hit[0] : 0;
}

/**
 * 读取媒体信息 —— 自实现的 ffprobe 替代(本机没有 ffprobe)。
 * ⚠️ `ffmpeg -i <file>` 这种调用**必定以非零码退出**("At least one output file
 * must be specified"),所以判据不能看退出码,只能看输出里有没有 Duration / Stream。
 */
const probeCache = new Map();
export function probe(file) {
  if (!fs.existsSync(file)) throw new Error(`文件不存在:${file}`);
  const stat = fs.statSync(file);
  const cacheKey = `${path.resolve(file)}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  if (probeCache.has(cacheKey)) return { ...probeCache.get(cacheKey) };
  // `ffmpeg -i` 只读容器头,耗时毫秒级;但 check 会对每条素材各探一次,
  // 批量时仍是并发面,贴上线程参数没有代价。
  const r = run(ffmpegBin(), [...filterThreadArgs(), '-hide_banner', '-i', file]);
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (!/Duration:|Stream #/.test(text)) {
    throw new Error(`读不出媒体信息:${file}\n  ${text.split('\n').slice(-3).join(' ').trim()}`);
  }
  let duration = 0;
  let width = null;
  let height = null;
  let videoCodec = null;
  let audioCodec = null;
  let hasAudio = false;
  let hasVideo = false;
  let fps = null;
  for (const line of text.split('\n')) {
    const d = line.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (d) duration = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]);
    if (/Stream #\d+:\d+.*Video:/.test(line)) {
      hasVideo = true;
      const c = line.match(/Video:\s*([a-zA-Z0-9_]+)/);
      if (c) videoCodec = c[1];
      const wh = line.match(/(\d{2,5})x(\d{2,5})/);
      if (wh) { width = Number(wh[1]); height = Number(wh[2]); }
      // 素材体检要按 fps 查一致性(style-pack 第 3 层第 3 条):23.98 素材进
      // 30fps 成片会有重复帧。`ffmpeg -i` 的流行形如 `..., 30 fps, ...`。
      const fr = line.match(/(?:^|\D)(\d+(?:\.\d+)?)\s*fps/);
      if (fr) fps = Number(fr[1]);
    }
    if (/Stream #\d+:\d+.*Audio:/.test(line)) {
      hasAudio = true;
      const c = line.match(/Audio:\s*([a-zA-Z0-9_]+)/);
      if (c) audioCodec = c[1];
    }
  }
  const info = {
    duration, width, height, fps, videoCodec, audioCodec, hasAudio, hasVideo,
    size: stat.size,
  };
  if (probeCache.size >= 1024) probeCache.clear();
  probeCache.set(cacheKey, info);
  return { ...info };
}

/**
 * 测「某段时间窗内某个频段」的**绝对电平(dBFS)**。
 * 2026-10-08 ep009:垫底乐自带人声哼唱时,旁白一停它就独奏露出来 —— 只有**旁白停了之后**
 * 那段才听得见,所以必须能按时间窗 + 频段测。判据用绝对 dBFS,**不用占比**
 * (占比会被"那段整体能量也低"骗过去:实测占比 54%→34% 好看,绝对电平只降 0.9dB)。
 */
export function measureBandLevel(file, start, dur, lo = 300, hi = 3000) {
  try {
    // -vn:只测音频频段电平,不连带解码视频窗 —— check 对成片逐段 BGM 都开一个这样的进程
    const r = run(ffmpegBin(), [
      ...threadArgs(), '-hide_banner', '-ss', String(Math.max(0, start)), '-t', String(Math.max(0.2, dur)),
      '-i', file, '-vn', '-af', `highpass=f=${lo},lowpass=f=${hi},volumedetect`, '-f', 'null', '-',
    ]);
    const m = `${r.stdout}\n${r.stderr}`.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** loudnorm JSON 解析 —— measureLoudness 与 analyzeAv(合并趟)共用同一份口径。 */
function loudnessFromText(text) {
  const match = text.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!match) return null;
  try {
    const json = JSON.parse(match[0]);
    return {
      input_i: Number(json.input_i),
      input_tp: Number(json.input_tp),
      input_lra: Number(json.input_lra),
      input_thresh: Number(json.input_thresh),   // 两遍式 linear=true 需要 measured_thresh
      target_i: Number(json.target_i),
    };
  } catch {
    return null;
  }
}

/** 实测响度 —— 渲染管线的预混值不被信任,只认成片实测。 */
export function measureLoudness(file, extraFilter = '') {
  // -vn:只测响度,不连带解码视频流(check 对成片、render 对母片都调它,视频解码是纯浪费)
  const result = run(ffmpegBin(), [
    ...threadArgs(), '-hide_banner', '-i', file, '-vn',
    '-af', `${extraFilter}loudnorm=print_format=json`, '-f', 'null', '-',
  ]);
  return loudnessFromText(`${result.stdout}\n${result.stderr}`);
}

// ------------------------------------------------------------------ 时间

export function srtTime(seconds) {
  // 先量化总毫秒，再拆分时分秒，保证四舍五入跨秒时正确进位。
  const total = Math.round(Math.max(0, seconds) * 1000);
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const ms = total % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function assTime(seconds) {
  const total = Math.round(Math.max(0, seconds) * 100);
  const h = Math.floor(total / 360000);
  const m = Math.floor((total % 360000) / 6000);
  const s = (total % 6000) / 100;
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

// ------------------------------------------------------------------ SRT

/**
 * 静止段统计 —— 判断 Ken Burns 是否真的在动。
 *
 * 用 ffmpeg 的 freezedetect 而不是自己算帧差:tblend 差分在同一条静态视频上
 * 会时好时坏(实测同一条片子有时报 0、有时报 9.26),拿它当判据会做出间歇性失败的机检。
 * freezedetect 的语义正好是"画面停住了多久"。
 *
 * ⚠️ 已知边界:纯色/极平滑的画面即使做了缩放也几乎不产生像素变化,会被判为静止。
 * 所以判据用**冻结占比**而不是"有没有冻结",阈值取 0.7。
 */
/** 冻帧统计解析 —— freezeStats 与 analyzeAv(合并趟)共用同一份口径。 */
function freezeFromText(text, file) {
  const num = (re) => [...text.matchAll(re)].map((m) => Number(m[1]));
  const starts = num(/freeze_start:\s*([\d.]+)/g);
  const durations = num(/freeze_duration:\s*([\d.]+)/g);
  let total = durations.reduce((a, b) => a + b, 0);
  // 片尾仍在冻结时不会有 freeze_duration,得自己补
  let tailS = 0;
  if (starts.length > durations.length && starts.length) {
    tailS = Math.max(0, (videoDuration(file) || 0) - starts[starts.length - 1]);
    total += tailS;
  }
  // 🔴 `tail_s` = **片尾那段没有 duration 的冻帧**时长。正常只有尾冻(≈`audio.tail_s`,3.2s);
  //    若它长到十几秒 ⇒ 视频流被截断(容器时长来自音频,画面早没了,播放器冻在最后一帧)。
  //    ep017 实测:934 帧/31.1s 的视频 + 97.4s 的容器 ⇒ tail 66.3s / 71%。
  return { frozen_s: Number(total.toFixed(2)), events: starts.length, tail_s: Number(tailS.toFixed(2)) };
}

export function freezeStats(file, noiseDb = -60, minDur = 0.3) {
  const result = run(ffmpegBin(), [
    ...threadArgs(), '-hide_banner', '-i', file,
    '-vf', `freezedetect=n=${noiseDb}dB:d=${minDur}`,
    '-map', '0:v', '-f', 'null', '-',
  ]);
  return freezeFromText(`${result.stdout}${result.stderr}`, file);
}

/**
 * 成片的「响度 + 冻帧」合并测量(2026-10-24):`glm check` 原来对同一份成片先后跑
 * 两遍全解码(loudnorm 一遍、freezedetect 一遍),两遍只差一个滤镜。一条命令同时挂
 * `-af loudnorm` 与 `-vf freezedetect`,一遍全片解码出两个数,check 的解码趟减半。
 * 无音轨等场景 `-af` 会拖垮整条命令、连冻帧数据一起丢 —— 此时退回 freezeStats 单测视频。
 */
export function analyzeAv(file, { noiseDb = -60, minDur = 0.3 } = {}) {
  const result = run(ffmpegBin(), [
    ...threadArgs(), '-hide_banner', '-i', file,
    '-vf', `freezedetect=n=${noiseDb}dB:d=${minDur}`,
    '-af', 'loudnorm=print_format=json',
    '-f', 'null', '-',
  ]);
  const text = `${result.stdout}${result.stderr}`;
  const loudness = loudnessFromText(text);
  const freeze = freezeFromText(text, file);
  if (!loudness && freeze.events === 0) {
    return { loudness: null, freeze: freezeStats(file, noiseDb, minDur) };
  }
  return { loudness, freeze };
}

function videoDuration(file) {
  try {
    return probe(file).duration;
  } catch {
    return 0;
  }
}

export function parseSrt(text) {
  const blocks = String(text).replace(/\r/g, '').split(/\n\n+/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (lines.length < 2) continue;
    const timeLine = lines.find((l) => l.includes('-->'));
    if (!timeLine) continue;
    const match = timeLine.match(/(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/);
    if (!match) continue;
    const toSec = (h, m, s, ms) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
    const body = lines.slice(lines.indexOf(timeLine) + 1).join(' ').trim();
    cues.push({
      start: toSec(match[1], match[2], match[3], match[4]),
      end: toSec(match[5], match[6], match[7], match[8]),
      text: body,
    });
  }
  return cues;
}

export function buildSrt(cues) {
  return cues.map((cue, i) => (
    `${i + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}\n`
  )).join('\n');
}

// ------------------------------------------------------------------ 中文断句

// 🔴 2026-10-12:`…` 与破折号必须在这儿 —— 配音侧切句集是 `[。！？!?…；;—–―]`,
//    字幕侧少了这两个 ⇒ **配音在破折号处停了、字幕那一行却没断**(看着像连读)。
//    两边的关系由 `tests/test_config_single_source.mjs` 的「跨层切句口径一致」条把守:
//    **配音会断的地方,字幕也必须断**(反向不要求 —— 字幕还会按 maxChars 断)。
const BREAK_AFTER = /[。！？；：!?;…—–―]/;

/** 单条字幕的容量上限(字) = 每行字数 × 行数 —— 拆条、机检、渲染三方共用这一个口径。 */
export function subtitleCapacity(maxChars, maxLines) {
  const per = Math.max(6, Number(maxChars) || 12);
  const lines = Math.max(1, Number(maxLines) || 1);
  return per * lines;
}
const BREAK_AT = /[，、,]/;

/**
 * 把一句长中文切成字幕句。
 *
 * 标定自对标 656 句实测:中位 8 字、p90 12 字、**最长 14 字**。
 * 所以 maxChars 是"合并上限",hardLimit = maxChars + 2 是"不许再长"的硬线 ——
 * 一个 13~14 字的自然短语宁可整句保留,也不要为了凑 12 字把它拦腰截断。
 *
 * 顺序:① 句末标点断 → ② 逗号断 → ③ 超硬线才硬切 → ④ 贪心合并回上限内。
 */
export function splitChineseCue(text, maxChars = 12) {
  const clean = String(text).replace(/\s+/g, '').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const hardLimit = maxChars + 2;

  // ① 句末标点
  const atoms = [];
  let buffer = '';
  for (const ch of clean) {
    // 引文前的介绍语与原句分开，避免均分长句时切断引文中的年份或词组。
    if (/[「『“]/.test(ch) && buffer) {
      atoms.push(buffer);
      buffer = '';
    }
    buffer += ch;
    if (BREAK_AFTER.test(ch)) {
      atoms.push(buffer);
      buffer = '';
    }
  }
  if (buffer) atoms.push(buffer);

  // ② 逗号(不再要求"已够长"才断,否则会掉到硬切)
  const pieces = [];
  for (const atom of atoms) {
    if (atom.length <= hardLimit) { pieces.push(atom); continue; }
    let piece = '';
    for (const ch of atom) {
      piece += ch;
      if (BREAK_AT.test(ch)) { pieces.push(piece); piece = ''; }
    }
    if (piece) pieces.push(piece);
  }

  // ③ 仍超硬线的才硬切,且尽量均分,避免留下单字尾巴
  const hard = [];
  for (const piece of pieces) {
    if (piece.length <= hardLimit) { hard.push(piece); continue; }
    const chunks = Math.ceil(piece.length / maxChars);
    const size = Math.ceil(piece.length / chunks);
    for (let i = 0; i < piece.length; i += size) hard.push(piece.slice(i, i + size));
  }

  // ④ 贪心合并
  const merged = [];
  let current = '';
  for (const piece of hard) {
    if (!current) { current = piece; continue; }
    if ((current + piece).length <= maxChars) current += piece;
    else { merged.push(current); current = piece; }
  }
  if (current) merged.push(current);

  // ⑤ 收尾标点不该落在下一句开头(硬切会把它甩出去)
  for (let i = 1; i < merged.length; i++) {
    while (merged[i] && (BREAK_AT.test(merged[i][0]) || BREAK_AFTER.test(merged[i][0]))) {
      merged[i - 1] += merged[i][0];
      merged[i] = merged[i].slice(1);
    }
  }
  return merged.filter(Boolean);
}

/** 按字数比例把一个 cue 的时间区间切给若干子句。 */
export function redistribute(cue, parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0) || 1;
  const span = Math.max(0.001, cue.end - cue.start);
  let cursor = cue.start;
  return parts.map((part) => {
    const share = (part.length / total) * span;
    const start = cursor;
    const end = cursor + share;
    cursor = end;
    return { start, end, text: part };
  });
}

// ------------------------------------------------------------------ 调色

/**
 * 色调预设 —— **唯一出处**。成片(assemble)与发布封面(cover.mjs)都从这里取,
 * 谁再手抄一份调色串就是制造第二口径(tests/test_doc_sync.py 的
 * `TestCoverSingleSource` 会判红)。
 *
 * `cool-faded`(旧):偏冷微提亮 —— 已证伪:2026-10-01 内容区重测,对标的共性不是"冷",
 * 是**黑位抬升 + 低对比雾感**(5 条对标内容区 p3 黑位 20.7~36.2/255,角落亮度≈中心,无重暗角)。
 * `film-faded`(现主线):lutyuv 抬黑压白模拟褪色胶片;不用 curves(点列含空格,历史踩过解析坑)。
 */
export function gradeChain(name) {
  if (!name || name === 'none') return [];
  // 皮肤名可直接当色调用(project.mjs 的 SKIN_PRESETS 里 grade 已展开,这里只兜住手滑写错的情况)
  if (name === 'faded-film') name = 'film-faded';
  if (name === 'faded-film-dark') name = 'film-faded-dark';
  if (name === 'faded-film-teal') name = 'film-faded-teal';
  if (name === 'cool-faded') {
    return [
      'eq=brightness=0.035:contrast=1.06:saturation=0.88',
      'colorbalance=bs=0.06:bm=0.03',
    ];
  }
  if (name === 'film-faded') {
    return [
      // 黑位 0 → ~19/255,白位 → ~244:两端向内收,正是对标那种"雾感"
      'lutyuv=y=0.90*val+19',
      'eq=contrast=0.97:saturation=0.85',
      'colorbalance=bs=0.04',
    ];
  }
  // film-faded-dark(2026-10-06):对标《一生》的暗调版 —— 饱和压得更狠、亮部再收,
  // 让字幕成为画面最亮的元素(ep006 40s 秋叶帧饱和度明显高于对标的教训)。
  if (name === 'film-faded-dark') {
    return [
      'lutyuv=y=0.90*val+19',
      'eq=contrast=1.0:saturation=0.68:brightness=-0.025',
      'colorbalance=bs=0.04',
    ];
  }
  // film-faded-teal(2026-10-09):账号级色域基线的 grade(用户拍板「以后账号都按青绿的海做」,
  // 基线常量在 project.mjs::COLOR_BASELINE)。
  // 🔴 只做**微调**,不做"转换"。实测依据(2026-10-09,benchmarks/sea-look-2026-10-09):
  //   colorbalance 是**加法注入**,在近灰素材上会盖戳 —— 强档(rm=-0.06:bm=0.07...)把 39° 暖滩
  //   一把推到 207°,成了滤镜而不是校正;乘法型 colorchannelmixer 会把画面推成"绿"(129°)
  //   且 v 顶到 0.97 过曝。本档是扫出来的 mild 档:青绿浪 179→186(更青),
  //   暖滩 39→49(基本不动 —— 暖素材交给 `glm check` 的色域判据在**选材层**拦,不靠调色硬拗)。
  //   黑位/对比/饱和与 film-faded 完全一致 —— 换的只是色相,质感不变。
  if (name === 'film-faded-teal') {
    return [
      'lutyuv=y=0.90*val+19',
      'eq=contrast=0.97:saturation=0.85',
      'colorbalance=rm=-0.04:gm=0.02:bm=0.05:bs=0.055',
    ];
  }
  // film-faded-warm(2026-10-17):对标「对标账号A」高赞爆款暖调色域(色相 25°~35°),
  // 金色暖阳胶片感,高光注入暖黄、阴影带微弱深青褐,大幅提升午后文学阅读的沉浸与治愈度。
  if (name === 'film-faded-warm' || name === 'faded-film-warm') {
    return [
      'lutyuv=y=0.90*val+19',
      'eq=contrast=1.03:saturation=0.95',
      'colorbalance=rh=0.04:gh=0.01:bh=-0.03:rs=0.03:bs=-0.04',
    ];
  }
  return [];
}

/**
 * 母带统一提亮(2026-11-02 用户拍板):三档对比小样(原版 / gamma1.12 / gamma1.28)取**中档**,
 * 以后每集都挂。只用 gamma 抬中间调 + 微抬饱和 —— 纯黑不动,画布上下黑边保持纯黑;
 * 不能加 brightness 偏移(会把黑边抬成灰)。
 * 挂在母带最后一级(colorNorm 之后)而不进 gradeChain,理由有三:
 *   ① 开场 intro_grade=none 的保真口径不动 —— 品牌实拍不调色,但「提亮」是曝光不是调色;
 *   ② 正文分段缓存不必整批重烤;
 *   ③ 封面口径(cover.mjs 自己的 brightness=0.035)不受牵连。
 */
export const MASTER_LIFT = 'eq=gamma=1.12:saturation=1.02';

// ------------------------------------------------------------------ ASS

/**
 * 书名/作者压字的**唯一版式口径**。
 * 成片顶栏角标(buildAss)与发布封面(cover.mjs)共用同一份 —— 只在这里定义一次,
 * 谁要按这版式压字就 import 它,不许再抄常量(改了这里,封面自动跟着走)。
 * 比例依据见下面 buildAss 的注释(对标「对标账号D」《文城》实测)。
 */
export const TITLE_STYLE = {
  zhFont: 'Xingkai SC',
  titleRatio: 0.095,        // 书名字号 0.095H(2026-10-29 加粗加大:原 0.082 偏小)
  // inkflow 墨透钩子字:0.094H(P0 demo 136px@1440 内容窗),居中 y≈0.42H。
  hookRatio: 0.094,
  authorRatio: 0.046,       // 作者字号 0.046H(原 0.040)
  // 开场栏目卡「今天分享的是」:字号/描边单源。旧值 0.10 + 描边 4 被用户判"太小太细"。
  sloganRatio: 0.115,
  sloganEnRatio: 0.048,     // 英文行随中文行同比(旧 0.042 = 0.10 的 0.42)
  sloganStroke: 7,          // 描边宽(旧 4)
  // 顶栏黑胶胶囊卡(scripts/render_bookplate.py 的 720 基准倍率):加粗加大后
  plateTitleScale: 54,      // 2026-10-30:64→58→54,对齐对标账号A ≈78px@1080
  plateAuthorScale: 34,     // 2026-10-30:40 → 36 → 34
  plateStrokeScale: 4.5,
  // 卡片几何(单一真源):宽/高/上边距都按**画布宽**的比例
  plateCardWidthRatio: 0.932,
  plateCardHeightRatio: 0.329,
  plateCardTopRatio: 0.285,    // 2026-10-30:10.5px 太粗(像综艺字),对标账号A实测 ≈6px@1080
  titleMarginRatio: 0.163,  // 书名 MarginV 0.163H(2026-10-06 上移 47px,避开书封卡片顶边)
  authorMarginRatio: 0.235, // 作者 MarginV 0.235H
};

/**
 * 底部品牌水印规范（对标「对标账号A」实测 1:1 解构）。
 * 居中常显双行落款：
 *   - 行1 英文品牌名：— SAMPLE READS BOOKS — (大写衬线体加宽字偶距，y≈1525 @ 1080x1920)
 *   - 行2 中文栏目背书：内容书评感悟 ｜ 示例账号 (文楷/行楷斜体，y≈1590 @ 1080x1920)
 *   - 底部安全区：留足 ≥320px 避开抖音/视频号/小红书底部评论输入框与交互条
 *
 * 🔴 2026-10-24 竞品复测(小红书对标账号A vs 抖音示例账号同机位截图逐像素对比)：
 *   对标账号A英文行大写高 ≈46px@1080、中文行墨高 ≈29px@1080,且两行都带 2.5~3.5px 黑描边;
 *   旧值(34/30,无描边)实为「示例账号」轻版口径,英文行只有对标一半大 —— 据此上调。
 */
export const WATERMARK_STYLE = {
  enFont: 'Times New Roman',
  zhFont: 'Xingkai SC',
  enSizeRatio: 64 / 1080,      // 64px @ 1080w(大写高 ≈43px,Times 大写高 ≈0.67em)
  zhSizeRatio: 36 / 1080,      // 36px @ 1080w(行楷墨高 ≈29px)
  enMarginRatio: 0.205,        // y≈1526 @ 1920h
  zhMarginRatio: 0.172,        // y≈1590 @ 1920h
  defaultName: '示例账号',
  defaultEn: '— SAMPLE READS BOOKS —',
  defaultZh: '内容书评感悟 ｜ 示例账号',
};

/**
 * 书封卡片形态 —— **仅 `cover_style: book` 的存量封面**继续使用。
 *
 * 开场快闪/识别段自 2026-10-24 起改为**全屏出血**书封(见 commands.mjs 的快闪段),
 * 不再使用居中小卡片;`video-frame` 封面也直接用成片帧。这里的比例只服务旧封面模式,
 * 保留单一出处是防止 cover.mjs 再抄一份字面量。
 */
export const BOOK_CARD = {
  widthRatio: 0.52,          // 卡片宽 / 画布宽(开场实测口径)
  blurSigmaRatio: 24 / 720,  // 高斯模糊 sigma / 画布宽(基准:720 宽画布上取 24)
  dimBrightness: -0.10,      // 虚化底压暗(开场口径)
  dimSaturation: 0.85,       // 虚化底降饱和(开场口径)
};

export function buildAss(cues, opts = {}) {
  const {
    width = 720, height = 1440,
    zhFont = TITLE_STYLE.zhFont, enFont = 'Times New Roman',
    zhSize = 0, enSize = 0,
    zhColor = '&H00FFFFFF',   // 白字黑边
    enColor = '&H00FFFFFF',
    marginV = 0,
    title = '', author = '', duration = 0,
    // 底边字幕的**屏蔽窗口**(秒区间数组),只盖住"画面上已经有它自己的大字"的那几段:
    //   ① 钩子白字段(旁白第一句 = 白字内容)② 栏目语段(大字「今天分享的是」)③ 书名开窗段。
    // 🔴 2026-10-11 收窄:旧写法是传一个标量 `subtitleFrom` = **整个开场片头**(铺垫+栏目语+
    //    书名+快闪),理由是"大字与字幕撞车"。但**铺垫段本身不出大字**(只缓推画面),
    //    对它屏蔽没有理由 —— 而铺垫段 = 0 → "今天分享的是"那句的起点 = **钩子旁白的全部时长**
    //    (ep019 实测 8.09s)。于是钩子 2~3 句全程无字幕,加上 hook_text 丢失 ⇒ 0~8s 一个字都没有。
    //    改成按窗口屏蔽后:铺垫段照常出字幕,只有真正有大字的那几秒不重复写。
    // subtitleFrom 保留为**兼容入口**(等价于窗口 `[[0, subtitleFrom]]`)。
    subtitleFrom = 0,
    suppress = null,
  } = opts;
  const windows = Array.isArray(suppress)
    ? suppress
    : (subtitleFrom > 0 ? [[0, Number(subtitleFrom)]] : []);
  // 屏蔽窗口内的最短可见时长:比这个还短就不显示(免得字幕闪一下就没了)。
  const MIN_VISIBLE = 0.35;

  const watermark = Boolean(opts.watermark);
  const wmName = opts.watermarkName || (typeof opts.watermark === 'string' ? opts.watermark : WATERMARK_STYLE.defaultName);
  const wmEn = opts.watermarkEn || WATERMARK_STYLE.defaultEn;
  const wmZh = opts.watermarkZh || `内容书评感悟 ｜ ${wmName}`;

  // 字号按画幅缩放:1080 宽对应 78 号中文(2026-10-24 对标上调:对标账号A大字幕墨高 ≈70px@1080,
  // 旧 66 号墨高仅 ≈57px;行楷墨高比 ≈0.87)。78 号下 14 字上限行 ≈1092px,吃进 40px 边距仍不出画。
  const scale = width / 1080;
  const zh = zhSize || Math.round(78 * scale);
  const en = enSize || Math.round(36 * scale);
  // 当开启底部水印时，动态中文字幕上移至 y≈1440 (marginV≈0.250H)，与水印 Line 1(y≈1525) 保持 85px 舒适空隙
  const zhMargin = marginV || Math.round(height * (watermark ? 0.250 : 0.185));
  const enMargin = Math.round(height * 0.140);

  const wmEnSize = Math.round(width * WATERMARK_STYLE.enSizeRatio);
  const wmZhSize = Math.round(width * WATERMARK_STYLE.zhSizeRatio);
  const wmEnMargin = Math.round(height * WATERMARK_STYLE.enMarginRatio);
  const wmZhMargin = Math.round(height * WATERMARK_STYLE.zhMarginRatio);

  // 位置按**画布**高度的比例给 —— 对标实测:书名 y≈0.20H、作者 y≈0.265H、
  // 中文行距底边 0.185H、英文行 0.140H。文字压在内容区上,不压黑边。
  // 2026-10-04 放大书名:对标「对标账号D」《文城》两字占屏宽约 45%(每字 ≈0.15W)。
  // 旧值 0.048H(=61px)只有 25% 屏宽,浅底意境图上一眼看不清 —— 这是"书名不醒目"的根因。
  // 版式常量集中在 TITLE_STYLE(顶部):成片与封面共用,不许在这里再写字面量。
  const titleSize = Math.round(height * TITLE_STYLE.titleRatio);
  const authorSize = Math.round(height * TITLE_STYLE.authorRatio);
  // 2026-10-06 ep007 用户反馈:识别段书封停住时,作者行(0.272H+字高≈400)压到书封卡片
  // 顶边(≈0.288H)上。两行整体上移 47px,行距不变 → 书名 0.163H、作者 0.235H,
  // 作者行底(≈0.278H)回到卡片顶之上;书名顶 0.163H 仍在内容区内(内容区顶 0.125H)。
  const titleMargin = Math.round(height * TITLE_STYLE.titleMarginRatio);
  const authorMargin = Math.round(height * TITLE_STYLE.authorMarginRatio);

  const progressive = Boolean(opts.progressive);
  // 逐字显形的节奏(2026-10-17,对标「对标账号A」实测 0.08s/字 + 3~4 帧淡入)。
  // 旧实现是「句窗 ÷ 字数」—— 句子越长每字越慢,ep027 实测 0.2s/字(比对标慢 2.5 倍),
  // 观感就是"一个字一个字往外蹦"。改成**固定打字速度**,与句长解耦。
  // ⚠️ 兜底:句窗/字数 < 目标速度时(短句)退回均分 —— 否则 nChars × perChar 超出句窗,
  //    最后一个字要等到句子显示结束后才出现(= 那几个字永远不显示)。
  const progressiveCharS = Math.max(0, Number(opts.progressiveCharS ?? 0.09));
  const progressiveFadeMs = Math.max(0, Math.round(Number(opts.progressiveFadeMs ?? EPISODE_DEFAULTS.subtitle.progressive_fade_ms)));

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Card,${zhFont},10,&HE0FFFFFF,&HE0FFFFFF,&HCCFFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,1,0,5,0,0,0,1`,
    `Style: ZH,${zhFont},${zh},${zhColor},${zhColor},&H20000000,&H60000000,-1,0,0,0,100,100,0,0,1,4,0,2,40,40,${zhMargin},1`,
    `Style: EN,${enFont},${en},${enColor},${enColor},&H20000000,&H60000000,0,1,0,0,100,100,0,0,1,1.2,1.5,2,40,40,${enMargin},1`,
    ...(watermark ? [
      `Style: WM_EN,${opts.watermarkEnFont || enFont || WATERMARK_STYLE.enFont},${wmEnSize},&H00FFFFFF,&H00FFFFFF,&H20000000,&H60000000,-1,0,0,0,100,100,2,0,1,3.5,0,2,40,40,${wmEnMargin},1`,
      `Style: WM_ZH,${opts.watermarkZhFont || zhFont || WATERMARK_STYLE.zhFont},${wmZhSize},&H00FFFFFF,&H00FFFFFF,&H20000000,&H60000000,0,1,0,0,100,100,1,0,1,2.5,0,2,40,40,${wmZhMargin},1`,
    ] : []),
    `Style: T1,${zhFont},${titleSize},${enColor},${enColor},&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,1.5,1,8,40,40,${titleMargin},1`,
    `Style: T2,${zhFont},${authorSize},${enColor},${enColor},&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,1,1,8,40,40,${authorMargin},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const lines = [];
  // 顶栏书名卡:当 opts.bookplate=true 时，交由视频渲染层叠置高清 3D 胶囊书名卡，ASS 不再重复渲染
  if ((title || author) && !opts.bookplate) {
    const last = cues.length ? cues[cues.length - 1].end : 0;
    const end = assTime(duration > 0 ? duration : last + 1);
    // 书名角标不再从 0s 常驻:旁白还没建立共鸣,画面就先亮书,和开场钩子大字/字幕叠在一起。
    // titleFrom = 首次报书名的旁白时刻;淡入 400ms。
    // 2026-10-05:改成**只认传进来的 titleFrom** —— 不再和 subtitleFrom 取 max。
    // 原来的 max 会让"识别段提前亮书名"永远生效不了(识别段起点 < 正文起点,被顶回去)。
    // 传进来的值已由 cmdSubtitle 统一算好(开场片头存在 → 识别段起点;否则首次提及时刻)。
    const from = Math.max(0, Number(opts.titleFrom ?? 0));
    const fade = from > 0 ? '{\\fad(400,0)}' : '';
    const start = assTime(Math.max(0, from));
    const cardY = Math.round(titleMargin + (authorMargin - titleMargin) / 2 + authorSize / 2);
    const cardW = Math.round(width * 0.58);
    const cardH = Math.round((authorMargin + authorSize - titleMargin) + 24);
    lines.push(`Dialogue: 0,${start},${end},Card,,0,0,0,,${fade}{\\an5\\pos(${Math.round(width / 2)},${cardY})\\p1}m 0 0 l ${cardW} 0 l ${cardW} ${cardH} l 0 ${cardH}{\\p0}`);
    if (title) lines.push(`Dialogue: 1,${start},${end},T1,,0,0,0,,${fade}${title}`);
    if (author) lines.push(`Dialogue: 1,${start},${end},T2,,0,0,0,,${fade}${author}`);
  }

  // 底部常显品牌水印（对标「对标账号A」：英文名 + 中文栏目背书）
  if (watermark) {
    const last = cues.length ? cues[cues.length - 1].end : 0;
    const end = assTime(duration > 0 ? duration : last + 1);
    const from = Math.max(0, Number(opts.watermarkFrom ?? opts.titleFrom ?? 0));
    const fade = from > 0 ? '{\\fad(400,0)}' : '{\\fad(300,0)}';
    const start = assTime(from);
    lines.push(`Dialogue: 0,${start},${end},WM_EN,,0,0,0,,${fade}{\\an2\\pos(${Math.round(width / 2)},${height - wmEnMargin})\\fs${wmEnSize}\\fsp2}${wmEn}`);
    lines.push(`Dialogue: 0,${start},${end},WM_ZH,,0,0,0,,${fade}{\\an2\\pos(${Math.round(width / 2)},${height - wmZhMargin})\\fs${wmZhSize}\\i1}${wmZh}`);
  }

  // 把 cue 与屏蔽窗口求差:整句落在窗口内 → 不显示;从窗口内起/到窗口内止 → 截到窗口外;
  // 截完短于 MIN_VISIBLE → 不显示(免得闪一下)。窗口两两不相交,顺序处理即可。
  const visibleSpan = (cue) => {
    let s = Number(cue.start), e = Number(cue.end);
    for (const [ws, we] of windows) {
      if (e <= ws || s >= we) continue;
      if (ws <= s && e <= we) return null;
      if (s >= ws && s < we) s = we;
      if (e > ws && e <= we) e = ws;
    }
    // 独立短单元仍显示完整原窗；被开场大字裁出的短碎片继续隐藏。
    const minimum = cue.unit_id && s === Number(cue.start) && e === Number(cue.end) ? 0 : MIN_VISIBLE;
    return e > s && e - s >= minimum ? [s, e] : null;
  };
  for (const cue of cues) {
    const span = visibleSpan(cue);
    if (!span) continue;
    const start = assTime(span[0]);
    const end = assTime(span[1]);
    const chars = cue.zh && cue.unit_id ? Array.from(cue.zh) : [];
    const isProg = progressive && chars.length > 1 && span[1] - span[0] > 0.15;
    const totalDur = span[1] - span[0];
    const nChars = chars.length;

    let enText = cue.en || '';
    if (cue.en && cue.unit_id) {
      // 英文按词换行，保持与中文同窗；长语义单元不再靠切时间来挤进画面。
      const words = enText.split(/\s+/).filter(Boolean);
      const target = Math.max(38, Math.ceil(enText.length / 2));
      const rows = [''];
      for (const word of words) {
        const row = rows.at(-1);
        if (row && row.length + 1 + word.length > target && rows.length < 2) rows.push(word);
        else rows[rows.length - 1] = row ? `${row} ${word}` : word;
      }
      const widest = Math.max(...rows.map((row) => row.length));
      const size = en;
      const bottom = height - enMargin + (rows.length > 1 ? 14 : 0);
      enText = `{\\an2\\pos(${Math.round(width / 2)},${bottom})\\fs${size}}${rows.join('\\N')}`;
    }

    if (cue.zh) {
      if (cue.unit_id) {
        // 显示换行保留同一时间窗，不能为了行长重新估算朗读时间。
        const maxLines = Math.max(1, Number(opts.zhMaxLines || 1));
        // 单行上限 13 字（在 720 宽画布配 44px 字号左右留白 ≥74px，绝不触边）；超长则均衡拆成 2 行
        const wrapLimit = Math.max(8, Number(opts.zhMaxChars || 12));  // 与 subtitleCapacity 同口径(每行字数)
        // 按 wrapLimit 逐行贪心填充(最多 maxLines 行);仍超出画面再按行数均衡重排。
        // 旧实现硬编码"超长就拆成 2 行",33 字被劈成两段 16 字 → 左右贴边甚至被裁。
        const rows = [];
        if (chars.length <= wrapLimit) {
          rows.push(chars.join(''));
        } else {
          // 以"标点切出来的词组"为单位贪心填充,避免把词劈开(例:记/着)。
          const tokens = chars.join('').split(/\s+/).filter(Boolean);
          let cur = '';
          for (const token of tokens) {
            const charsOf = Array.from(token);
            if (cur && Array.from(cur).length + charsOf.length > wrapLimit) { rows.push(cur); cur = ''; }
            if (charsOf.length > wrapLimit) {
              // 单个词本身超行宽:硬切
              if (cur) { rows.push(cur); cur = ''; }
              for (let i = 0; i < charsOf.length; i += wrapLimit) rows.push(charsOf.slice(i, i + wrapLimit).join(''));
              continue;
            }
            cur = cur ? `${cur} ${token}` : token;
          }
          if (cur) rows.push(cur);
          if (rows.length > maxLines) {
            const per = Math.ceil(chars.length / maxLines);
            rows.length = 0;
            for (let i = 0; i < maxLines; i += 1) {
              const seg = chars.slice(i * per, (i + 1) * per);
              if (seg.length) rows.push(seg.join(''));
            }
          }
        }
        // 字号全片严格锁定为 zh（消除随句长忽大忽小），长句靠折行容纳
        const size = zh;
        if (isProg) {
          // 固定打字速度,短句自动退回句窗均分(见 progressiveCharS 的注释)。
          const perChar = Math.min(progressiveCharS, totalDur / nChars);
          // 淡入不能超过这个字自己的时间窗,否则渐变被截断、后半段变硬切。
          const fadeMs = Math.min(progressiveFadeMs, Math.round(perChar * 1000 * 0.7));
          // 新出现的那个字:从全透明在 fadeMs 内变不透明(`\t` 动画)。
          // `\alpha&HFF&` 是起始值,必须写在 `\t` 前面,否则这一帧先以不透明闪一下再淡入。
          const fadeTag = fadeMs > 0 ? `{\\alpha&HFF&\\t(0,${fadeMs},\\alpha&H00&)}` : '';
          for (let k = 1; k <= nChars; k++) {
            const tStart = span[0] + (k - 1) * perChar;
            // 末字吃满句窗剩余时间 —— 否则最后一个字只显示 perChar 就被下一句顶掉。
            const tEnd = (k === nChars) ? span[1] : (span[0] + k * perChar);
            let seen = 0;
            const formattedRows = [];
            for (const row of rows) {
              const rChars = Array.from(row);
              const rLen = rChars.length;
              if (seen >= k) {
                formattedRows.push(`{\\alpha&HFF&}${row}`);
              } else if (seen + rLen <= k) {
                formattedRows.push(row);
              } else {
                const revLen = k - seen;
                const head = revLen > 1
                  // 显式把 alpha 拨回不透明:上一行若以 `{\alpha&HFF&}` 结尾会跨 `\N` 继承到这里。
                  ? `{\\alpha&H00&}${rChars.slice(0, revLen - 1).join('')}`
                  : '';
                const tip = rChars[revLen - 1];
                const hid = rChars.slice(revLen).join('');
                formattedRows.push(`${head}${fadeTag}${tip}{\\alpha&HFF&}${hid}`);
              }
              seen += rLen;
            }
            const progText = `{\\an2\\pos(${Math.round(width / 2)},${height - zhMargin})\\fs${size}}${formattedRows.join('\\N')}`;
            lines.push(`Dialogue: 0,${assTime(tStart)},${assTime(tEnd)},ZH,,0,0,0,,${progText}`);
            if (cue.en) {
              lines.push(`Dialogue: 0,${assTime(tStart)},${assTime(tEnd)},EN,,0,0,0,,${enText}`);
            }
          }
        } else {
          const text = `{\\an2\\pos(${Math.round(width / 2)},${height - zhMargin})\\fs${size}}${rows.join('\\N')}`;
          lines.push(`Dialogue: 0,${start},${end},ZH,,0,0,0,,${text}`);
        }
      } else {
        lines.push(`Dialogue: 0,${start},${end},ZH,,0,0,0,,${cue.zh}`);
      }
    }
    if (cue.en && !isProg) {
      lines.push(`Dialogue: 0,${start},${end},EN,,0,0,0,,${enText}`);
    }
  }
  return `${header.join('\n')}\n${lines.join('\n')}\n`;
}

// ------------------------------------------------------------------ 目录

export function ensure(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

export function listImages(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort()
    .map((f) => path.join(dir, f));
}

/** 书封文件名 → 书名:剥扩展名与「01_」编号前缀(`01_穆斯林的葬礼.jpg` → `穆斯林的葬礼`)。 */
export function coverBookName(file) {
  return path.basename(String(file)).replace(/\.[^.]+$/, '').replace(/^\d+[_-]/, '').trim();
}

/**
 * 快闪**末张**是不是本集书。
 *
 * 识别段取的就是快闪最后一张真书封(开场构建处 `realCovers[k-1]`,注释写着
 * "本集书 = 快闪最后一本"),所以 `assets/covers/` 排序后末张必须放本集书 ——
 * 放错就把**别的书的封面**停在本集书名下方。
 *
 * 2026-10-10 ep014 立:用户看片肉眼发现大书名《穆斯林的葬礼》、中间卡片却是
 * 上一集的《被讨厌的勇气》。成因固定 —— 开新集 `cp` 上一集 covers 目录时
 * 忘了换最后一格;`intro-template.md` 早写了"书封 1..k-1 → 黑场 → 本集书",
 * 却一直没有判据。
 *
 * 名字**互含**即算命中(容忍 `书名_作者` 这类文件名);covers 为空(走代码卡兜底)
 * 或任一侧没书名时放行。
 */
export function lastCoverMatchesBook(covers, bookName) {
  const list = Array.isArray(covers) ? covers : [];
  if (!list.length) return true;
  const book = String(bookName || '').replace(/[《》]/g, '').trim();
  const cover = coverBookName(list[list.length - 1]);
  if (!book || !cover) return true;
  return cover.includes(book) || book.includes(cover);
}

/** 按真实魔数判断图片格式,不信后缀(CogView 返回 JPEG 却常被写成 .png)。 */
export function imageMagic(file) {
  const buffer = Buffer.alloc(12);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buffer, 0, 12, 0); } finally { fs.closeSync(fd); }
  if (buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return 'unknown';
}

// ---------------------------------------------------------------- 开场布局

export const BOOKPLATE_FADE_S = 0.4;

/** 读出 book-label 的报名段与正文钩子段；报名段 = 含栏目语或书名的 cue。 */
export function bookLabelHookCues(episode, cues, options = {}) {
  const list = Array.isArray(cues) ? cues : [];
  const slogan = String(episode?.visual?.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim();
  const bookName = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
  const textOf = (cue) => String(cue?.zh || cue?.text || '');
  const hasBook = (text) => Boolean(bookName && text.includes(bookName));
  const looksLikeTitle = (text) => Boolean(
    text.includes('《')
      || hasBook(text)
      || (bookName && [...Array(Math.max(1, bookName.length - 1))].some((_, i) => text.includes(bookName.slice(i, i + 2)))),
  );
  const first = (() => {
    // 栏目语只在报名里出现，位置放宽到前 3 句；书名/书名号单独出现时，
    // 只有落在前 2 句才算报名 —— 出现在第 3 句以后那是正文段，不是报名。
    let firstSlogan = -1;
    let firstBook = -1;
    list.forEach((cue, index) => {
      const text = textOf(cue);
      // 开头就是引文的，不能因为引文里提到书名就被当成报名；book-label 的报名要独立成句。
      if (/^[「『“"]/.test(text.trim()) && !(slogan && text.includes(slogan))) return;
      if (firstSlogan < 0 && slogan && text.includes(slogan)) firstSlogan = index;
      if (firstBook < 0 && (hasBook(text) || text.includes('《'))) firstBook = index;
    });
    if (firstSlogan >= 0 && firstSlogan <= 2) return firstSlogan;
    if (firstBook >= 0 && firstBook <= 1) return firstBook;
    return -1;
  })();
  // 语录稿报名段 = 栏目语 + 书名（不念作者），位于旁白最前；钩子 = 报名段之后第一句正文。
  // 注意：这是 classic/drop 的旧锚点语义；inkflow 的钩子是**开场第 1 句**（在报名之前），
  // 由 introLayout 的 inkflowHookCue 单独取，不走这里。无报名段（ritual）时钩子从第 1 句起。
  const noAnnouncement = first < 0;
  if (first < 0 && !list.length) return { announcementEnd: 0, hookStart: 0, hookEnd: 0, hookHold: 0, hook: [] };

  // 报名可能被字幕拆成多个 cue：从第一句含栏目语/书名的 cue 起，向后拼到书名完整为止。
  let announcementEnd = noAnnouncement ? -1 : first;
  if (!noAnnouncement) {
    let combined = textOf(list[announcementEnd]);
    while (bookName && !combined.includes(bookName)
      && announcementEnd + 1 < list.length
      && announcementEnd - first < 3
      && looksLikeTitle(textOf(list[announcementEnd + 1]))) {
      announcementEnd += 1;
      combined += textOf(list[announcementEnd]);
    }
  }

  // 钩子可以是一到三句：连续 cue、无长停顿、总字数不超过上限；不是只取第一句。
  const maxHookChars = Number(options.maxHookChars ?? 24);
  const maxHookCues = Math.max(1, Number(options.maxHookCues ?? 2));
  const hook = [];
  let hookChars = 0;
  for (let i = announcementEnd + 1; i < list.length && hook.length < maxHookCues; i += 1) {
    const cue = list[i];
    const text = textOf(cue);
    if (!text.trim()) continue;
    if (hook.length) {
      const gap = Number(cue.start) - Number(hook[hook.length - 1].end);
      if (Number.isFinite(gap) && gap > 0.8) break;
    }
    if (hook.length && hookChars + text.length > maxHookChars) break;
    hook.push(cue);
    hookChars += text.length;
  }
  const hookStart = hook.length ? Number(hook[0].start) || 0 : 0;
  const hookEnd = hook.length ? Number(hook[hook.length - 1].end) || hookStart : 0;
  const announcementEndS = announcementEnd >= 0 ? Number(list[announcementEnd].end) || 0 : 0;
  return { announcementEnd: announcementEndS, hookStart, hookEnd,
    hookHold: Math.max(0, hookEnd - hookStart), hook };
}

/** 开场布局统一量化到帧，字幕、合成和封面共用相同的时刻。 */
/**
 * 灵活解析快闪进入时机（visual.intro_flash）：
 * 支持 'after_hook'（报名+书名说完后自动位）| 'start' | 'mention' | 纯数字（如 6.7） | false | null
 * 历史（2026-10-24）：开场仪式 = 报名段（栏目语+书名）→ 书封快闪 → 识别段 → 正文钩子；
 * 2026-11-04 起为 hook-first：钩子 → 报名段 → 快闪 → 墨+书名字 → 书名卡 → 正文；
 * `after_hook` 是历史字段名，落点仍是报名段结束，不再表示“钩子先行”。
 */
export function parseFlashAt(visual = {}, firstMention = null) {
  if (visual.intro_cover === false || visual.intro_flash === false || visual.intro_flash === 'none') {
    return { enabled: false, at: 0 };
  }
  const mode = visual.intro_flash;
  if (mode !== undefined && mode !== null) {
    if (typeof mode === 'number' && Number.isFinite(mode) && mode >= 0) {
      return { enabled: true, at: mode };
    }
    const s = String(mode).trim();
    if (/^\d+(\.\d+)?$/.test(s)) {
      return { enabled: true, at: Number(s) };
    }
    if (s === 'start' || s === '0') {
      return { enabled: true, at: 0 };
    }
    if (s === 'after_hook' || s === 'hook' || s === 'auto') {
      return { enabled: true, at: null };
    }
    if (s === 'mention') {
      return { enabled: true, at: Math.max(0, firstMention?.start || 0) };
    }
  }
  // 未显式配置时默认开启，自动落在报名+书名之后（classic 唯一开场）。
  return { enabled: true, at: null };
}

export function introLayout(root, episode, stem, opts = {}) {
  let cues = opts.cues;
  if (!cues) {
    for (const dir of ['subtitles', 'audio']) {
      try { cues = JSON.parse(fs.readFileSync(path.join(root, dir, `${stem}.timing.json`), 'utf8')); break; }
      catch { /* 缺少字幕时间轴时读取配音时间轴。 */ }
    }
  }
  cues = Array.isArray(cues) ? cues : [];
  const visual = episode.visual || {};
  // 缺键取框架默认(2026-11-04 起 = inkflow)；存量集在 yaml 显式写 classic。
  const introStyle = String(visual.intro_style || EPISODE_DEFAULTS.visual.intro_style || 'classic');
  const dropMode = introStyle === 'drop';
  const slogan = String(visual.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim();
  const sloganCue = slogan ? cues.find((cue) => String(cue.zh || cue.text || '').includes(slogan)) || null : null;
  const bookName = String(episode.book?.name || '').replace(/[《》]/g, '').trim();
  const cueText = (c) => String(c?.zh || c?.text || '');
  // 字幕拆条会把长书名切成「《蛤蟆先生」+「去看心理医生》。」，逐条找整名会漏。
  // 只在相邻（≤0.8s）且上一块不是句末标点收尾时向后拼，最多拼 4 块；
  // 命中后返回一个覆盖整段起止的合成锚点，正文首句/C4 仍按锚点 end 往后找。
  const findBookMention = (list, name) => {
    if (!name) return null;
    for (let i = 0; i < list.length; i += 1) {
      const firstText = cueText(list[i]);
      if (!firstText.trim()) continue;
      let acc = firstText;
      if (acc.includes(name)) return list[i];
      for (let j = i + 1; j < list.length && j <= i + 3; j += 1) {
        const gap = (Number(list[j].start) || 0) - (Number(list[j - 1].end) || 0);
        if (gap > 0.8) break;
        const prev = cueText(list[j - 1]).trim();
        if (/[。！？!?]$/.test(prev) && !acc.includes('《')) break;
        acc += cueText(list[j]);
        if (acc.includes(name)) {
          return {
            start: Number(list[i].start) || 0,
            end: Number(list[j].end) || 0,
            zh: acc,
            text: acc,
            _compound: true,
          };
        }
      }
    }
    return null;
  };
  const firstMention = findBookMention(cues, bookName);
  // 2026-11-04 inkflow v3：全库统一开场。钩子 → 报名语 → 快闪 → 墨+书名字 → 书名卡 → 正文同镜。
  // hook-first：钩子在报名语之前；墨窗文字=书名；书名卡不再全屏落版，而是叠在正文第一镜上。
  // 三锚点都从旁白 cue 取，避免再靠“第一句/书名”猜。
  const inkflowMode = introStyle === 'inkflow';
  const sloganText = String(visual.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim();
  const sloganStart = sloganCue ? Math.max(0, Number(sloganCue.start) || 0) : 0;
  const isSignupCue = (c) => {
    const t = cueText(c);
    return Boolean((sloganText && t.includes(sloganText)) || (bookName && t.includes(bookName)));
  };
  // 2026-11-04 用户裁决：钩子句在报名语之前（hook-first）。对标账号D原片 0–1s 是栏目语，不是钩子；
  // 这里只按用户裁决，不做“对齐对标账号D”归因。找不到前置钩子才退回报名后。
  // 钩子也可能被字幕拆成 2 条（「你没错，」+「却总在道歉。」）——把报名前所有非报名 cue
  // 合成一个锚点，否则只取第一条会丢半句、`hookTextOf` 也只画前半句。
  let inkflowHookCue = null;
  if (inkflowMode) {
    const before = cues.filter((c) => cueText(c).trim() && !isSignupCue(c)
      && (Number(c.end) || 0) <= sloganStart + 1e-6);
    const firstUnit = before[0]?.unit_id ?? before[0]?.sentence_id;
    const hookCues = firstUnit === undefined ? before : before.filter((cue) => (
      (cue.unit_id ?? cue.sentence_id) === firstUnit));
    // 没有语音单元标记的旧时间轴，只合并连续的字幕拆条；长停顿后的独立句不并入。
    const continuous = firstUnit === undefined ? hookCues.filter((cue, index) => index === 0
      || (Number(cue.start) || 0) - (Number(hookCues[index - 1].end) || 0) <= 0.8) : hookCues;
    if (continuous.length) {
      const first = continuous[0];
      const last = continuous[continuous.length - 1];
      inkflowHookCue = continuous.length === 1 ? first : {
        start: Number(first.start) || 0,
        end: Number(last.end) || 0,
        zh: continuous.map(cueText).join(''),
        text: continuous.map((cue) => String(cue?.text ?? cue?.zh ?? '')).join(''),
        _compound: true,
      };
    } else {
      inkflowHookCue = cues.find((c) => !isSignupCue(c)
        && (Number(c.start) || 0) >= sloganStart - 1e-6) || null;
    }
  }
  const inkflowBookCue = inkflowMode ? firstMention : null;
  // 书名 cue 可能拆出「》。」这种纯标点 part；C4 要的是正文首句，必须跳过无语音内容的 part。
  const hasSpeech = (c) => /[\u4e00-\u9fffA-Za-z0-9]/.test(String(c.zh || c.text || ''));
  const inkflowBodyCue = inkflowMode && inkflowBookCue
    ? cues.find((c) => c !== inkflowBookCue && hasSpeech(c)
      && (Number(c.start) || 0) >= (Number(inkflowBookCue.end) || 0) - 1e-6) || null
    : null;
  // inkflow 固定段长：墨 1.0s；hook_hold_s 默认 0（hook-first，不再额外停钩子）。
  const inkflowLandS = inkflowMode
    ? Math.max(0.8, Math.min(1.2, Number(visual.flash_land_s ?? EPISODE_DEFAULTS.visual.flash_land_s ?? 1.0)))
    : 0;
  // hook-first：墨窗文字=书名，停留=墨段本身；不再在卡前额外加 hookHold。
  const inkflowHookHold = inkflowMode
    ? Math.max(0, Math.min(1.6, Number(visual.hook_hold_s ?? 0)))
    : 0;
  const flashCfg = parseFlashAt(visual, firstMention);
  // 2026-10-24 深夜定版(ASR 实测对标账号A:栏目语 0-1.1s/书名 2.9-4.4s 都是**念**的,只是不给字幕):
  // 报名段(栏目语+书名)在旁白流内,开场由旁白锚定 —— leadS 认栏目语 cue 的实际位置(在 0 即 0),
  // intro_lead_s 只在 ritual(旁白无报名段)模式下当无声栏目卡时长。
  let leadS = sloganCue ? Math.max(0, Number(sloganCue.start) || 0)
    : Math.max(0, Number(visual.intro_lead_s ?? EPISODE_DEFAULTS.visual.intro_lead_s));
  let sloganS = sloganCue ? String(visual.intro_slogan_s).toLowerCase() === 'auto'
    ? Math.max(0.3, Number(sloganCue.end) - Number(sloganCue.start)) : Math.max(0, Number(visual.intro_slogan_s ?? 1)) : 0;
  // 2026-10-24 晚对齐对标账号A(开场四段仪式):旁白**没有**栏目语时,不再是"书名卡 0s 常驻的裸开场",
  // 而是 无声栏目卡(intro_lead_s 秒,大字「今天分享的是」) → 书封快闪 → 识别段 → 配音整体平移 headS 进。
  // 复用栏目语段的渲染与时间轴公式(leadS=0、sloganS=cardS),flashAt/headS 公式不动;
  // 旁白含栏目语 = 现行进场(报名段在旁白流内);旁白无栏目语 = ritual(无声栏目卡+整体平移)。
  let ritual = false;
  if (!sloganCue) {
    ritual = true;
    leadS = 0;
    sloganS = Math.max(0, Number(visual.intro_lead_s ?? EPISODE_DEFAULTS.visual.intro_lead_s));
  }
  // 2026-10-25 对齐对标账号A节奏:栏目语说完后栏目卡**多停 0.45s** 再进快闪(对标账号A:人声止于 1.1s,卡到 1.5s 才切) ——
  // 立刻闪会显得赶。停留量可配,intro_card_linger_s。
  const cardLingerS = (dropMode || inkflowMode) ? 0 : Math.max(0, Number(visual.intro_card_linger_s
    ?? EPISODE_DEFAULTS.visual.intro_card_linger_s ?? 0.45));
  // 快闪本数可配(2026-10-26 ep033/034 定版:12 本 × 0.10s 硬切;原 9 本/0.22s 是 ep005 时代口径,
  // 上限 16 = 对标账号A前 5s 最多切点数的两倍兜底)。
  const flashCovers = Math.max(2, Math.min(16, Number(visual.flash_covers ?? EPISODE_DEFAULTS.visual.flash_covers)));
  // 2026-10-30 公共资源:12 本快闪书封里,前 N-1 本用**全作品共用**的公共书封池
  // (`audio-story-video-wizard/assets/bookplates/`),本集自己的书封永远放最后一张。
  const commonCovers = listImages(path.join(SKILL_ROOT, 'assets', 'bookplates'));
  const localCovers = listImages(path.join(root, 'assets', 'covers'));
  const flashBookName = String(episode.book?.name || '').replace(/[《》]/g, '').trim();
  // 本集书封必须文件名含书名(否则无法确认是"本集"),不拿"末张"兜底,避免误判。
  const localBook = localCovers.find((f) => flashBookName && path.basename(f).includes(flashBookName)) || '';
  // 分集自带 ≥2 张 → 用它自己那套(存量语义不变);只带本集书封或干脆没有 → 用公共池 N-1 + 本集书封。
  const fps = Math.max(1, Number(visual.fps ?? 30));
  const onGrid = (seconds) => seconds <= 0 ? 0 : Math.max(1, Math.round(seconds * fps)) / fps;
  // drop 模式(2026-11-02 对齐对标账号A蒙板落版):快闪 = N 张**别人的书**,本集书单独做落版;
  // 每张时长走 flash_slots 数组(默认 8 刀减速),黑场/交叉溶解关闭。
  const DROP_SLOTS = [0.13, 0.13, 0.13, 0.17, 0.17, 0.16, 0.20, 0.24];
  // inkflow 快闪 = 对标账号A《人生何处不清欢》原片逐帧实测的 11 段：前段 0.10–0.13、末三刀
  // 0.13/0.17/0.20 减速，总 1.4s。旧 uniform 0.10×11=1.1s 是"太紧凑"的直接原因。
  const INKFLOW_SLOTS = [0.134, 0.133, 0.10, 0.10, 0.10, 0.10, 0.10, 0.133, 0.134, 0.166, 0.20];
  let flashSlots = null;
  let ownCover = '';
  let covers;
  if (inkflowMode) {
    // inkflow：前 N-1 本**别人的书**，末张必须是**本集书**（对标账号A同构：
    // 末张主题书 → 墨当蒙板吃书封 → 正文第一镜）。本集书仍会出现在书名卡缩略图。
    const nRaw = Number(visual.flash_covers ?? 11);
    const n = Math.max(2, Math.min(12, Number.isFinite(nRaw) ? nRaw : 11));
    const src = Array.isArray(visual.flash_slots) && visual.flash_slots.length
      ? visual.flash_slots : INKFLOW_SLOTS;
    ownCover = localBook;
    covers = localBook
      ? [...commonCovers.slice(0, Math.max(1, n - 1)), localBook]
      : commonCovers.slice(0, n);
    flashSlots = covers.map((_, i) => onGrid(Math.max(0.08,
      Number(src[i % src.length] ?? INKFLOW_SLOTS[i % INKFLOW_SLOTS.length]))));
  } else if (dropMode) {
    const nRaw = Number(visual.flash_covers ?? 8);
    const n = Math.max(2, Math.min(12, Number.isFinite(nRaw) ? nRaw : 8));
    const src = Array.isArray(visual.flash_slots) && visual.flash_slots.length ? visual.flash_slots : DROP_SLOTS;
    ownCover = localBook;
    covers = commonCovers.slice(0, n);
    flashSlots = covers.map((_, i) => onGrid(Math.max(0.08, Number(src[i % src.length] ?? DROP_SLOTS[i % DROP_SLOTS.length]))));
  } else {
    covers = (localCovers.length > 1
      ? localCovers
      : (localBook ? [...commonCovers.slice(0, Math.max(1, flashCovers - 1)), localBook] : [])
    ).slice(0, flashCovers);
  }
  const slot = inkflowMode ? (flashSlots && flashSlots[0] ? flashSlots[0] : onGrid(0.11))
    : dropMode ? (flashSlots && flashSlots[0] ? flashSlots[0] : onGrid(0.13))
      : onGrid(Math.max(0.08, Number(visual.flash_slot_s ?? EPISODE_DEFAULTS.visual.flash_slot_s)));
  const xf = (dropMode || inkflowMode) ? 0 : onGrid(Math.max(0, Math.min(0.2, Number(visual.flash_xfade_s ?? EPISODE_DEFAULTS.visual.flash_xfade_s))));
  const black = (dropMode || inkflowMode) ? 0 : onGrid(Math.max(0, Math.min(0.6, Number(visual.flash_black_s ?? EPISODE_DEFAULTS.visual.flash_black_s))));
  let holdTarget = Math.max(0.35, Number(visual.flash_hold_s ?? EPISODE_DEFAULTS.visual.flash_hold_s));
  if (inkflowMode) holdTarget = inkflowLandS + inkflowHookHold;
  const clips = path.join(root, 'visual', 'clips');
  const hasBackdrop = ['ai', 'images'].some((dir) => listImages(path.join(root, 'visual', dir)).length)
    || (fs.existsSync(clips) && fs.readdirSync(clips).some((file) => /\.mp4$/i.test(file)));
  const wanted = Math.max(0, Number(visual.intro_word_s ?? 0));
  const wordS = (dropMode || inkflowMode) ? 0 : (wanted > 0.2 && episode.book?.name && hasBackdrop ? wanted : 0);
  const flashRaw = (flashCfg.enabled && covers.length > 1)
    ? (inkflowMode
      ? flashSlots.reduce((a, b) => a + b, 0)
      : dropMode
        ? flashSlots.reduce((a, b) => a + b, 0)
        : slot * covers.length - xf * (covers.length - 1) + black)
    : 0;
  // drop 模式:识别段要覆盖书名念白(对标账号A同构:书名念白压在识别段上),按 firstMention.end 自动撑到够。
  if (dropMode && sloganCue && firstMention) {
    const need = Number(firstMention.end || 0) - (leadS + flashRaw) + 0.1;
    if (Number.isFinite(need)) holdTarget = Math.max(holdTarget, need);
  }
  const flashS = flashRaw > 0 ? flashRaw + holdTarget : 0;
  // drop 模式:栏目语直接压在轮盘上(不单独出一张栏目卡),flashAt = leadS;headS 不再加 slogan/card/word。
  const sloganMerged = Boolean(dropMode && sloganCue);
  // inkflow:headS 只到墨起点(正文第一镜是正文段,由 assemble 加进开场尾块);
  // flashS 则含墨+钩子停留,给 C1/C3 与书名卡进场用。
  const headS = inkflowMode
    ? (sloganCue ? leadS + sloganS + flashRaw : 0)
    : dropMode
      ? (sloganCue ? leadS + flashS : 0)
      : ((sloganCue || ritual) ? leadS + sloganS + cardLingerS + wordS + flashS : 0);
  const flashAt = inkflowMode
    ? (sloganCue ? leadS + sloganS : 0)
    : sloganMerged ? leadS
      : (flashCfg.at !== null && flashCfg.at !== undefined ? flashCfg.at
        : leadS + sloganS + cardLingerS + wordS);
  const landingStart = flashRaw > 0 ? flashAt + flashRaw : 0;
  const inkflowBookplateStart = landingStart > 0
    ? landingStart + inkflowLandS + inkflowHookHold : 0;
  return { cues, slogan, sloganCue, leadS, sloganS, sloganOn: Boolean(sloganCue),
    covers, fps, slot, xf, black, holdTarget, wordS, flashRaw, flashS, headS, flashAt, hasFlash: flashS > 0 && covers.length > 1,
    ritual, cardLingerS, introStyle, dropMode, ownCover, flashSlots, sloganMerged,
    inkflowMode, inkflowLandS, inkflowHookHold, inkflowHookCue, inkflowBookCue, inkflowBodyCue,
    landingStart, inkflowBookplateStart };
}

/** 计算实际开场与书名卡进场；短片关闭开场时书名卡从零时刻淡入。 */
export function introPresentation(root, episode, stem, duration = Infinity, opts = {}) {
  const voice = path.join(root, 'audio', `${stem}.mp3`);
  // 成片包含尾部留白，开场是否启用仍按真实旁白长度判定。
  if (fs.existsSync(voice)) {
    const actual = probe(voice).duration;
    if (actual > 0) duration = actual;
  }
  const layout = introLayout(root, episode, stem, opts);
  const raw = episode.visual?.montage_s;
  const isAuto = raw === null || raw === undefined || String(raw).toLowerCase() === 'auto';
  const montageS = isAuto ? layout.headS : Math.max(0, Number(raw ?? 3));
  const active = montageS > 0 && duration > montageS + 6;
  const hasFlash = Boolean(layout.hasFlash && active);
  const flashStart = Number(layout.flashAt ?? (layout.leadS + layout.sloganS + layout.wordS));
  const flashEnd = hasFlash ? flashStart + layout.flashRaw : 0;
  const bookCoverHoldEnd = hasFlash
    ? (layout.inkflowMode ? layout.landingStart + layout.inkflowLandS : flashEnd + layout.holdTarget)
    : 0;
  // inkflow 的“书名卡”是常驻叠层，不再有全屏书封识别段；封面可用窗从墨散末帧开始。
  const landS = layout.inkflowMode ? layout.inkflowLandS
    : layout.dropMode
      ? Math.max(0.4, Math.min(1.4, Number(episode.visual?.flash_land_s ?? EPISODE_DEFAULTS.visual.flash_land_s)))
      : 0;
  const bookplateStart = active
    ? (hasFlash ? (layout.inkflowMode ? layout.inkflowBookplateStart : flashEnd + landS) : layout.headS)
    : 0;
  // 识别段书封停留 holdTarget 后,开场末帧再冻住 xfIn 秒做 xfade;这段(含溶解)画面仍是书封,
  // 发布封面只能用之后的正文素材帧,不能拿书封当封面。
  // inkflow：开场→正文的溶解必须与正文段间溶解同值（xfIn=xfade），
  // 否则“墨落版=正文第一镜”会把总时长多算/少算一个 xfade。
  const introXfadeS = Math.max(0, Math.min(1.5, layout.inkflowMode
    ? Number(episode.visual?.dissolve_s ?? EPISODE_DEFAULTS.visual.dissolve_s)
    : Number(episode.visual?.intro_dissolve_s ?? EPISODE_DEFAULTS.visual.intro_dissolve_s)));
  return { layout, duration, montageS, active, hasFlash, flashStart, flashEnd, bookplateStart,
    bookplateReady: bookplateStart + BOOKPLATE_FADE_S,
    introXfadeS, bookCoverHoldEnd,
    // inkflow 落版=正文第一镜：封面可用窗从墨末开始，不把 intro xfade 算进“书封段”。
    bookCoverEnd: hasFlash ? bookCoverHoldEnd + (layout.inkflowMode ? 0 : introXfadeS) : 0 };
}
