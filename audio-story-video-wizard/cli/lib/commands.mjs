/**
 * 七个生产命令的实现:script / voice / visual / subtitle / assemble / check / render。
 *
 * 共同纪律:
 *   - 幂等:输入没变就跳过(hash 缓存),`--force` 可强制重跑
 *   - 断言:能用机器判定的都写成错误,不用散文提醒
 *   - 产物固定路径:,跨会话可恢复
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, loadEpisode, saveEpisode, readState, confirmedStages, stageTable, EPISODE_DEFAULTS, COLOR_BASELINE, resolveColorBaseline, SKILL_ROOT as SKILL_DIR, ttsPython, MOTIF_PACKS, buildTags, PYTHON, packagingParams, packagingDiff, PACKAGING_KEYS, resolveMinPeople } from './project.mjs';
import { Cache, hashInputs, hashFile } from './cache.mjs';
import { buildSpeechPlan, speechTimingErrors, productionSpeechMode } from './speech-plan.mjs';
import { voiceGenerationInputs, voiceGenerationVersion, voiceQualityErrors } from './voice-artifact.mjs';
export { voiceQualityErrors } from './voice-artifact.mjs';
import { approvedPreviewVersion, previewBuildVersion, previewInputs, previewInputDrift,
  previewRecordPath, recordPreviewBuild, writeArtifactRecord, readArtifactRecord,
  isLinkedFile, isSameFile } from './artifact-contract.mjs';
import { approvedScriptVersion, writingContract } from './writing-contract.mjs';
import { coverManifestPath } from './cover-output.mjs';
import {
  ffmpeg, probe, measureLoudness, measureBandLevel, analyzeAv, freezeStats, parseSrt, buildSrt, buildAss,
  splitChineseCue, redistribute, listImages, imageMagic, ensure, assTime, gradeChain, MASTER_LIFT, TITLE_STYLE,
  coverBookName, lastCoverMatchesBook, scanSilences, audiblePauseAt, ffmpegBin, introPresentation, introLayout, BOOKPLATE_FADE_S,
  parseFlashAt, bookLabelHookCues, filterThreadArgs, subtitleCapacity,
} from './media.mjs';
import {
  parseScript, validateScript, renderScriptTemplate, renderPackManifest, plainText, cjkCount,
  extractBenchmarkNotes, validateCaptionArtifact, parseBriefSeed, resolveScriptTemplate,
  isContentV2, briefContentGaps, validateEvidenceArtifact,
} from './text.mjs';
import { platformProfile, assess } from './metric-profiles.mjs';
import { auditAssets, measureColor, colorVerdict, auditColorPalette, auditMotifPack, epNum, MIN_CLIP_HEIGHT, visualPlan, LEDGER_REL, greenShareVerdict } from './assets.mjs';
import { prepareMaterials, auditMaterials, recordCachedMaterial, materialVerdict, materialContactSheet, quarkRequest, MaterialError } from './materials.mjs';
import { renderCovers, auditCover, coverPaths, pickBookCover, COVER_STYLES } from './cover.mjs';
import { renderFrameCandidates, coverSelectionErrors, frameCoverEvidenceErrors, coverFramePixelDiff } from './frame-cover.mjs';
import { checkHookFamily } from './hook-family.mjs';
import { resolveOpening } from './brand.mjs';
import { poolDir, pickForEpisode, poolColorCache, relabelRow, peopleIndex, POOL_ROOT } from './pool.mjs';
import { resolveBgmRef, BGM_VOL_FALLBACK } from './bgm.mjs';
import { writeDeliveryPage } from './delivery.mjs';
import { withRenderLock } from './render-lock.mjs';

export class CommandError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

/** 直接执行生产命令也要遵守进入门控，不能只保护 advance 和 run。 */
function requireGate(root, target) {
  const state = readState(root);
  const required = stageTable().entry_gates[target];
  if (required && !confirmedStages(state).has(required)) {
    throw new CommandError(`GATE BLOCKED: 进入 ${target} 需要 ${required} 已确认。先进入并验收该阶段。`, 3);
  }
  if (target === 'VOICE') {
    try { approvedScriptVersion(root, state, loadEpisode(root)); }
    catch (error) { throw new CommandError(`GATE BLOCKED: ${error.message}`, 3); }
  }
}

/** 建目录并返回它 —— 不要再用 `.keep` 哨兵文件冒充目录。 */
function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 安全地把路径塞进 `zsh -ic` 的命令串。 */
function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** 三个下游入口共用计划校验，配置或文稿变化后不能沿用旧时间轴。 */
function currentSpeechErrors(root, episode, stem, cues) {
  const plan = readJson(path.join(root, 'audio', `${stem}.speech-plan.json`), null);
  // 开场仪式的时间轴整体平移 headS(见 cmdVoice);首句间隔锚点随平移量挪。
  const shiftLayout = introLayout(root, episode, stem, { cues });
  const shiftS = shiftLayout.sloganOn ? 0 : shiftLayout.headS;
  const errors = speechTimingErrors(plan, cues, { shiftS });
  if (errors.length) return errors;
  errors.push(...voiceQualityErrors(root, stem, plan, null, episode.voice));
  try {
    const scriptFile = path.join(root, 'SCRIPT.md');
    const narration = fs.existsSync(scriptFile)
      ? plainText(parseScript(fs.readFileSync(scriptFile, 'utf8')).narration) : plan.source_text;
    if (buildSpeechPlan(narration, episode.voice).hash !== plan.hash) {
      errors.push('朗读计划与当前文稿或节奏配置不一致，请重跑 glm voice');
    }
  } catch (error) { errors.push(error.message); }
  return errors;
}

/** 列出走「人工确认」放行的单元，供状态与交付说明显式披露。 */
export function voiceAcceptedUnits(root, stem) {
  const report = readJson(path.join(root, 'audio', `${stem}.mp3.quality.json`), null);
  if (!Array.isArray(report?.units)) return [];
  return report.units.filter((unit) => unit.status === 'accepted')
    .map((unit) => ({ unit_id: unit.unit_id, reason: unit.accept?.reason || '' }));
}

/**
 * 抹掉底图右下角的 "AI生成" 水印。
 * CogView-3-Flash 免费档的已知代价 —— 提示词里避不开,只能后期处理。
 */
function stripWatermark(file, episode, log) {
  let info;
  try { info = probe(file); } catch { return false; }
  if (!info.width || !info.height) return false;
  const box = episode.visual?.watermark_box;
  let [x, y, bw, bh] = Array.isArray(box) && box.length === 4
    ? box.map(Number)
    : [
      Math.round(info.width * 0.72),
      Math.round(info.height * 0.952),
      Math.round(info.width * 0.26),
      Math.round(info.height * 0.045),
    ];
  // delogo 要求方框完整落在画面内且留 1px 边距
  x = Math.max(1, Math.min(x, info.width - 4));
  y = Math.max(1, Math.min(y, info.height - 4));
  bw = Math.max(2, Math.min(bw, info.width - x - 2));
  bh = Math.max(2, Math.min(bh, info.height - y - 2));
  const tmp = `${file}.nologo${path.extname(file)}`;
  try {
    // 先按水印框 delogo,再把底部条带整条裁掉。
    // 只 delogo 会留下可见的糊斑(实测成片右下角仍有痕迹);裁掉底部不损失有效内容,
    // 因为下游 assemble 会 scale-to-cover 再 cover-crop 到内容区,多余部分本来就要裁。
    const strip = Math.max(bh + 6, Math.round(info.height * 0.045));
    const keepH = Math.max(16, info.height - strip) - (info.height % 2 === 0 ? 0 : 0);
    ffmpeg([
      '-i', file,
      '-vf', `delogo=x=${x}:y=${y}:w=${bw}:h=${bh},crop=${info.width}:${keepH - (keepH % 2)}:0:0`,
      '-frames:v', '1', tmp,
    ]);
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    log.warn(`水印处理失败(${String(err.message).slice(0, 60)}),请人眼确认右下角`);
    return false;
  }
}

/** 由画布宽度与内容比例算出内容区尺寸(宽 = 画布宽,高按比例)。 */
function contentSize(canvasW, ratio) {
  const m = String(ratio).split(':').map(Number);
  const r = (m.length === 2 && m[0] > 0 && m[1] > 0) ? m[1] / m[0] : 4 / 3;
  return [canvasW, Math.round((canvasW * r) / 2) * 2];
}

/**
 * zoompan 的**输入**尺寸(上采样后)。2026-10-17 消抖口径 ——
 * zoompan 会把裁剪窗口坐标取整到整像素,缓推速率慢时(每帧 <1 输出像素)就变成
 * "几帧不动 → 咯噔跳 1px"。把输入放大 ss 倍,1 个输入像素 = 1/ss 个输出像素,
 * 台阶同比缩小。详见 EPISODE_DEFAULTS.visual.zoom_supersample。
 * ⚠️ 只放大输入,zoompan 的 `s=` 输出尺寸不变 —— 放大输出只是多算一遍缩放,不消抖。
 * ⚠️ 尺寸必须偶数对齐(libx264 + yuv420p)。
 */
function supersampled(w, h, ss) {
  return [Math.round((w * ss) / 2) * 2, Math.round((h * ss) / 2) * 2];
}

/**
 * 帧率归一:**源帧率低于成片帧率**时用帧混合补帧,替掉 ffmpeg 默认的复制帧。
 * 2026-10-17(对标「对标账号A」逐帧实测后的自查):24fps 素材直接 `fps=30` 是复制帧,
 * 源帧在 30fps 时间轴上 3:2 抽拉 —— 有的显示 2 次、有的 1 次,逐帧差异忽大忽小,
 * 这就是"不匀 / 机器感"的第二个来源(第一个是 zoompan 取整,见 supersampled)。
 * 实测(ep027 mixkit_101384,24→30fps):帧差变异系数 0.30 → 0.14,最小帧差 0.148 → 0.329,
 * 且**渲染更快**(0.95s vs 1.20s / 5s 素材 —— 帧间差异小,编码更省)。
 * ⚠️ 只在源**低于**目标时启用:源高于目标时抽帧本来就该丢帧,再插帧只会糊。
 * ⚠️ 用 blend 不用 mci:mci 要做运动估计,慢一个量级;而我们的素材是缓慢风光/人物,
 *    混合重影肉眼不可见,mci 的光流错误(拉丝)比轻微重影更伤画面。
 */
function fpsNormalize(file, fps) {
  // 只认**真视频容器**:给静图(`-loop 1` 的 jpg/png)做补帧是纯浪费 ——
  // ffmpeg 对静图也会报一个名义帧率(常见 25),照判就会被误伤。
  if (!file || !/\.(mp4|mov|mkv|webm|m4v|mts)$/i.test(String(file))) return `fps=${fps}`;
  const src = Number(probe(file).fps || 0);
  return (src > 0 && src < fps - 0.5) ? `minterpolate=fps=${fps}:mi_mode=blend` : `fps=${fps}`;
}

function ctx(root) {
  const episode = loadEpisode(root);
  if (!episode) throw new CommandError(`找不到 episode.yaml(在 ${root})`);
  return episode;
}

/** 读本集 BRIEF.md 里的种子字段（种子ID/欲望/冲突/规律）；没登记返回 null。 */
function readBriefSeed(root) {
  const p = path.join(root, 'BRIEF.md');
  if (!fs.existsSync(p)) return null;
  try { return parseBriefSeed(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function epStem(episode) {
  return String(episode.episode || 'ep001').trim();
}

/** 旁白句级时间轴(`audio/<stem>.timing.json`);还没配音时返回空数组。 */
function readVoiceTiming(root, stem) {
  return readJson(path.join(root, 'audio', `${stem}.timing.json`), []);
}

/**
 * 铺垫段白字的两行文本(`visual.hook_text`)。
 *
 * 显式配了就用显式的;**缺省时从旁白第一句推导** —— 取首句、在最靠中间的逗号处拆两行。
 * 🔴 为什么要兜底(2026-10-11 ep017/018/019 三集实案):`hook_text` 曾经**只写在
 * `assets/episode-template.yaml`**(那份文件代码从不读,只在 saveEpisode 的表头注释里被提到),
 * 没进 `EPISODE_DEFAULTS` ⇒ `glm init` 出来的新集 yaml 没有这个键 ⇒ 这里是 `undefined` ⇒
 * **白字整段一个都不画**,而 `glm check` 只校验 `hook_hold_s`、从不校验它在场 —— 三集静默丢。
 * 推导顺带消掉"换稿忘改 = 画面说 A、旁白说 B"的低级事故:画面字永远等于旁白字。
 */
export function hookTextOf(episode, voiceTiming, opts = {}) {
  const raw = opts.ignoreExplicit ? '' : episode.visual?.hook_text;
  const explicit = (Array.isArray(raw) ? raw : String(raw ?? '').split('\n'))
    .map((s) => String(s).trim()).filter(Boolean);
  if (explicit.length) return explicit;
  // 字幕 cue 的 text 可能是空串、zh 才有正文；?? 不会回退空串，会让钩子字整段丢失。
  const first = String(voiceTiming?.[0]?.text || voiceTiming?.[0]?.zh || '').trim();
  // inkflow：墨透钩子字是居中大字，短句优先单行（旧白字的两行拆分只留给超长句）。
  if (first && Number(opts.singleLineMax) > 0 && Array.from(first).length <= Number(opts.singleLineMax)) {
    return [first.replace(/[。！？!?…；;、，,]+$/u, '').trim()];
  }
  return first ? splitHookLines(first) : [];
}

/** 正文钩子 → 白字两行:先按句号断,再按最靠中间的逗号断;都没有且超长则对半断。 */
function splitHookLines(sentence) {
  const body = String(sentence)
    .replace(/[「」『』“”"《》]/g, '')
    .replace(/[。！？!?…；;、，,]+$/g, '')
    .trim();
  if (!body) return [];
  const sentences = body.split(/[。！？!?]/).map((s) => s.replace(/[，,、；;]+$/, '').trim()).filter(Boolean);
  if (sentences.length >= 2 && sentences.every((s) => Array.from(s).length <= 16)) {
    return sentences.slice(0, 2);
  }
  const marks = [...body.matchAll(/[，,]/g)].map((m) => m.index);
  if (!marks.length) {
    if (body.length > 8) {
      const mid = Math.round(body.length / 2);
      return [body.slice(0, mid).trim(), body.slice(mid).trim()].filter(Boolean);
    }
    return [body];
  }
  const mid = body.length / 2;
  const cut = marks.reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
  return [body.slice(0, cut).trim(), body.slice(cut + 1).trim()].filter(Boolean);
}

/**
 * 白字挂多久(`visual.hook_hold_s`):显式写了就用显式值;
 * `null`/缺省 = **自动取旁白第一句的实测时长**(跑完 glm voice 就有,不用手抄)。
 * 旧口径是写死兜底 2.6 —— 第一句变长/变短后字比声音早消失(见 glm check 的"钩子白字挂"判据)。
 */
export function hookHoldOf(episode, voiceTiming) {
  const v = episode.visual?.hook_hold_s;
  if (v !== null && v !== undefined && Number(v) > 0.05) return Number(v);
  const first = voiceTiming?.[0];
  return first ? Math.max(0, Number(first.end) - Number(first.start)) : 0;
}

/**
 * 开场**底边字幕的屏蔽窗口**(秒区间):报名段画面上已有栏目卡/书名卡,不再重复写底部字幕。
 *
 * 2026-10-24 深夜 ASR 定版:对标账号A报名段(栏目语 0–1.1s + 书名 2.9–4.4s)**念但不给字幕**,
 * 底部字幕从正文钩子才起。因此 legacy(旁白含报名段)抑制到书名 cue 结束;ritual(旁白整体
 * 平移、开场无人声)不需要抑制。
 * 2026-11-03 用户裁决:**前置钩子段照常出底边字幕**(与正文同一套样式,不压暗);
 * 只有报名段(栏目语+书名)按设计无字。`cmdSubtitle`(烧字幕)与 `cmdCheck`
 * (开场无字窗口判据)共用这一份,不许各算一套。
 */
export function subtitleSuppressWindows(episode, layout, voiceTiming) {
  if (!(Number(layout?.headS) > 0)) return [];
  if (layout.ritual) return [];
  const windows = [];
  const bookName = String(episode.book?.name || '').replace(/[《》]/g, '').trim();
  let bookEnd = 0;
  if (bookName) {
    const cue = (Array.isArray(voiceTiming) ? voiceTiming : [])
      .slice(0, 8).find((c) => String(c.zh || c.text || '').includes(bookName));
    if (cue) bookEnd = Number(cue.end) || 0;
  }
  const signupEnd = Math.max(
    Number(layout.leadS) + Number(layout.sloganS),
    bookEnd > layout.leadS ? bookEnd + 0.3 : 0,
  );
  // hook-first：开场 0s 起（钩子居中字，不走底边），到书名 cue 结束+0.3s 全部让位。
  const suppressFrom = layout.inkflowMode ? 0 : layout.leadS;
  if (signupEnd > suppressFrom) windows.push([suppressFrom, signupEnd]);
  if (Number(layout.wordS) > 0) {
    const wordFrom = Number(layout.leadS) + Number(layout.sloganS);
    windows.push([wordFrom, wordFrom + Number(layout.wordS)]);
  }
  return windows.filter(([s, e]) => e - s > 0.05);
}

const CUE_WORD_SEGMENTER = (() => {
  try {
    return typeof Intl !== 'undefined' && Intl.Segmenter
      ? new Intl.Segmenter('zh', { granularity: 'word' })
      : null;
  } catch {
    return null;
  }
})();

/**
 * 超长分句 → 若干单行。
 *
 * 2026-11-04 修:旧实现按 `lineCap` 硬切,13 字分句会拆成 12+1,
 * 「却没说出真正卡住你的地方」被切成「…你的地」+「方」——单字只闪 0.36s,
 * 观众看到的是断字而不是换行(ep046 实案)。现在按词边界均衡拆:
 * 先把分句切成词,再按「目标字数」收行,避免尾条过短;词本身超宽时才硬切。
 */
function splitLongClause(clause, lineCap) {
  const chars = Array.from(clause);
  if (chars.length <= lineCap) return [clause];
  const count = Math.ceil(chars.length / lineCap);
  const target = Math.ceil(chars.length / count);
  const segments = CUE_WORD_SEGMENTER
    ? [...CUE_WORD_SEGMENTER.segment(clause)].map((s) => s.segment)
    : chars;
  const chunks = [];
  let cur = '';
  const flush = () => { if (cur) { chunks.push(cur); cur = ''; } };
  for (const segment of segments) {
    const parts = Array.from(segment);
    if (parts.length > lineCap) {
      flush();
      for (let i = 0; i < parts.length; i += lineCap) chunks.push(parts.slice(i, i + lineCap).join(''));
      continue;
    }
    const curLen = Array.from(cur).length;
    // 当前行已接近目标、或再加会越界:先收行,别在词中间下刀。
    if (cur && (curLen + parts.length > lineCap
      || (curLen + parts.length > target && chunks.length < count - 1))) flush();
    cur += segment;
  }
  flush();
  return chunks;
}

/**
 * 语义单元 → 字幕条(只拆文字,**不改时间窗**;时间按字数比例在调用处分摊)。
 *
 * `lineCap` = 渲染层每行字数;`cap` = 单条容量(行数 × 行长)。
 * 2026-11-03 起框架默认 `max_lines: 1` ⇒ cap = lineCap = 12:13 字以上的分句一律继续拆,
 * 每条必然单行;若某集显式写 `max_lines: 2`,13~24 字的整分句仍允许一条两行(存量兼容)。
 * 单独抽出来是为了让"单行"这条口径能被反向测试钉住(tests/test_subtitle_single_line.mjs)。
 */
export function chunkSemanticCue(text, maxChars, maxLines) {
  const lineCap = Math.max(6, Number(maxChars) || 12);
  const cap = subtitleCapacity(maxChars, maxLines);
  const chunks = [];
  let cur = '';
  for (const clause of String(text).split(/(?<=[，、：；])/u).filter(Boolean)) {
    if (cur && (cur + clause).length > lineCap) { chunks.push(cur); cur = ''; }
    if (clause.length > lineCap) {
      if (clause.length <= cap) { chunks.push(clause); continue; }   // 只有显式 max_lines≥2 才会走到
      chunks.push(...splitLongClause(clause, lineCap));
      continue;
    }
    cur += clause;
  }
  if (cur) chunks.push(cur);
  // 单行模式：末条若只剩一个可见字（标点不计），从上一档回拨一个字。
  // 否则「…头顶的」+「伞」会让单字只闪 0.3s，观众看到的是断字而不是换行。
  if (chunks.length >= 2) {
    const visible = (s) => Array.from(s)
      .filter((ch) => !/[，。！？、；：,.!?;:]/u.test(ch)).length;
    const last = Array.from(chunks[chunks.length - 1]);
    const prev = Array.from(chunks[chunks.length - 2]);
    if (visible(last.join('')) <= 1 && prev.length > 2) {
      last.unshift(prev.pop());
      chunks[chunks.length - 2] = prev.join('');
      chunks[chunks.length - 1] = last.join('');
    }
  }
  return chunks;
}

function pct(value) {
  return `${(value * 100).toFixed(1)}%`;
}

// ================================================================ script

export function cmdScript(root, args, log) {
  const episode = ctx(root);
  const budget = log.budget;
  const scriptFile = path.join(root, 'SCRIPT.md');
  const packDir = ensure(path.join(root, 'writing-pack', 'manifest.md'));

  if (args.flags['pack-only']) {
    // 真的把对标的「学/避」抽进写作包 —— 只塞一句"已抓取 N 份证据"等于没消费。
    // 画面选材条件在抽取边界剔除：写作包和后续 VISUAL 都不承接“匹配书中元素”。
    let benchmark = null;
    const benchMd = path.join(root, 'BENCHMARKS.md');
    if (fs.existsSync(benchMd)) {
      const dropped = [];
      const notes = extractBenchmarkNotes(fs.readFileSync(benchMd, 'utf8'), {
        onVisualSelection: (lines) => dropped.push(...lines),
      });
      if (dropped.length) {
        log.warn(`BENCHMARKS「学/避」里有 ${dropped.length} 条画面选材条件，已从写作包剔除；VISUAL 只按 style-pack 第 3 层选材`);
      }
      if (notes) {
        benchmark = notes;
        log.info('已把 BENCHMARKS.md 的「学/避」抽进写作包');
      } else if (dropped.length) {
        benchmark = '（BENCHMARKS 的「学/避」只含画面选材条件，已剔除；本集写作未采用对标侧重）';
      } else {
        benchmark = 'BENCHMARKS.md 里没有「学 / 避 决策」小节 —— 写手拿不到对标侧重';
        log.warn(benchmark);
      }
    } else {
      const dir = path.join(root, 'benchmarks');
      const sheets = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
      benchmark = sheets.length
        ? `已抓取 ${sheets.length} 份证据(见 benchmarks/),但还没写成 BENCHMARKS.md`
        : null;
      if (sheets.length) log.warn(benchmark);
    }
    // 先验证全部输入，失败时不留下看似可用的半成品。
    const seed = readBriefSeed(root);
    if (isContentV2(episode)) {
      const gaps = briefContentGaps(seed);
      if (gaps.length) {
        log.err(`本集 BRIEF 缺:${gaps.join('、')} —— ep046 起先写清独有发现与证据锚，再生成写作包`);
        return 1;
      }
    }
    if (['book-label', 'literary-note'].includes(resolveScriptTemplate(episode)) && !seed) {
      const msg = '本集 BRIEF 未登记种子（种子ID/欲望/冲突/规律）——2026-10-29 起每集必须先取种子再写稿，见 seeds/seed-bank.md';
      if (epNum(epStem(episode)) >= 38) { log.err(msg); return 1; }
      log.warn(msg);
    }
    const manifest = renderPackManifest(episode, budget, benchmark, seed);
    const packRoot = path.dirname(packDir);
    // 在同级临时目录生成、完整校验后原子换包；失败保留旧包，不能新旧混用。
    const staging = fs.mkdtempSync(path.join(path.dirname(packRoot), '.writing-pack-'));
    const previous = `${packRoot}.previous-${process.pid}`;
    let committed = false;
    try {
    const snapshot = (source, target, replacements = []) => {
      let text = fs.readFileSync(source, 'utf8');
      for (const [from, to] of replacements) text = text.replaceAll(from, to);
      fs.writeFileSync(path.join(staging, target), text);
    };
    const common = [
      ['../assets/writer-rules.md', 'writer-rules.md'],
      ['../assets/script-review-template.md', 'script-review-template.md'],
      ['../assets/brief-template.md', 'brief-template.md'],
      ['../assets/source-card-template.md', 'source-card-template.md'],
      ['../references/selection.md', 'selection.md'],
      ['../references/content-sources.md', 'content-sources.md'],
      ['../../seeds/seed-bank.md', 'seed-bank.md'],
    ];
    snapshot(path.join(SKILL_DIR, 'assets', 'writer-rules.md'), 'writer-rules.md');
    for (const name of ['script-review-checklist.md', 'selection.md', 'content-sources.md',
      'narration-craft.md', 'writing-and-review.md', 'writing-craft.md', 'content-experiment.md']) {
      snapshot(path.join(SKILL_DIR, 'references', name), name, common);
    }
    for (const name of ['script-review-template.md', 'brief-template.md', 'source-card-template.md',
      'quote-check-template.md', 'reader-voice-template.md']) {
      snapshot(path.join(SKILL_DIR, 'assets', name), name, common);
    }
    snapshot(path.join(SKILL_DIR, 'assets', 'writing-pack-manifest.md'), 'writing-pack-manifest.md');
    // 种子接进写作包：库随包下发，本集种子写进 manifest 第 0 节。
    const seedBankSrc = path.join(SKILL_DIR, '..', 'seeds', 'seed-bank.md');
    if (fs.existsSync(seedBankSrc)) {
      fs.copyFileSync(seedBankSrc, path.join(staging, 'seed-bank.md'));
      const seedBankTarget = path.join(staging, 'seed-bank.md');
      const seedBank = fs.readFileSync(seedBankTarget, 'utf8').split('\n').map((line) => (
        /^#{1,6}\s|^>\s版本|^>\s铁律|^>\s`ep/.test(line)
        || line.includes('audio-story-video-wizard/')
        || line.includes('../seeds/')
        || line.includes('../benchmark/')
        || line.includes('../大麦哥')
      ) ? null : line).filter((line) => line !== null).join('\n');
      fs.writeFileSync(seedBankTarget, seedBank);
    }
    fs.writeFileSync(path.join(staging, 'manifest.md'), manifest, 'utf8');
    // 校验暂存包本身；不读取尚未提交的正式目录。
    const stagedRoot = path.join(staging, 'project');
    fs.mkdirSync(stagedRoot);
    fs.symlinkSync(staging, path.join(stagedRoot, 'writing-pack'), 'dir');
    if (isContentV2(episode)) fs.copyFileSync(path.join(root, 'BRIEF.md'), path.join(stagedRoot, 'BRIEF.md'));
    const stagedErrors = writingContract(stagedRoot, episode).errors
      .filter((error) => /^(写作包|BRIEF)/.test(error));
    if (stagedErrors.length) {
      fs.rmSync(staging, { recursive: true, force: true });
      for (const error of stagedErrors) log.err(error);
      return 1;
    }
    if (fs.existsSync(packRoot)) fs.renameSync(packRoot, previous);
    try {
      fs.renameSync(staging, packRoot);
      committed = true;
    } catch (error) {
      if (fs.existsSync(previous) && !fs.existsSync(packRoot)) fs.renameSync(previous, packRoot);
      throw error;
    }
    // 提交后清理旧包失败不能回报“生成失败”：新包已生效，保留备份并明确告警。
    if (fs.existsSync(previous)) {
      try { fs.rmSync(previous, { recursive: true, force: true }); }
      catch (error) { log.warn(`新写作包已提交；旧包备份清理失败，请稍后手动处理 ${previous}: ${error.message}`); }
    }
    } finally {
      if (!committed) fs.rmSync(staging, { recursive: true, force: true });
    }
    if (seed) log.info(`本集种子已接入写作包:${seed.id}`);
    log.ok(`写作包已生成:${path.relative(root, packDir)}`);
    return 0;
  }

  if (!fs.existsSync(scriptFile)) {
    fs.writeFileSync(scriptFile, renderScriptTemplate(episode, budget), 'utf8');
    log.ok(`SCRIPT.md 骨架已生成:${path.relative(root, scriptFile)}`);
    log.info(`预算 ${budget.char_budget} 字 · 段数参考 ${budget.beats} · 目标 ${budget.duration_s}s`);
    log.info('填完 `## 旁白` 下各段后跑 `glm script --check` 自检。');
    return 0;
  }

  const script = parseScript(fs.readFileSync(scriptFile, 'utf8'));
  const verdict = validateScript(script, episode, budget);
  const evidence = validateEvidenceArtifact(script, episode, (() => {
    const p = path.join(root, 'review', 'QUOTE_CHECK.md');
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  })());
  verdict.errors.push(...evidence.errors);
  verdict.warnings.push(...evidence.warnings);
  if (isContentV2(episode)) {
    const gaps = briefContentGaps(readBriefSeed(root));
    if (gaps.length) verdict.errors.push(`本集 BRIEF 缺:${gaps.join('、')} —— 先写清独有发现与证据锚，再定稿`);
  }
  if (['book-label', 'literary-note'].includes(resolveScriptTemplate(episode)) && !readBriefSeed(root)) {
    const newEp = epNum(epStem(episode)) >= 38;
    const hasBrief = fs.existsSync(path.join(root, 'BRIEF.md'));
    const msg = newEp
      ? '本集未登记种子：BRIEF 缺「种子ID/欲望/冲突/规律」（或根本没写 BRIEF）——2026-10-29 起新集必须先用种子再写稿，见 seeds/seed-bank.md'
      : '本集 BRIEF 未登记种子（种子ID/欲望/冲突/规律）——2026-10-29 起先用种子再写稿，见 seeds/seed-bank.md';
    if (newEp) verdict.errors.push(msg);
    else if (hasBrief) verdict.warnings.push(msg);
  }
  const s = verdict.stats;
  log.info(`SCRIPT.md:${s.chars} 字 · ${s.beats} 段(起稿参考 ${s.beatsExpected}) · 估算 ${s.estimated_s}s(目标 ${s.target_s}s)`);
  if (verdict.prose) {
    const pr = verdict.prose;
    log.info(`文稿统计:每行 ${pr.avg_line_chars} 字 · 行长均匀度 ${(pr.balance_rate * 100).toFixed(0)}% · 你+我 ${(pr.you_per_k + pr.wo_per_k).toFixed(1)}/千 · 数字 ${pr.digit_per_k}/千(仅统计)`);
  }
  for (const w of verdict.warnings) log.warn(w);
  for (const e of verdict.errors) log.err(e);
  if (verdict.errors.length) {
    log.err(`自检未通过(${verdict.errors.length} 项),改完再跑一次。`);
    return 1;
  }
  log.ok('文稿自检通过(格式/引文标记/禁用项)；出处、语境与主线仍需人工审核');
  return 0;
}

// ================================================================ voice

/**
 * 语速沉淀(2026-10-10,用户拍板):对合成产物做**变速不变调**后处理(atempo),
 * mp3/srt/timing 三件的时间轴同步缩放 —— 单一口径,cmdVoice 与「给已出片的集补 pace」都走这里。
 * 为什么不在 TTS 里调 speed:实测旋钮响应弱 —— 0.8 与 0.9 的差被零样本合成的逐次波动
 * (±5%)淹没,0.7 也只 -7%(预期 -22%);atempo 是确定性变换,0.85 = 全片(含停顿/留白)
 * 均匀放慢 ~18%,音调不变。A/B 证据:episodes/ep012/review/speed-ab/。
 * @returns {boolean} 是否实际执行了放慢(pace 为 1/0/负值 = 关闭,返回 false)
 */
export function applyVoicePace(mp3, srt, timing, pace, log) {
  if (!pace || Number(pace) <= 0 || Number(pace) === 1) return false;
  const p = Number(pace);
  if (!Number.isFinite(p)) throw new CommandError('voice.pace 必须是有限数字');
  const cues = parseSrt(fs.readFileSync(srt, 'utf8'));
  if (!cues.length) throw new CommandError('语速沉淀:字幕为空,时间轴无法缩放');
  const tmp = `${mp3}.pace-tmp.mp3`;
  // ffmpeg() 失败会直接 throw,中间态只存在 .pace-tmp.mp3,不影响原文件
  ffmpeg(['-i', mp3, '-af', `atempo=${p}`, '-c:a', 'libmp3lame', '-q:a', '2', tmp]);
  fs.renameSync(tmp, mp3);
  const scaled = cues.map((c) => ({ ...c, start: c.start / p, end: c.end / p }));
  fs.writeFileSync(srt, buildSrt(scaled), 'utf8');
  if (timing && fs.existsSync(timing)) fs.writeFileSync(timing, JSON.stringify(scaled, null, 1), 'utf8');
  if (log?.info) log.info(`语速沉淀:atempo ${p} → 旁白放慢 ×${(1 / p).toFixed(2)},字幕/时间轴已同步缩放`);
  return true;
}

/** 本机散热设置，不写进 episode.yaml：它不改变音频，也不该参与分集配置指纹。 */
export function voiceCooldown(args = {}) {
  const raw = args.flags?.cooldown ?? process.env.GLM_VOICE_COOLDOWN ?? 15;
  const seconds = Number(raw);
  if (raw === true || !Number.isFinite(seconds) || seconds < 0 || seconds > 120) {
    throw new CommandError('--cooldown / GLM_VOICE_COOLDOWN 需要 0~120 的秒数');
  }
  return seconds;
}

export function cmdVoice(root, args, log) {
  requireGate(root, 'VOICE');
  const episode = ctx(root);
  const scriptFile = path.join(root, 'SCRIPT.md');
  if (!fs.existsSync(scriptFile)) throw new CommandError('没有 SCRIPT.md —— 先跑 `glm script` 并填稿');
  const script = parseScript(fs.readFileSync(scriptFile, 'utf8'));
  const narration = plainText(script.narration);
  if (!narration) throw new CommandError('SCRIPT.md 的「## 旁白」里没有可读文本');

  const stem = epStem(episode);
  const voiceName = episode.voice?.name || 'zh-CN-XiaoxiaoNeural';
  const rate = episode.voice?.rate || '+8%';
  const pitch = episode.voice?.pitch || '+0Hz';
  mkdirp(path.join(root, 'audio'));
  const mp3 = path.join(root, 'audio', `${stem}.mp3`);
  const srt = path.join(root, 'audio', `${stem}.srt`);
  const timing = path.join(root, 'audio', `${stem}.timing.json`);
  const textFile = path.join(root, 'audio', `${stem}.narration.txt`);

  const cache = new Cache(root);
  const engine = episode.voice?.engine || 'edge';
  const instruct = episode.voice?.instruct || '';
  const ref = episode.voice?.ref || '';
  const cosySpeed = Number(episode.voice?.cosy_speed || 1.0);
  // engine: volc —— 火山引擎「豆包语音合成 TTS 2.0」音色库(与剪映/抖音同源),
  // 走 scripts/volc_tts.py:逐句合成 + 自建 SRT/timing(该接口不返回字幕),句间停顿用 gap 控。
  const speaker = episode.voice?.speaker || 'zh_male_shenyeboke_uranus_bigtts';
  const gap = String(episode.voice?.gap ?? 0.24);
  const emotion = episode.voice?.emotion || '';
  const speechRate = String(episode.voice?.speech_rate ?? 0);
  const v = episode.voice || {};
  // 生产模式由统一朗读计划驱动；存量模式写法在入口完成兼容解析。
  const requestedMode = String(v.mode || EPISODE_DEFAULTS.voice.mode);
  // 旧配置也进入统一计划，避免仅新建分集使用正确边界。
  let mode = requestedMode;
  if (engine === 'voicestudio') {
    try { mode = productionSpeechMode(requestedMode); }
    catch (error) { throw new CommandError(error.message); }
  }
  const maxPerGroup = String(v.max_per_group ?? 3);
  // 句间停顿下限与显式留白由统一计划决定；组参数用于存量配置兼容。
  const groupGapPad = String(v.group_gap_pad ?? EPISODE_DEFAULTS.voice.group_gap_pad);
  const minSentenceGap = String(v.min_sentence_gap ?? EPISODE_DEFAULTS.voice.min_sentence_gap);
  const isolateQuotes = v.isolate_quotes ?? EPISODE_DEFAULTS.voice.isolate_quotes;
  // 规整与变速改变输出内容，必须参与缓存键。
  const pauseTh = String(episode.voice?.pause_threshold ?? 0);
  const pauseTg = String(episode.voice?.pause_target ?? '');
  const pace = Number(episode.voice?.pace ?? EPISODE_DEFAULTS.voice.pace);
  const paceS = String(pace);
  const sentenceOverrides = v.sentence_overrides ?? EPISODE_DEFAULTS.voice.sentence_overrides;
  if (!Array.isArray(sentenceOverrides)) throw new CommandError('voice.sentence_overrides 必须是对象列表');
  if (sentenceOverrides.length && engine !== 'voicestudio') {
    throw new CommandError('voice.sentence_overrides 仅支持 voicestudio');
  }
  // 局部节奏只影响装配产物，原始音频按合成文本和声音参数复用。
  const overrideKey = sentenceOverrides.length ? [JSON.stringify(sentenceOverrides)] : [];
  let speechPlan = null;
  let generationContext = null;
  let qualityPolicy = null;
  const planFile = path.join(root, 'audio', `${stem}.speech-plan.json`);
  if (engine === 'voicestudio') {
    const identity = run(ttsPython(), [path.join(SKILL_DIR, 'scripts', 'voicestudio_tts.py'),
      '--inspect-context', '--inspect-audit', '--profile-id', String(v.profile_id || EPISODE_DEFAULTS.voice.profile_id)]);
    if (!identity.ok) throw new CommandError(`无法确定配音缓存身份:${identity.stderr || identity.error}`);
    try {
      const context = JSON.parse(identity.stdout);
      generationContext = context.generation_context;
      qualityPolicy = context.quality_policy;
      if (!generationContext || !qualityPolicy) throw new Error('缺少身份字段');
    }
    catch { throw new CommandError('配音缓存身份不是有效 JSON'); }
    try { speechPlan = buildSpeechPlan(narration, v); }
    catch (error) { throw new CommandError(error.message); }
    const planText = JSON.stringify(speechPlan, null, 2);
    if (!fs.existsSync(planFile) || fs.readFileSync(planFile, 'utf8') !== planText) {
      fs.writeFileSync(planFile, planText, 'utf8');
    }
    log.info(`朗读计划 ${speechPlan.units.length} 个语义单元，按单元合成与缓存`);
  }
  const generationInputs = speechPlan ? voiceGenerationInputs(v) : null;
  // 2026-10-24 深夜(ASR 实测修正):对标账号A的报名段(栏目语 0-1.1s、书名 2.9-4.4s)**是念的**,只是不给字幕 ——
  // 报名段回归旁白流,开场由旁白锚定(introLayout legacy 路径),不再整体平移。平移机制保留给
  // 「旁白无报名段」的裸开场形态,当前脚本不触发。
  const ritualSlogan = String(episode.visual?.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim();
  const ritualShiftS = (ritualSlogan && narration.includes(ritualSlogan)) ? 0
    : introLayout(root, episode, stem, { cues: [] }).headS;
  const voiceArtifacts = [mp3, srt, timing, ...(speechPlan ? [planFile, `${mp3}.quality.json`] : [])];
  const key = hashInputs('voice', [narration, engine, voiceName, rate, pitch, instruct, ref, String(cosySpeed), speaker, gap, emotion, speechRate, episode.voice?.profile_id || '', String(episode.voice?.speed ?? ''), String(episode.voice?.seed ?? ''), String(episode.voice?.num_step ?? ''), String(episode.voice?.guidance ?? ''), mode, maxPerGroup, groupGapPad, minSentenceGap, String(isolateQuotes), pauseTh, pauseTg, paceS, 'split-v6', String(ritualShiftS), ...overrideKey,
    ...(speechPlan ? [generationInputs, speechPlan.hash, JSON.stringify(generationContext), qualityPolicy,
      hashFile(path.join(SKILL_DIR, 'scripts', 'voice_identity.py')),
      hashFile(path.join(SKILL_DIR, 'scripts', 'voicestudio_tts.py')),
      hashFile(path.join(SKILL_DIR, 'scripts', 'regulate_pauses.py')),
      hashFile(path.join(SKILL_DIR, 'scripts', 'voice_content.py')),
      hashFile(path.join(SKILL_DIR, 'assets', 'voice-cache', 'rejected-takes.json'))] : [])]);
  let generated = false;
  if (!args.flags.force && cache.hits(key, voiceArtifacts)
      && (!speechPlan || !voiceQualityErrors(root, stem, speechPlan, qualityPolicy, v).length)) {
    log.ok(`命中缓存,跳过合成(${path.relative(root, mp3)})`);
    // 命中的产物已完成变速，重复处理会改变当前版本。
    if (pace && Number(pace) > 0 && Number(pace) !== 1) {
      log.info(`语速沉淀已在上一轮应用(atempo ${pace}),本次跳过 —— 不再重复变速`);
    }
  } else {
    fs.writeFileSync(textFile, narration, 'utf8');
    if (!['edge', 'volc', 'voicestudio'].includes(engine)) {
      // 本地开源 TTS 已于 2026-10-01 全线废弃,模型权重与 venv 均已从本机清除:
      //   kokoro    → 中文带洋腔(中文从英文多说话人模型扩展,韵律迁移自英文,调不掉)
      //   chattts   → CC BY-NC 4.0 禁止商用,做出来也不能发布
      //   cosyvoice → 3.5GB 权重 + torch 全家桶,本机 M1/16G 太重
      //   melotts   → 本机 pip 构建失败
      // 结论:中文自然度目前只有云端做得到。配音走 edge,或用剪映「文本朗读」导出音频。
      // 完整选型与踩坑见 references/voice-selection.md
      const deprecated = ['cosyvoice', 'kokoro', 'chattts', 'melotts'];
      const reason = deprecated.includes(engine)
        ? `本地 TTS 引擎 "${engine}" 已废弃(模型与环境已于 2026-10-01 清除)`
        : `未知配音引擎 "${engine}"`;
      throw new CommandError(
        `${reason}\n` +
        '  可用方案:voice.engine = volc(火山豆包 TTS 2.0,音色与剪映/抖音同源)/ edge(免费云端)\n' +
        '  也可用剪映「文本朗读」导出音频后走 scripts/jianying_grab.py。\n' +
        '  选型结论见 audio-story-video-wizard/references/voice-selection.md'
      );
    }
    if (engine === 'volc') {
      const volcScript = path.join(SKILL_DIR, 'scripts', 'volc_tts.py');
      if (!fs.existsSync(volcScript)) throw new CommandError(`找不到火山 TTS 脚本:${volcScript}`);
      if (!fs.existsSync(path.join(SKILL_DIR, '.volc_tts_key')) && !process.env.VOLC_TTS_API_KEY) {
        log.warn('未找到 .volc_tts_key,且没有 VOLC_TTS_API_KEY 环境变量 —— 合成会失败');
      }
      log.info(`火山豆包 TTS 合成中…(音色 ${speaker} / ${cjkCount(narration)} 字)`);
      const pyArgs = [
        volcScript,
        '--text-file', textFile,
        '--speaker', speaker,
        '-o', mp3,
        '--srt', srt,
        '--timing', timing,
        '--gap', gap,
      ];
      if (emotion) pyArgs.push('--emotion', emotion);
      if (instruct) pyArgs.push('--instruct', instruct);
      if (speechRate !== '0') pyArgs.push('--speech-rate', speechRate);
      const r = run(ttsPython(), pyArgs);
      if (!r.ok) throw new CommandError(`火山 TTS 失败:${r.stderr || r.error}`);
    } else if (engine === 'voicestudio') {
      // 2026-10-07 ep006 A/B 定案:本地 VoiceStudio 零样本克隆替代火山(见 episodes/ep006/review/voicestudio-ab/README.md)。
      // 走 scripts/voicestudio_tts.py,与 volc_tts.py 同契约;前置:VoiceStudio.app 已启动且模型就绪。
      const vsScript = path.join(SKILL_DIR, 'scripts', 'voicestudio_tts.py');
      if (!fs.existsSync(vsScript)) throw new CommandError(`找不到 VoiceStudio TTS 脚本:${vsScript}`);
      log.info(`VoiceStudio 本地克隆合成中…(profile ${v.profile_id} / speed ${v.speed}` +
               ` / mode ${mode}${mode === 'group' ? ` ≤${maxPerGroup} 句/组` : ''}` +
               ` / ${cjkCount(narration)} 字)`);
      const pyArgs = [
        vsScript,
        '--text-file', textFile,
        '--profile-id', String(v.profile_id || 'a7d55d25'),
        '--speed', String(v.speed ?? 0.9),
        '--guidance', String(v.guidance ?? 2.0),
        '--seed', String(v.seed ?? 3),
        '--num-step', String(v.num_step ?? 32),
        '-o', mp3,
        '--srt', srt,
        '--timing', timing,
        '--gap', gap,
      ];
      pyArgs.push('--mode', mode);
      pyArgs.push('--speech-plan', planFile);
      const acceptFile = path.join(root, 'audio', `${stem}.voice-accept.json`);
      if (fs.existsSync(acceptFile)) pyArgs.push('--accept-file', acceptFile);
      pyArgs.push('--expected-context', JSON.stringify(generationContext));
      if (sentenceOverrides.length) pyArgs.push('--sentence-overrides', JSON.stringify(sentenceOverrides));
      if (mode === 'group') {
        pyArgs.push('--max-per-group', maxPerGroup);
        pyArgs.push('--group-gap-pad', groupGapPad);
        pyArgs.push('--min-sentence-gap', minSentenceGap);
        if (!isolateQuotes) pyArgs.push('--no-isolate-quotes');
      }
      if (pauseTh !== '0') {
        pyArgs.push('--pause-threshold', pauseTh);
        pyArgs.push('--pause-target', pauseTg || '0.35');
      }
      // 合成与识别交替满载、中间无空档；冷却包装在 voicestudio_tts.py 之外，配音指纹与历史验收不变。
      const cooldown = voiceCooldown(args);
      if (cooldown > 0) {
        log.info(`单元间冷却 ${cooldown}s，降低整集持续发热(--cooldown 0 关闭)`);
        pyArgs.unshift(path.join(SKILL_DIR, 'scripts', 'voice_cooldown.py'), String(cooldown));
      }
      const r = run(ttsPython(), pyArgs, { liveOutput: true, env: { PYTHONUNBUFFERED: '1' } });
      if (!r.ok) throw new CommandError(`VoiceStudio TTS 失败:${r.stderr || r.error}`);
      const report = readJson(`${mp3}.quality.json`);
      if (report) {
        const inputs = generationInputs;
        writeArtifactRecord(`${mp3}.quality.json`, { ...report, quality_policy: qualityPolicy,
          generation_inputs: inputs,
          generation_version: voiceGenerationVersion(inputs, report.generation_context, qualityPolicy) });
      }
    } else {
      log.info(`edge-tts 合成中…(音色 ${voiceName} / 语速 ${rate} / ${cjkCount(narration)} 字)`);
      const result = run(ttsPython('edge_tts'), [
        '-m', 'edge_tts',
        '--voice', voiceName,
        // 负语速(-5%)以 "-" 开头,argparse 会当 flag 报错 —— 必须用 = 连写
        `--rate=${rate}`,
        `--pitch=${pitch}`,
        '--file', textFile,
        '--write-media', mp3,
        '--write-subtitles', srt,
      ]);
      if (!result.ok) throw new CommandError(`edge-tts 失败:${result.stderr || result.error}`);
    }
    // 变速只作用于新合成产物；缓存要等变速和时间轴同步完成后再提交。
    if (!speechPlan) applyVoicePace(mp3, srt, timing, pace, log);
    generated = true;
  }

  // 语义单元保留样本级元数据；其他引擎从 SRT 派生时间轴。
  const cues = speechPlan ? readJson(timing, []) : parseSrt(fs.readFileSync(srt, 'utf8'));
  if (speechPlan) {
    // 新合成路径 cue 尚未平移(锚点 0);缓存命中路径读到的已是平移后时间轴(锚点 ritualShiftS)。
    const errors = speechTimingErrors(speechPlan, cues, { shiftS: generated ? 0 : ritualShiftS });
    errors.push(...voiceQualityErrors(root, stem, speechPlan, qualityPolicy, v));
    if (errors.length) throw new CommandError(errors.join('\n'));
  }
  if (!cues.length) throw new CommandError('edge-tts 没有产出字幕 —— 无法对轴');
  for (let i = 0; i < cues.length - 1; i++) {
    if (cues[i].end > cues[i + 1].start) cues[i].end = cues[i + 1].start;
  }
  // 开场仪式平移(仅新合成路径;缓存命中的产物已含平移,重跑会双倍平移)。
  // mp3 保持 TTS 原样(质量门绑定 audio_sha256,不能改写);平移在混音层对 [narr] 挂 adelay、
  // total 计入 headS —— 见 cmdAssemble 的 voiceShift(同一 introLayout 口径)。
  if (generated && ritualShiftS > 0) {
    const sh = (x) => Math.round((Number(x) || 0) * 1e6) / 1e6; // 微秒级:别吃掉语义间隔的判据容差
    for (const c of cues) { c.start = sh(Number(c.start) + ritualShiftS); c.end = sh(Number(c.end) + ritualShiftS); }
    log.ok(`开场仪式 ${ritualShiftS.toFixed(1)}s 先于配音(栏目卡+书封快闪+识别段):时间轴整体平移,混音层延迟人声`);
  }
  const timingText = JSON.stringify(cues, null, 1);
  // 缓存命中时保留时间戳，避免把未变化的字幕派生物误判为过期。
  if (!fs.existsSync(timing) || fs.readFileSync(timing, 'utf8') !== timingText) {
    fs.writeFileSync(timing, timingText, 'utf8');
  }

  const info = probe(mp3);
  if (generated) cache.put(key, { mp3, engine, voice: voiceName, rate, chars: cjkCount(narration) }, voiceArtifacts);
  const chars = cjkCount(narration);
  const measured = info.duration ? (chars / info.duration) * 60 : 0;
  log.ok(`配音完成:${info.duration.toFixed(1)}s · ${cues.length} 句 · 实测 ${measured.toFixed(0)} 字/分`);
  const target = Number(episode.duration_s ?? EPISODE_DEFAULTS.duration_s);
  const drift = (info.duration - target) / target;
  if (Math.abs(drift) > 0.08) {
    log.warn(`实测时长 ${info.duration.toFixed(1)}s 与计划 ${target}s 相差 ${(drift * 100).toFixed(1)}%(>8%)`);
    log.warn('  偏长 → 降低 wpm 或删句子;偏短 → 提高 wpm 或加句子。');
    log.warn('  注意:成片长度以音频为准,计划值只用于算字数。');
  }
  const wpm = Number(episode.wpm || 250);
  if (Math.abs(measured - wpm) > 25) {
    log.warn(`实测语速 ${measured.toFixed(0)} 与 episode.yaml 的 wpm=${wpm} 差距较大`);
  }
  return 0;
}

// ================================================================ voice-accept

/**
 * `glm voice-accept` —— 「机器判不了、人已听审」的正规出口。
 *
 * 场景：识别器词表里没有的音节（实测 póu：连发音正确的系统 TTS 合成「剖」都被
 * Whisper 听成「吼」，见 配音验收机制备忘）。音节比对永远差 1，换 seed / 相邻复核 /
 * 二级识别都救不了。此时由人完整听过那一条原声后，把它登记为放行。
 *
 * 约束：绑定 unit_id + 音频 SHA256（+当前 checker/policy 由 quality.json 保证）。
 * 重跑 `glm voice` 时同一候选可复现才接受；音频一换即失效。它不是免验收标记。
 */
export function cmdVoiceAccept(root, args, log) {
  requireGate(root, 'VOICE');
  const episode = ctx(root);
  const stem = epStem(episode);
  const unitId = String(args.flags.unit || '').trim();
  const reason = String(args.flags.reason || '').trim();
  if (!unitId) throw new CommandError('用法：glm voice-accept --unit <单元id> --reason "<听审依据>" [--seed N] [--candidate <wav>]');
  if (!reason) throw new CommandError('必须写 --reason：说明为什么机器判不了、你实际听到了什么');
  const plan = readJson(path.join(root, 'audio', `${stem}.speech-plan.json`), null);
  if (!plan || !Array.isArray(plan.units)) throw new CommandError('缺少朗读计划，先跑 `glm voice`');
  const unit = plan.units.find((u) => u.id === unitId);
  if (!unit) throw new CommandError(`朗读计划里没有单元 ${unitId}`);
  const audioDir = path.join(root, 'audio');
  let candidate = args.flags.candidate ? path.resolve(String(args.flags.candidate)) : '';
  if (candidate && !fs.existsSync(candidate)) throw new CommandError(`找不到候选音频：${candidate}`);
  if (!candidate) {
    const seed = args.flags.seed !== undefined ? String(args.flags.seed) : '';
    const prefix = `${stem}.mp3.${unitId}.`;
    const found = fs.readdirSync(audioDir)
      .filter((f) => f.startsWith(prefix) && f.endsWith('.content-review.wav'))
      .filter((f) => !seed || f.includes(`.seed${seed}.`))
      .map((f) => path.join(audioDir, f));
    if (!found.length) throw new CommandError(`没找到 ${unitId} 的试听候选（audio/${prefix}*.content-review.wav）；先跑 glm voice 让它落盘`);
    found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    [candidate] = found;
  }
  const sha = hashFile(candidate);
  const file = path.join(audioDir, `${stem}.voice-accept.json`);
  const data = readJson(file, null) || { version: 1, items: [] };
  if (data.version !== 1) throw new CommandError(`voice-accept.json 版本不受支持：${data.version}`);
  if (!Array.isArray(data.items)) data.items = [];
  data.items = data.items.filter((item) => !(item.unit_id === unitId && item.wav_sha256 === sha));
  data.items.push({
    unit_id: unitId, text: unit.text,
    seed: args.flags.seed !== undefined ? Number(args.flags.seed) : null,
    wav_sha256: sha, reason, by: String(args.flags.by || 'user'), at: new Date().toISOString(),
  });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  log.ok(`已登记人工确认：${unitId}（音频 ${sha.slice(0, 12)}…）`);
  log.info(`   候选：${path.relative(root, candidate)}`);
  log.info('   下一步：重跑 `glm voice` 让它进入验收报告。请确认你已完整听过这一段——');
  log.info('   机器判不了不等于读对了，登记前的人耳听审必须真的发生。');
  return 0;
}

// ================================================================ visual

/**
 * 固定风格后缀 —— 全账号统一,不随集改。
 * 按对标的实际观感写:胶片摄影作品(不是插画/CG),低饱和冷调,轻微颗粒。
 */
const STYLE_SUFFIX = [
  '胶片摄影作品,真实相机拍摄,中画幅质感,自然光',
  '低饱和冷调,层次柔和,轻微胶片颗粒',
  '竖构图 3:4,构图干净,主体居中偏下,不做对称摆拍',
  '上方 1/6 与下方 1/4 留出干净的空白用于叠字',
  '无文字、无水印、无边框、无插画感、无浓艳 HDR',
].join(';');

function beatPrompt(beat, episode, index) {
  const book = episode.book?.name ? `与《${episode.book.name}》气质相符;` : '';
  return {
    index,
    beat: beat.title || `节拍 ${index}`,
    narration: beat.text,
    scene: '',
    prompt: `【草稿 · 待 Agent 改写为具体场景】${book}节拍内容:${beat.text.slice(0, 40)}; ${STYLE_SUFFIX}`,
    draft: true,
  };
}

/**
 * 把 Agent 写好的 scene 变成真正会用去出图的 prompt。
 * 没有 scene 就是草稿 —— 旁白原文不是画面描述,不能直接拿去生成。
 */
function applyScene(item, scene) {
  const clean = String(scene || '').trim();
  return {
    ...item,
    scene: clean,
    prompt: clean ? `${clean}; ${STYLE_SUFFIX}` : item.prompt,
    draft: !clean,
  };
}

/** 摄影路线主动准备素材；仅显式生成图片时进入生成路线。 */
export function cmdVisual(root, args, log) {
  if (args.flags.api || args.flags.placeholder) return generatedVisual(root, args, log);
  const episode = ctx(root);
  const source = episode.visual?.material_source || EPISODE_DEFAULTS.visual.material_source;
  if (source === 'pool') {
    const plan = visualPlan(root, episode);
    const videoPack = args.flags.pack || episode.visual?.motif_pack || EPISODE_DEFAULTS.visual.motif_pack;
    const imagePack = args.flags.image_pack || episode.visual?.image_pack || EPISODE_DEFAULTS.visual.image_pack;
    if (['hybrid', 'video'].includes(plan.mode) && plan.selectedClips.length < plan.minCount) {
      const code = cmdPool(root, { flags: { ...args.flags, pack: videoPack } }, log);
      if (code !== 0) return code;
    }
    const neededImages = Number(episode.visual?.images ?? episode.visual?.min_image_count ?? EPISODE_DEFAULTS.visual.images);
    if (['hybrid', 'static'].includes(plan.mode) && plan.selectedImages.length < neededImages) {
      const code = cmdPool(root, { flags: { ...args.flags, pack: imagePack, images: true, n: neededImages } }, log);
      if (code !== 0) return code;
    }
    // 干跑只报告将取什么;不能写联系表、更不能假报"素材准备完成"。
    if (args.flags['dry-run']) return 0;
    materialContactSheet(root, visualPlan(root, episode));
    log.ok('素材准备完成：review/materials/contact-sheet.jpg；请验收账号观感、画质与构图');
    return 0;
  }
  try {
    const result = prepareMaterials(root, episode, args.flags, log);
    if (args.flags['dry-run']) log.info(JSON.stringify(result));
    else log.ok('素材准备完成：review/materials/contact-sheet.jpg；请验收账号观感、画质与构图');
    return 0;
  } catch (error) {
    if (error instanceof MaterialError) throw new CommandError(`${error.code}: ${error.message}`, 1);
    throw error;
  }
}

function generatedVisual(root, args, log) {
  const episode = ctx(root);
  const budget = log.budget;
  mkdirp(path.join(root, 'visual'));
  const imagesDir = path.join(root, 'visual', 'images');
  const clipsDir = path.join(root, 'visual', 'clips');
  const clipCount = fs.existsSync(clipsDir) ? fs.readdirSync(clipsDir).filter((file) => file.endsWith('.mp4')).length : 0;
  const size = episode.visual?.size || EPISODE_DEFAULTS.visual?.size || '1080x1920';
  const narrative = [];

  // 底图提示词:一张一节拍
  const scriptFile = path.join(root, 'SCRIPT.md');
  const beats = fs.existsSync(scriptFile)
    ? parseScript(fs.readFileSync(scriptFile, 'utf8')).beats
    : [];
  // 重跑时保留 Agent 已经写好的 scene —— 否则每跑一次就白写一次
  const promptsFile = path.join(root, 'visual', 'prompts.json');
  const previous = readJson(promptsFile, null);
  const sceneByIndex = {};
  if (previous && Array.isArray(previous.prompts)) {
    for (const item of previous.prompts) {
      if (item && item.index) sceneByIndex[item.index] = item.scene || '';
    }
  }
  let carried = 0;
  const prompts = [];
  for (let i = 0; i < budget.images; i++) {
    // 图片张数与叙事节拍不是 1:1:按比例把节拍分组,每组对应一张底图
    const beatIdx = beats.length ? Math.floor((i * beats.length) / budget.images) : 0;
    const beat = beats[beatIdx] || { text: `第 ${i + 1} 张底图的氛围画面` };
    const base = applyScene(beatPrompt(beat, episode, i + 1), sceneByIndex[i + 1]);
    if (base.scene) carried += 1;
    prompts.push(base);
  }
  if (carried) log.info(`沿用已写好的场景 ${carried}/${prompts.length} 条`);
  fs.writeFileSync(promptsFile, JSON.stringify({ size, prompts }, null, 2));
  const isDraft = prompts.some((p) => p.draft);
  fs.writeFileSync(path.join(root, 'visual', 'prompts.md'), [
    `# 底图提示词 — ${episode.title || episode.episode}`,
    '',
    `- 尺寸:${size}(**必须显式传**,CogView 漏传会出 1024×1024 方图)`,
    `- 张数:${prompts.length}(= 节拍数)`,
    '- 中文文字**绝不用图像模型画**;书名/字幕一律代码 + 字体排版',
    isDraft ? '- ⚠️ **当前是草稿**:旁白原文不是画面描述。请把每条 `scene` 改写成具体场景后,再据此出图。' : '',
    '',
    ...prompts.map((p) => [
      `## ${p.index}. ${p.beat}`,
      '',
      `- 旁白:${p.narration || '—'}`,
      `- 场景:${p.scene || '⬜ 待写'}`,
      '',
      '```',
      p.prompt,
      '```',
      '',
    ].join('\n')),
  ].filter((line) => line !== '').join('\n'), 'utf8');
  log.ok(`底图提示词已写入:${path.relative(root, path.join(root, 'visual', 'prompts.md'))}(${prompts.length} 条)`);
  if (isDraft && (!clipCount || args.flags.api || args.flags.placeholder)) {
    log.warn('提示词是草稿 —— 请先按节拍改写 `prompts.json` 里的 scene,再出图');
  }

  if (args.flags.placeholder) {
    fs.mkdirSync(imagesDir, { recursive: true });
    const [w, h] = size.split('x').map(Number);
    // 一组低饱和的暗色,让叠字看得清 —— 只是占位,不是画面方案
    const palette = [
      ['0x1b2a3a', '0x3d5a73'],
      ['0x23301f', '0x4a6b3f'],
      ['0x2e2233', '0x5a4468'],
      ['0x332a1f', '0x6b5836'],
      ['0x1f2e2e', '0x3f6b68'],
      ['0x2a1f24', '0x603f4a'],
    ];
    for (let i = 0; i < prompts.length; i++) {
      const out = path.join(imagesDir, `shot_${String(i + 1).padStart(2, '0')}.jpg`);
      const [c0, c1] = palette[i % palette.length];
      ffmpeg([
        '-f', 'lavfi', '-i', `gradients=s=${w}x${h}:c0=${c0}:c1=${c1}:d=1`,
        '-frames:v', '1', '-q:v', '3', out,
      ]);
    }
    log.ok(`占位底图已生成 ${prompts.length} 张(仅供跑通管线;正式出图用 --api 或手动生成)`);
  }

  // ---- --api:走智谱 CogView 出图 ----
  // 密钥在 ~/.zshrc 里,只有交互式 shell 才会加载。所以把请求放进 `zsh -ic` 的子进程:
  // 密钥只存在于那个子进程的环境变量里,不进入 glm 主进程、不落盘、不进日志。
  if (args.flags.api) {
    if (isDraft && !args.flags['allow-draft']) {
      throw new CommandError(
        '提示词还是草稿,拒绝调用外部 API。'
        + '\n  先用 Agent 把 prompts.json 里的 scene 改写成具体场景;'
        + '\n  确实想用草稿直接出图,加 --allow-draft。',
        4,
      );
    }
    const limit = Number(args.flags.limit || prompts.length);
    const todo = prompts.slice(0, limit);
    log.info(`CogView-3-Flash(免费档)出图 ${todo.length} 张 · ${size}`);
    fs.mkdirSync(imagesDir, { recursive: true });

    const genScript = path.join(SKILL_DIR, 'cli', 'lib', 'gen_image.mjs');
    let okCount = 0;
    for (const item of todo) {
      const base = `shot_${String(item.index).padStart(2, '0')}`;
      const raw = path.join(imagesDir, `.${base}.raw`);
      const promptFile = path.join(root, '.cache', `prompt_${base}.txt`);
      fs.mkdirSync(path.dirname(promptFile), { recursive: true });
      fs.writeFileSync(promptFile, item.prompt, 'utf8');
      const cmd = [
        'node', shQuote(genScript),
        '--prompt-file', shQuote(promptFile),
        '--size', shQuote(size),
        '--out', shQuote(raw),
      ].join(' ');
      const result = run('zsh', ['-ic', cmd]);
      const line = (result.stdout || '').split('\n').reverse().find((l) => l.trim().startsWith('{'));
      let payload = null;
      try { payload = line ? JSON.parse(line) : null; } catch { payload = null; }
      if (!payload || !payload.ok) {
        const why = payload ? (payload.error || payload.status) : (result.stderr || '无输出').slice(0, 120);
        log.err(`第 ${item.index} 张出图失败:${why}`);
        continue;
      }
      // 真实格式可能与后缀不符 —— 读魔数再定名
      const magic = imageMagic(raw);
      const ext = magic === 'jpeg' ? 'jpg' : magic === 'png' ? 'png' : magic === 'webp' ? 'webp' : 'bin';
      if (ext === 'bin') { log.err(`第 ${item.index} 张不是图片,已跳过`); continue; }
      const final = path.join(imagesDir, `${base}.${ext}`);
      fs.renameSync(raw, final);
      stripWatermark(final, episode, log);
      okCount += 1;
      log.info(`  ${base}.${ext}  ${(payload.bytes / 1024).toFixed(0)} KB`);
    }
    log.ok(`出图完成 ${okCount}/${todo.length} 张`);
    if (okCount < prompts.length) log.info(`还差 ${prompts.length - okCount} 张,补跑时用 --limit 控制批量`);
  }

  // 动效与文字层规范 —— 一集定一次,全账号复用
  const template = path.join(root, 'visual', 'template.md');
  if (!fs.existsSync(template) || args.flags.force) {
    const v = episode.visual || {};
    fs.writeFileSync(template, [
      `# 画面规范 — ${episode.title || episode.episode}`,
      '',
      '## 底图',
      `- 尺寸:${size} · 图片预算:${budget.images} · 每张 ${budget.image_seconds}s`,
      '',
      '## 动效(真视频的替代品)',
      `- Ken Burns 缓推/缓拉**交替**:缩放 ${(v.zoom || [1.05, 1.12])[0]} → ${(v.zoom || [1.05, 1.12])[1]}`,
      '- **禁止来回摆动**;要"看不出在动,但退出来会发现一直在动"',
      `- 相邻图交叉溶解 ${v.dissolve_s ?? EPISODE_DEFAULTS.visual.dissolve_s}s`,
      `- 颗粒层:${v.grain ? '开' : '关'} · 粒子/尘埃层:${v.particles ? '开' : '关'} · 暗角:开`,
      '',
      '## 文字层(全账号统一,冻结后不随集改)',
      '- 顶栏:居中「《书名》+ 作者/著」',
      '- 字幕:中文金色大字在上,英文白色小字在下,底部居中',
      `- 中文单句 ≤${episode.subtitle?.max_chars ?? EPISODE_DEFAULTS.subtitle.max_chars} 字 · 最多 ${episode.subtitle?.max_lines ?? EPISODE_DEFAULTS.subtitle.max_lines} 行`,
      '- **中文文字用代码 + 字体排版,绝不用图像模型画**',
      '',
    ].join('\n'), 'utf8');
    log.ok(`画面规范已冻结:${path.relative(root, template)}`);
  }

  const images = listImages(imagesDir);
  if (images.length) {
    const magic = images.map((f) => ({ file: path.basename(f), magic: imageMagic(f), ext: path.extname(f).slice(1).toLowerCase() }));
    const bad = magic.filter((m) => !(m.magic === 'jpeg' && /^jpe?g$/.test(m.ext)) && m.magic !== m.ext);
    log.info(`底图 ${images.length}/${budget.images} 张`);
    for (const b of bad) log.warn(`魔数(${b.magic})与后缀(.${b.ext})不符:${b.file} —— 下游 ffmpeg 与质检会误判`);
  } else {
    if (clipCount) log.ok(`实拍素材已准备:${clipCount} 段 visual/clips/，按本集实拍方案继续`);
    else log.info('还没有底图。三种出图方式:--placeholder(跑通用)/ --api(智谱)/ 手动按 prompts.md 生成后放进 visual/images/');
  }
  return 0;
}

// ================================================================ subtitle

export function cmdSubtitle(root, args, log) {
  const episode = ctx(root);
  const budget = log.budget;
  const stem = epStem(episode);
  const timingFile = path.join(root, 'audio', `${stem}.timing.json`);
  if (!fs.existsSync(timingFile)) throw new CommandError('没有配音时间戳 —— 先跑 `glm voice`');
  const rawCues = readJson(timingFile, []);
  if (!rawCues.length) throw new CommandError('时间戳文件是空的');

  const maxChars = Number(episode.subtitle?.max_chars ?? EPISODE_DEFAULTS.subtitle.max_chars);
  const bilingual = episode.subtitle?.bilingual ?? EPISODE_DEFAULTS.subtitle.bilingual;
  const semantic = rawCues.some((cue) => cue.timing_source === 'samples');
  if (semantic) {
    const errors = currentSpeechErrors(root, episode, stem, rawCues);
    if (errors.length) throw new CommandError(errors.join('\n'));
  } else if (episode.voice?.engine === 'voicestudio') {
    throw new CommandError('旧配音使用估算时间轴，请先重跑 glm voice 生成语义朗读计划');
  }

  // 语义单元保持完整时间窗；其他引擎沿用原有短字幕分配。
  const maxLines = Number(episode.subtitle?.max_lines ?? EPISODE_DEFAULTS.subtitle.max_lines);
  const cap = subtitleCapacity(maxChars, maxLines);
  const rawZh = [];
  for (const cue of rawCues) {
    if (semantic) {
      const text = String(cue.text || '');
      if (text.length <= cap) { rawZh.push({ ...cue }); continue; }
      // 整句单元超出单条容量:按标点切成 ≤cap 的连续片段,时间按字数比例分配。
      // 默认单行(max_lines:1)⇒ cap=12,13 字以上必拆;显式两行时才允许 13~24 字整条两行。
      const chunks = chunkSemanticCue(text, maxChars, maxLines);
      const total = chunks.reduce((n, c) => n + c.length, 0) || 1;
      let t = Number(cue.start) || 0;
      const end = Number(cue.end) || 0;
      chunks.forEach((chunk, i) => {
        const dur = i === chunks.length - 1 ? Math.max(0.05, end - t) : (end - (Number(cue.start) || 0)) * chunk.length / total;
        rawZh.push({ ...cue, text: chunk, start: t, end: t + dur, part: i });
        t += dur;
      });
      continue;
    }
    const parts = splitChineseCue(cue.text, maxChars);
    if (!parts.length) continue;
    for (const piece of redistribute(cue, parts)) rawZh.push(piece);
  }

  // 抖动修正:短于 0.35s 的 cue 先吃掉前面的空隙,仍不够就并进上一句
  const MIN_DUR = 0.35;
  const zhCues = [];
  for (const cue of rawZh) {
    const prev = zhCues[zhCues.length - 1];
    if (!prev) { zhCues.push({ ...cue }); continue; }
    // 语义单元也会在句尾拆出「烦。」「》」这种单字/标点碎条；并回上一句，
    // 否则末字只闪 0.3s。并完的可见长度仍按硬线（maxChars+2）兜底。
    if (semantic && cue.end - cue.start < MIN_DUR) {
      const tail = stripCuePunct(cue.text);
      const prevVisible = stripCuePunct(prev.text);
      if (tail.length <= 1 && (prevVisible.length + tail.length) <= maxChars + 2) {
        prev.text += cue.text;
        prev.end = cue.end;
        continue;
      }
    }
    if (!semantic && cue.end - cue.start < MIN_DUR && cue.start - prev.end > 0.05) {
      cue.start = Math.max(prev.end + 0.02, cue.end - MIN_DUR);
    }
    if (!semantic && cue.end - cue.start < MIN_DUR && (prev.text.length + cue.text.length) <= maxChars * 2) {
      prev.text += cue.text;
      prev.end = cue.end;
      continue;
    }
    zhCues.push({ ...cue });
  }

  const cues = zhCues.map((cue) => ({ start: cue.start, end: cue.end, zh: stripCuePunct(cue.text), en: '',
    ...(semantic ? { text: cue.text, unit_id: cue.unit_id, sentence_id: cue.sentence_id,
      speech_plan_hash: cue.speech_plan_hash, ...(cue.part !== undefined ? { part: cue.part } : {}) } : {}) }));

  // 英文:优先读 agent/人工写好的对照文件
  // 🔴 **对齐口径见 alignEnglishByZh —— 句数漂了不再整份静默丢弃**(2026-10-12 ep017/ep019 实案):
  //    旧写法 `data.length === zhCues.length ? data : null`,字幕句数一漂(改稿 / 重跑 glm voice /
  //    碎句合并都漂)整份翻译就没了,ASS 退化成纯中文而退出码仍是 0。ep017 翻好的 48 条
  //    因为配音重跑后中文变 47 句而全部作废,成片就这么发了出去。
  const enJson = path.join(root, 'subtitles', `${stem}.en.json`);
  const enTxt = path.join(root, 'subtitles', `${stem}.en.txt`);
  let enRaw = null;
  let enFile = enJson;
  if (fs.existsSync(enJson)) enRaw = readJson(enJson, []);
  else if (fs.existsSync(enTxt)) {
    enFile = enTxt;
    enRaw = fs.readFileSync(enTxt, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  }
  if (bilingual && Array.isArray(enRaw) && enRaw.length) {
    const aligned = alignEnglishByZh(cues, enRaw);
    // 🔴 **按位置凑的翻译，条数不等一律拦**（2026-10-12 ep017 端到端实测逼出来的）：
    //    旧代码「48≠47 → 整份丢」是**少一半字幕**；只补 uncovered 又变成**硬凑 47 句**，
    //    中间错一位就是整条英文挂错中文 —— 比没英文更糟。只有带 at/zh 锚才谈得上"漂了还能对"。
    const positionalOnly = aligned.anchored === 0;
    const countOff = positionalOnly && enRaw.length !== cues.length;
    if (countOff || aligned.uncovered.length) {
      // 报错前先把待译清单刷成**当前这一版**:已对上的标出来,用户只补差的那几句
      const todoFile = path.join(root, 'subtitles', `${stem}.en.todo.md`);
      fs.mkdirSync(path.join(root, 'subtitles'), { recursive: true });
      fs.writeFileSync(todoFile, enTodoText(stem, cues), 'utf8');
      throw new CommandError(
        `${path.basename(enFile)} 与当前字幕轨对不上(字幕 ${cues.length} 句 / 翻译 ${enRaw.length} 条`
        + `${aligned.uncovered.length ? `，缺 ${aligned.uncovered.length} 句：${JSON.stringify(aligned.uncovered.slice(0, 2))}` : ''})\n`
        + `  —— 句数会漂(改稿 / 重跑 glm voice / 碎句合并)。**既不许静默丢英文，也不许按位置硬凑**(错一位=整条挂错)。\n`
        + `  待译清单已刷成当前这版(${path.relative(root, todoFile)})：照它把 ${stem}.en.json 改成`
        + `带 "at"(起声秒数)或 "zh"(中文原文)锚的写法，重跑 glm subtitle。\n`
        + `  本集确实不要英文 → 在 episode.yaml 写 subtitle.bilingual: false(而不是让翻译烂在半路)。`);
    }
    cues.forEach((c, i) => { c.en = stripCuePunct(aligned.en[i] || '', true); });
    if (aligned.drift) {
      log.warn('英文对照是**按位置**对上的(en.json 没带 at / zh 锚):这次条数刚好相等,'
        + `下次配音一漂就会错位。改成带 at 的写法,口径见 subtitles/${stem}.en.todo.md 顶部。`);
    }
    if (aligned.unused.length) {
      log.warn(`${aligned.unused.length} 条英文在当前字幕里找不到对应中文(旁白改过),已丢:`
        + `${JSON.stringify(aligned.unused.slice(0, 3))}`);
    }
  }

  fs.mkdirSync(path.join(root, 'subtitles'), { recursive: true });
  const zhSrt = ensure(path.join(root, 'subtitles', `${stem}.zh.srt`));
  fs.writeFileSync(zhSrt, buildSrt(cues.map((c) => ({ start: c.start, end: c.end, text: c.zh }))), 'utf8');
  const assFile = ensure(path.join(root, 'subtitles', `${stem}.ass`));
  // 字幕按**画布**排版:ASS 是最后叠上去的,坐标系是补完黑边的成片
  const [w, h] = (episode.visual?.canvas || episode.visual?.size || EPISODE_DEFAULTS.visual?.canvas || '1080x1920').split('x').map(Number);
  // 音频实际时长要先拿到:渲染管线会重做时间基准,不能用目标时长凑
  const audioInfo = probe(path.join(root, 'audio', `${stem}.mp3`));
  const actualDuration = audioInfo.duration || budget.duration_s;
  // 顶栏《书名》+ 作者 —— 对标固定元素,但**不从 0s 常驻**:
  // 开场报名段亮书名,会和栏目卡/快闪叠在一起(踩过:ep003 开场三层字相撞)。
  // 2026-10-24 深夜 ASR 实测:报名段(栏目语+书名)在旁白流内,书名卡从识别段起点进场;
  // 正文合法出现的书名(ep034 收尾「人生海海,把自己熬成自己的家」)不能当报名点。
  // 无开场段(montage_s:0)时书名卡由视频层从 0s 常驻,水印与之同步。
  const bookName = episode.book?.name || '';
  const bookAuthor = episode.book?.author || '';
  // 开场是"报名仪式"(ep033/ep034 定版):栏目卡 → 书封快闪 → 识别段书名卡 → 正文钩子。
  // 报名段不出底边字幕;书名卡从识别段起点进场,水印与之同步。
  // introHeadS 与 assemble 的开场时长同口径(`introLayout`),不会各算一套。
  const opening = introPresentation(root, episode, stem, actualDuration, {
    cues,
  });
  const layout = opening.layout;
  const introHeadS = opening.active ? opening.montageS : 0;
  // 角标淡入点 = 本集书识别段起点(= 开场结束 − 识别段时长)。
  // 识别段是真书封停住,书名同时淡入 —— 快闪段(0.10s/本)仍然不亮角标(亮了就是一片闪)。
  // 这样识别段和正文共用**同一个 ASS Style**,不会再出现"两处渲染字不一样"。
  const titleFrom = introHeadS > 0
    ? Math.max(0, introHeadS - Number(layout.holdTarget ?? 0))
    : 0;
  // 🔴 底边字幕只在**报名段**(画面上已有栏目卡/书名卡)让位;正文钩子照常走底边字幕。
  // 旧写法一刀切到整个片头,钩子 2~3 句会全程无字幕(2026-10-11 ep017/018/019 实案)。
  const suppress = opening.active ? subtitleSuppressWindows(episode, layout, rawCues) : [];
  fs.writeFileSync(assFile, buildAss(cues, {
    width: w,
    height: h,
    title: bookName ? `《${bookName}》` : '',
    author: bookAuthor ? `${bookAuthor}/著` : '',
    duration: actualDuration,
    titleFrom,
    suppress,
    bookplate: episode.visual?.bookplate !== false,
    progressive: episode.subtitle?.progressive !== false,
    // 逐字节奏/淡入走**同一个默认源**(EPISODE_DEFAULTS),别在这里写字面量 ——
    // 键只在某一集 yaml 里 = 新集吃不到(ep017~019 hook_text 同款病灶)。
    progressiveCharS: Number(episode.subtitle?.progressive_char_s
      ?? EPISODE_DEFAULTS.subtitle.progressive_char_s),
    progressiveFadeMs: Number(episode.subtitle?.progressive_fade_ms
      ?? EPISODE_DEFAULTS.subtitle.progressive_fade_ms),
    zhMaxChars: maxChars,
    zhMaxLines: Number(episode.subtitle?.max_lines ?? EPISODE_DEFAULTS.subtitle.max_lines),
    watermark: episode.visual?.watermark !== false,
    watermarkName: (typeof episode.visual?.watermark === 'string' && episode.visual.watermark.trim())
      ? episode.visual.watermark.trim()
      : (episode.visual?.watermark_name ?? EPISODE_DEFAULTS.visual.watermark_name),
    watermarkEn: episode.visual?.watermark_en,
    watermarkZh: episode.visual?.watermark_zh,
    // 2026-11-04：inkflow 水印 0–卡前隐藏（快闪/墨段不抢画面），书名卡起显示；classic 仍从识别段起。
    watermarkFrom: layout.inkflowMode ? opening.bookplateStart : titleFrom,
  }), 'utf8');
  if (introHeadS > 0) {
    const windows = suppress.map(([s, e]) => `${s.toFixed(1)}~${e.toFixed(1)}s`).join(' / ');
    if (layout.inkflowMode) {
      const hookEnd = Number(layout.inkflowHookCue?.end) || 0;
      log.info(`开场 inkflow 五段：钩子 0~${hookEnd.toFixed(2)}s · 留白 ${hookEnd.toFixed(2)}~${layout.leadS.toFixed(2)}s · 报名 ${layout.leadS.toFixed(2)}~${(layout.leadS + layout.sloganS).toFixed(2)}s`
        + ` · 快闪 ${layout.flashRaw.toFixed(1)}s · 墨+书名字 ${layout.landingStart.toFixed(2)}~${(layout.landingStart + layout.inkflowLandS).toFixed(2)}s`
        + ` · 书名卡 ${opening.bookplateStart.toFixed(2)}s → 底边字幕只在 ${windows}(开场/报名段)让位;书名卡/水印从 ${opening.bookplateStart.toFixed(1)}s 起`);
    } else {
      log.info(`开场片头 ${introHeadS.toFixed(1)}s(报名段 ${layout.leadS.toFixed(1)} + 栏目语 ${layout.sloganS.toFixed(1)}`
        + ` + 卡停留 ${Number(layout.cardLingerS || 0).toFixed(2)} + 快闪与识别 ${layout.flashS.toFixed(1)})`
        + ` → 底边字幕只在 ${windows}(报名段)让位;书名卡/水印从识别段 ${opening.bookplateStart.toFixed(1)}s 淡入`);
    }
  }
  fs.writeFileSync(path.join(root, 'subtitles', `${stem}.timing.json`), JSON.stringify(cues, null, 1), 'utf8');

  // 校验:过长 / 过短(闪烁) / 英文缺行
  // 超过 hardLimit(maxChars+2)才算越界 —— 对标实测最长 14 字,13~14 字的自然短语是允许的
  const tooLong = cues.filter((c) => c.zh.length > (maxChars + 2) * (semantic ? Number(episode.subtitle?.max_lines ?? EPISODE_DEFAULTS.subtitle.max_lines) : 1));
  const flicker = cues.filter((c) => String(c.zh || '').trim() && c.end - c.start < 0.35);
  log.ok(`字幕已生成:${cues.length} 句 · 中文 ${path.relative(root, zhSrt)} · ASS ${path.relative(root, assFile)}`);
  // 节奏按音频实际时长算,不是按目标时长 —— 否则统计会骗人
  const actual = actualDuration;
  log.info(`节奏 ${(actual / cues.length).toFixed(2)}s/句 · 每句 ${(cues.reduce((s2, c) => s2 + c.zh.length, 0) / cues.length).toFixed(1)} 字(对标实测 2.00s / 8 字,p90 12 字)`);
  if (tooLong.length) log.warn(`${tooLong.length} 句超过 ${maxChars + 2} 字,可能越出画面`);
  if (flicker.length) log.warn(`${flicker.length} 句短于 0.35s,会闪烁`);

  const hasEn = cues.some((c) => c.en);
  if (bilingual && !hasEn) {
    const todo = path.join(root, 'subtitles', `${stem}.en.todo.md`);
    fs.mkdirSync(path.join(root, 'subtitles'), { recursive: true });
    fs.writeFileSync(todo, enTodoText(stem, cues), 'utf8');
    log.warn(`英文对照缺失:已生成待翻译清单 ${path.relative(root, todo)}`);
    log.warn('当前 ASS 只烧中文。补齐英文后重跑 `glm subtitle`。');
    return 4;
  }
  if (hasEn) log.ok('中英双语已并入 ASS');
  return 0;
}

/**
 * 英文对照与中文字幕轨对齐（**不按下标整份作废**）。
 *
 * 为什么不能按下标：底部字幕轨的条数会随配音漂（`splitChineseCue` 的 ≤12 字重切 +
 * 短于 0.35s 的碎句合并都改条数）。旧写法是「条数不等 → 整份忽略」，
 * 于是 ep017 翻好的 48 条因为配音重跑后变 47 句而**全部作废**，
 * 而且只 warn 一句就静默退回纯中文、退出码 0，成片就这么发出去了。
 *
 * 三种 `en.json` 形态，抗漂能力从弱到强：
 *   1. `["en1", "en2", …]`                      —— 按**位置**对齐，只取前 min(n,m) 句；
 *      句数一漂，多出来/缺的那几句会**错位**（位置对齐没有文本信号可救），
 *      所以本函数会把漂了的位置数报出来，逼人换成形态 3。
 *   2. `[{"zh": "中文原文", "en": "…"}]`         —— 按中文文本配对，漂移免疫。
 *   3. `[{"at": 7.885, "en": "…"}]`             —— 按**起声时间**配对（= 待译清单第一列），漂移免疫。
 *
 * @param {{start:number,end:number,zh:string}[]} cues 成片口径的中文字幕轨
 * @param {Array<string|{zh?:string,en?:string,at?:number}>} raw 翻译文件原值
 * @returns {{en:(string|null)[], uncovered:string[], unused:string[], drift:boolean}}
 *          drift = 是否走了「按位置」这种会错位的对齐方式
 */
export function alignEnglishByZh(cues, raw) {
  const norm = (s) => stripCuePunct(s, true).toLowerCase().replace(/\s+/g, ' ').trim();
  const items = (raw || []).map((x) => (typeof x === 'string'
    ? { en: x, zh: '', at: null }
    : { en: String(x?.en ?? ''), zh: String(x?.zh ?? ''), at: x?.at == null ? null : Number(x.at) }));
  const en = new Array(cues.length).fill(null);
  const used = new Array(items.length).fill(false);
  let anchored = 0;

  // ① 显式锚：zh 文本 或 at 起声时间（优先，逐条精确）
  cues.forEach((c, i) => {
    const key = norm(c.zh);
    for (let k = 0; k < items.length; k += 1) {
      if (used[k]) continue;
      const it = items[k];
      const hitZh = it.zh && norm(it.zh) === key;
      const hitAt = it.at != null && Number.isFinite(it.at) && Math.abs(it.at - c.start) < 0.12;
      if (hitZh || hitAt) {
        en[i] = it.en; used[k] = true; anchored += 1; break;
      }
    }
  });

  // ② 剩下的按位置补（纯字符串数组全靠这一步）
  let drift = false;
  if (anchored === 0) {
    const n = Math.min(cues.length, items.length);
    for (let i = 0; i < n; i += 1) {
      if (en[i] == null && !used[i]) { en[i] = items[i].en; used[i] = true; }
    }
    drift = cues.length !== items.length;
  } else {
    drift = items.some((_, k) => !used[k]) || en.some((x) => x == null);
  }

  return {
    en,
    uncovered: cues.filter((_, i) => !en[i]).map((c) => c.zh),
    unused: items.filter((_, k) => !used[k]).map((x) => x.en || x.zh),
    drift,
    anchored,
  };
}

/** 待译清单正文：已对上的行标出英文，缺的标「待翻译」，用户只需补差的那几句。 */
function enTodoText(stem, cues) {
  return [
    `# 英文对照待翻译 — ${stem}`,
    '',
    `共 ${cues.length} 句。写成 \`subtitles/${stem}.en.json\`，三种形态任选：`,
    '',
    '```jsonc',
    '// ① 推荐：带 at（本表「起」列的秒数）—— 字幕句数漂移也认得出来',
    '[{ "at": 7.885, "en": "married only four months, his mother gravely ill" }]',
    '// ② 也行：带 zh 锚（把本表「中文」列原样抄进去）',
    '[{ "zh": "新婚才四个月 母亲病重", "en": "…" }]',
    '// ③ 最省事但最脆：纯字符串数组，按位置对位，句数一变就会错位',
    '["…", "…"]',
    '```',
    '',
    '补齐后重跑 `glm subtitle`。**句数对不上时它会直接报错，不会再静默退回纯中文。**',
    '要求:宁简练,不逐字硬译;专有名词与中文一致。下表中文已去掉句读标点(与成片一致)。',
    '',
    '| # | 起 | 止 | 中文 | 现在 |',
    '|---|---|---|---|---|',
    ...cues.map((c, i) => `| ${i + 1} | ${assTime(c.start)} | ${assTime(c.end)} | ${c.zh} | ${c.en || '待翻译'} |`),
    '',
  ].join('\n');
}

// ================================================================ assemble

// ---- 书籍封面板与音效 ----

/** 能排中文的字体,按"书卷气"优先级取第一个存在的;都没有就放弃封面卡。 */
const CJK_FONTS = [
  '/System/Library/Fonts/Supplemental/Songti.ttc',
  '/System/Library/Fonts/Hiragino Sans GB.ttc',
  '/System/Library/Fonts/PingFang.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
];

function cjkFont() {
  const candidates = [];
  if (TITLE_STYLE.zhFont === 'Xingkai SC') {
    try {
      const hits = fs.globSync('/System/Library/AssetsV2/**/Xingkai.ttc');
      if (hits.length) candidates.push(hits[0]);
    } catch {}
    candidates.push('/System/Library/Fonts/STXingkai.ttf');
  }
  const repoFont = path.join(SKILL_DIR, 'assets', 'fonts', 'LXGWWenKai-Medium.ttf');
  if (fs.existsSync(repoFont)) candidates.push(repoFont);
  candidates.push(...CJK_FONTS);
  for (const f of candidates) if (fs.existsSync(f)) return f;
  return null;
}

/**
 * 字幕烧进画面前**去掉句读标点**,需要停顿的地方改用空格。
 * 2026-10-04:用户要求 —— 一句话一屏时尾随的逗号/句号是噪音,大字字幕里尤其脏。
 * 书名号《》是语义标识,保留;英文缩写点(a.m.)不能吃掉。
 * 2026-10-08:引号类一并剥掉 —— 分句按句读切,摘抄的收尾「」会悬挂到下一句开头
 * (ep009 成片出现「」她十五岁那年),整句只剩一个引号时一屏就一个符号。
 * 摘抄边界由旁白自己交代(「沈从文自己说」),不靠引号。SCRIPT.md 里的「」保留,
 * 那是 glm script 统计摘抄占比的标记,只在这里剥。
 * 2026-10-11:破折号一并剥(用户反馈「字幕有好几个 -- 这个是什么」)。它与逗号同一类噪音,
 * 而且更脏:留在行尾是**悬挂**的半个标点(「祖父已经走了好些年——」),被硬切劈开时
 * 两行各挂半截(「…回去了—」/「—往后你我翻开它」)。
 * 🔴 2026-10-12 更正:这里原先写「分句层已把它归一成逗号」—— **那是假的**,
 *   `splitChineseCue` 从来没在破折号断过(已把 `…`/破折号补进 `BREAK_AFTER`)。
 *   假注释让那次"修破折号"只做了显示层剥字,就以为断句也办了。
 * 这里兜底中文短句(不经 splitChineseCue)与英文侧。只吃 em/en dash 与连续 ≥2 个半角连字符,
 * **不吃词内连字符**(well-known / 1975-1985)。
 */
function stripCuePunct(s, latin = false) {
  let t = String(s ?? '');
  t = t.replace(/[「」『』“”]/g, '');     // 直角/弯双引号,中英文都剥
  t = t.replace(/[—–―]+|-{2,}/g, ' ');   // 破折号 → 空格(与逗号同一处理)
  if (latin) {
    t = t.replace(/[,;:!?]/g, ' ');
    t = t.replace(/\.(?=\s|$)/g, '');      // 只吃句尾点,不吃 a.m. 的缩写点
  } else {
    t = t.replace(/[，。、；：！？,;:!?]/g, ' ');
    t = t.replace(/\.(?=\s|$)/g, '');
    t = t.replace(/["'‘’]/g, '');          // 直引号/弯单引号只出现在中文侧时是装饰,剥
  }
  return t.replace(/\s{2,}/g, ' ').trim();
}

/** drawtext 的 text/fontfile 值要过的转义(\ ' : % ,)。 */
function escDrawtext(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    .replace(/:/g, '\\:').replace(/%/g, '\\%').replace(/,/g, '\\,');
}

/**
 * 书籍封面板:纯代码排版(宋体金字 + 双细框),**绝不调用图像模型** ——
 * 中文进图像模型必糊必错字(参考 benchmark-notes)。
 * 对标快闪里闪的是书封/书名卡,不是节拍底图;这是把快闪从"凑数"改回"对齐对标"。
 * 输入没变就复用缓存;做 2x 尺寸再被缩回去,保证字缘锐利。
 */
/** 排一张书封卡。book 传 {name, author};roll 里多本书各一张("对标书封滚动"用)。 */
function ensureCoverCard(root, tmpDir, book, cw, ch, log, episode) {
  const bookName = String(book?.name || '').trim();
  if (!bookName) return null;
  const author = String(book?.author || '').trim();
  const font = cjkFont();
  if (!font) {
    strictFail(log, episode, '找不到中文字体 —— 封面卡与开场钩子会缺字,先装中文字体');
    return null;
  }
  const slug = String(bookName).replace(/[^\p{L}\p{N}]+/gu, '') || 'cover';
  const out = path.join(tmpDir, `cover_${slug}.png`);
  const keyFile = `${out}.json`;
  const key = hashInputs('cover-card', [bookName, author, String(cw), String(ch), font]);
  if (fs.existsSync(out) && readJson(keyFile, null)?.key === key) return out;

  const W = cw * 2;
  const H = ch * 2;
  // 书名按 6 字断行;drawtext 一行一个滤镜,不在 filter 串里塞真实换行
  const lines = [];
  for (let i = 0; i < bookName.length; i += 6) lines.push(bookName.slice(i, i + 6));
  const titleSize = Math.floor((W - 220) / 6);
  const gap = Math.round(titleSize * 0.28);
  const titleBlock = lines.length * titleSize + (lines.length - 1) * gap;
  const titleTop = Math.round(H * 0.36 - titleBlock / 2);
  const gold = '0xD9B36C';
  // 背景由 lavfi gradients 输入承载,滤镜串只放排版层
  const filters = [
    `drawbox=x=64:y=64:w=iw-128:h=ih-128:color=${gold}@0.5:t=3`,
    `drawbox=x=84:y=84:w=iw-168:h=ih-168:color=${gold}@0.22:t=1`,
  ];
  lines.forEach((line, i) => {
    filters.push(
      `drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(line)}'`
      + `:fontsize=${titleSize}:fontcolor=${gold}:x=(w-text_w)/2:y=${titleTop + i * (titleSize + gap)}`,
    );
  });
  const authorY = titleTop + titleBlock + Math.round(titleSize * 0.9);
  filters.push(
    `drawbox=x=(iw-120)/2+60:y=${authorY - 24}:w=120:h=3:color=${gold}@0.45:t=1`,
    `drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(author || ' ')}'`
    + `:fontsize=${Math.round(titleSize * 0.3)}:fontcolor=0xC9CDD6:x=(w-text_w)/2:y=${authorY}`,
  );
  ffmpeg(['-f', 'lavfi', '-i', `gradients=s=${W}x${H}:c0=0x14161d:c1=0x23262e:x0=0:y0=0:x1=0:y1=${H}`, '-frames:v', '1', '-vf', filters.join(','), out]);
  fs.writeFileSync(keyFile, JSON.stringify({ key, at: new Date().toISOString() }), 'utf8');
  log.ok(`封面卡已排版:${path.relative(root, out)}(《${bookName}》${author})`);
  return out;
}

/**
 * 生成对标级“大圆角深色透底胶囊 + 老式黑胶唱机慢速自转 / 3D 微缩图书”顶栏包装卡。
 * 严格无英文签名行，全集通用，默认 vinyl（招牌黑胶自转）。
 */
function ensureBookplate(root, tmpDir, episode, cw, ch, log) {
  const script = path.join(SKILL_DIR, 'scripts', 'render_bookplate.py');
  if (!fs.existsSync(script)) throw new CommandError('缺少书名胶囊渲染器');
  const bookName = String(episode.book?.name || '').trim();
  const author = String(episode.book?.author || '').trim();
  const mode = String(episode.visual?.bookplate_mode || 'vinyl').trim();
  const slug = String(bookName).replace(/[^\p{L}\p{N}]+/gu, '') || 'book';
  const out = path.join(tmpDir, `bookplate_${slug}.png`);
  const movOut = path.join(tmpDir, `bookplate_${slug}.mov`);
  const keyFile = `${out}.json`;
  const coversDir = path.join(root, 'assets', 'covers');
  const covers = fs.existsSync(coversDir) ? fs.readdirSync(coversDir).sort() : [];
  const key = hashInputs('bookplate', [bookName, author, String(cw), String(ch), mode, script,
    String(TITLE_STYLE.plateTitleScale), String(TITLE_STYLE.plateAuthorScale), String(TITLE_STYLE.plateStrokeScale),
    ...covers.map((file) => path.join(coversDir, file))]);
  const cachedTarget = (mode === 'vinyl') ? movOut : out;
  if (fs.existsSync(cachedTarget) && readJson(keyFile, null)?.key === key) {
    return cachedTarget;
  }

  let py = 'python3';
  try { py = ttsPython('PIL') || 'python3'; } catch {}
  const res = run(py, [script, '--episode-dir', root, '--output', out, '--width', String(cw), '--height', String(ch), '--mode', mode,
    '--title-scale', String(TITLE_STYLE.plateTitleScale),
    '--author-scale', String(TITLE_STYLE.plateAuthorScale),
    '--stroke-scale', String(TITLE_STYLE.plateStrokeScale),
    '--card-w-ratio', String(TITLE_STYLE.plateCardWidthRatio ?? 0.932),
    '--card-h-ratio', String(TITLE_STYLE.plateCardHeightRatio ?? 0.329),
    '--card-top-ratio', String(TITLE_STYLE.plateCardTopRatio ?? 0.285)]);
  if (!res.ok) {
    throw new CommandError(`书名胶囊卡生成失败:${res.stderr || res.error}`);
  }
  if (!fs.existsSync(cachedTarget) || !fs.statSync(cachedTarget).size) throw new CommandError('书名胶囊渲染器没有生成完整输出');
  fs.writeFileSync(keyFile, JSON.stringify({ key, at: new Date().toISOString() }), 'utf8');
  const finalOut = (mode === 'vinyl' && fs.existsSync(movOut)) ? movOut : out;
  const isVideo = finalOut.endsWith('.mov') || finalOut.endsWith('.mp4');
  if (mode === 'book3d' && isVideo) {
    log.warn(`书名卡声明 book3d 但 assets/covers 里没有本集书封 —— 已回退 vinyl 黑胶卡,补书封后重跑才对齐参考图`);
  }
  log.ok(`顶栏对标书名胶囊卡已生成:${path.relative(root, finalOut)}(《${bookName}》${author} · ${isVideo ? '黑胶唱机自转' : '3D立体书封'})`);
  return finalOut;
}

/**
 * strict(默认开):素材/环境缺口直接失败,不许静默降级。
 * 踩过:圆角窗生成失败静默退无框、音效缺失静默跳过 —— 成片看着"跑通了",实际缺东西,
 * 而且和已验证过的画面结构悄悄不一致。要放行得在 episode.yaml 显式写 strict:false。
 */
function strictFail(log, episode, msg) {
  if (episode?.strict === false) {
    log.warn(`${msg}(strict=false,放行)`);
    return false;
  }
  throw new CommandError(`${msg}(strict 模式:修复问题,或在 episode.yaml 写 strict:false 放行)`);
}

/**
 * 找上一集的同类资产目录(用于报错时给出"从上一集 cp"的可执行提示)。
 * 项目级资产不跨集共享,是 ep004 踩坑的根因 —— 报错必须直接指到能救急的路径。
 */
export function nearestPrevEpisodeDir(root, sub) {
  let dir = path.dirname(path.resolve(root));
  for (let i = 0; i < 3; i++) {
    const sibs = fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^ep\d+/i.test(d.name))
        .map((d) => d.name).sort().reverse()
      : [];
    const cur = path.basename(path.resolve(root));
    const prev = sibs.find((s) => s.toLowerCase() < cur.toLowerCase());
    if (prev) {
      const p = path.join(dir, prev, sub);
      if (fs.existsSync(p) && fs.readdirSync(p).length) return p;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** 音色整形链(voice.tone):assemble 混音与 check 的人声电平校验共用同一份定义,不许两处漂移。 */
export function toneChainOf(voice) {
  return voice?.tone === 'raw' ? ''
    : voice?.tone === 'radio'
      ? 'acompressor=threshold=-20dB:ratio=4:attack=6:release=150:makeup=4,'
        + 'highshelf=f=2200:g=-6,lowshelf=f=180:g=2,'
    : 'acompressor=threshold=-18dB:ratio=3:attack=8:release=120:makeup=3,highshelf=f=2500:g=-5,';
}

/** 放映机床必须配齐快门和落定声。缺了就静默少一条轨，ep024 就是这样漏的。 */
function requireFlashVoices(sfxCfg, log, episode) {
  const cover = String(sfxCfg.cover || '');
  if (!cover.endsWith('movie-projector-1441.mp3')) return;
  const missing = ['cover_volume', 'tick', 'card'].filter((key) => sfxCfg[key] == null || sfxCfg[key] === '');
  if (!missing.length) return;
  strictFail(log, episode,
    `快闪三声部不完整，缺少 ${missing.join('、')}。放映机床必须同时写 cover_volume、tick、card`);
}

/** 音效路径解析:绝对 > 项目根相对 > 技能 assets/sfx(裸文件名即指这里)。 */
/** 墨云层(2026-11-03 深夜 v2,回应用户「太深太厚 + 不够同步」):云仍只做遮罩,
 *  但不再用高 floor 把整帧压成一层灰幕。
 *  源 = assets/ink/ink-clouds.mp4(1080x1440@30,2s,水中翻墨,Pixabay 27806 竖切)。
 *  切 landS 长、gblur 1.4 保留纤维纹理(2.5 会把黑水糊成灰雾,正是「厚」的来源)。
 *  合成侧:先给底图垫一层深墨蓝黑衬,让云层暗水面露出的是「黑水」而不是旧封面鬼影;
 *  再让钟形遮罩在最后 0.25D 快速归零 —— 旧封面吞没、黑水白云翻、末帧让位,
 *  停住音与末帧同拍。在 .cache 里按参数缓存。 */
function inkFogClip(tmpDir, { cw, ch, fps, landS }, log) {
  const src = path.join(SKILL_DIR, 'assets', 'ink', 'ink-clouds.mp4');
  if (!fs.existsSync(src)) {
    throw new CommandError(`水墨落版资产缺失:${src}(assets/ink/ink-clouds.mp4 必须在库)`);
  }
  const fogF = Math.max(2, Math.round(landS * fps));
  const key = `v2-${cw}x${ch}-f${fps}-${fogF}f-${landS.toFixed(2)}`;
  const file = path.join(tmpDir, '.cache', `ink-fog-${key}.mp4`);
  if (fs.existsSync(file)) return file;
  mkdirp(path.join(tmpDir, '.cache'));
  ffmpeg([
    '-i', src,
    '-filter_complex',
    `[0:v]fps=${fps},scale=${cw}:${ch},gblur=sigma=1.4,setsar=1`,
    '-frames:v', String(fogF), '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv444p',
    '-an', file,
  ]);
  log.ok(`墨云层 ${landS.toFixed(2)}s × ${fogF} 帧(缓存 ${path.basename(file)})`);
  return file;
}

/** inkflow v12 墨云场（2026-11-04）：改用 drop 模式的 ink-clouds（水中翻墨）。
 *  ink-sweep 是中央横向墨团，无论怎么调都容易变成“中间一团”；ink-clouds 是满幅云场，
 *  左边黑、右边白烟，正好做对标账号A那种“四周拨开”的底。只取窗口 + 尺寸归一。 */
function inkCloudFieldClip(tmpDir, { cw, ch, fps, landS }, log) {
  const src = path.join(SKILL_DIR, 'assets', 'ink', 'ink-clouds.mp4');
  if (!fs.existsSync(src)) {
    throw new CommandError(`水墨云场资产缺失:${src}(assets/ink/ink-clouds.mp4 必须在库)`);
  }
  const fogF = Math.max(2, Math.round(landS * fps));
  const key = `inkfield-v1-${cw}x${ch}-f${fps}-${fogF}f`;
  const file = path.join(tmpDir, '.cache', `ink-field-${key}.mp4`);
  if (fs.existsSync(file)) return file;
  mkdirp(path.join(tmpDir, '.cache'));
  ffmpeg([
    '-stream_loop', '-1', '-i', src,
    '-vf', `scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},setsar=1,fps=${fps}`,
    '-frames:v', String(fogF), '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p',
    '-an', file,
  ]);
  log.ok(`墨云场 ${landS.toFixed(2)}s × ${fogF} 帧(缓存 ${path.basename(file)})`);
  return file;
}

/** 书封快闪亮度归一：按“实际 scale/crop 后”的 YAVG 把每本书封压到同一目标。
 *  11 本书封本身明暗差很大，硬切会 65↔170 频闪；快闪时限不动，只调每本的 brightness。 */
function coverYAvg(file, cw, ch) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-yavg-'));
  const stat = path.join(tmp, 'stats.txt');
  try {
    ffmpeg(['-v', 'error', '-y', '-i', file, '-vf',
      `scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},`
        + `scale=64:64,signalstats,metadata=print:file=${stat}`,
      '-frames:v', '1', '-f', 'null', '-']);
    const m = fs.readFileSync(stat, 'utf8').match(/YAVG=([\d.]+)/);
    return m ? Number(m[1]) : null;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function resolveSfx(root, p, log, episode) {
  if (!p) return null;
  const candidates = path.isAbsolute(p)
    ? [p]
    : [path.join(root, p), path.join(SKILL_DIR, 'assets', 'sfx', p)];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  strictFail(log, episode, `音效文件找不到:${p}(可用素材见 assets/sfx/LICENSE.md)`);
  return null;
}

/**
 * 垫底乐单独的解析顺序 —— 与音效分开，因为 BGM 有自己的曲库目录。
 *
 * 顺序：绝对路径 → 分集目录 → assets/bgm（含 candidates/）→ assets/sfx（老集兼容）。
 * 老集写的是 `old-old-love-1038.mp3`（在 assets/sfx 里），新集可以写
 * `candidates/04-felicity-pure.mp3` 或裸文件名 `04-felicity-pure.mp3`。
 * 查找顺序与 `glm bgm`（cli/lib/bgm.mjs 的 BGM_SEARCH_DIRS）保持同步。
 */
/**
 * BGM 文件解析 —— 规则本身住在 cli/lib/bgm.mjs 的 resolveBgmRef（唯一实现）。
 * 这里只负责"找不到就硬失败"，不再自己拼一套查找顺序：
 * 2026-10-23 的审查发现 check 另写了一套（只搜曲库），默认 track 住在 assets/sfx
 * 时每集都误报 exit 2 —— 规则一旦有第二份就必然分叉。
 */
export function resolveBgm(root, p, log, episode) {
  if (!p) return null;
  const hit = resolveBgmRef(root, p);
  if (hit) return hit;
  strictFail(log, episode, `BGM 找不到:${p}`
    + '(曲库见 `glm bgm list`；文件名必须与清单里的 track 一致)');
  return null;
}

/**
 * 预览与母片逐字节相同时，把预览改回指向母片的软链（省一整份视频的体积）。
 *
 * 为什么要它：`cmdRender` 只在「路径不同」时把预览复制成母带，而 `preview-build.json`
 * 又把 `preview.mp4` 的 sha256 写死 —— 母带与预览必须并存且内容一致，于是每集白占一份。
 * 2026-10-26 的治理方案用 `episode_cleanup.py --relink` 把 24 集改成软链，但那是**一次性**的：
 * 下次 `assemble` 必须先 `unlink` 链接才能写新预览（否则会把母带就地改掉），写完就变回实体文件。
 *
 * 因此把「恢复链接态」放进 assemble 自己：刚生成的构建版本已经记录完毕（`recordPreviewBuild`
 * 读的是实际内容，不比 inode），此时换链不影响指纹；`hashFile` 跟随链接，后续校验读到同一份字节。
 * 只在已有母片且逐字节相同时换 —— 母片是上一次交付的内容，换了就等于用新预览冒充旧母带。
 */
export function relinkPreviewIfDuplicated(root, stem, preview) {
  const master = path.join(root, 'renders', `${stem}.mp4`);
  try {
    if (!fs.existsSync(master) || isSameFile(preview, master)) return;
    if (hashFile(preview) !== hashFile(master)) return;
    const staging = path.join(root, 'renders', 'preview.relink.tmp');
    fs.rmSync(staging, { force: true });
    fs.symlinkSync(`${stem}.mp4`, staging);
    fs.renameSync(staging, preview);
  } catch {
    // 链接失败（跨盘/权限/符号链接不可用）就保持实体副本：功能不受影响，只是多占空间。
  }
}

/**
 * 重活锁（见 `render-lock.mjs`）：同一时刻全机只许一个 ffmpeg 重活。
 *
 * 2026-10-26 实案：命令链 `assemble && check && cover` 把两条命令串在同一条 bash 里，
 * 前一集的 check 全片解码还没结束，后一集的 assemble 已经开编 —— 两个各带
 * `-filter_threads 6 -threads 6` 的 ffmpeg 同时压 8 核，load 打到 10.30。
 * `GLM_FFMPEG_THREADS` 只限**单个**进程用几个核，限不了「同时几个」，所以必须在入口串行。
 *
 * 包装放在实现外面、而不是往函数体里加 try/finally：这个函数一千多行、几十处提前
 * return，裹一层要把整段缩进重写。同进程可重入，所以 `glm run`（先 assemble 后 check）
 * 不会自己锁死自己。
 */

/**
 * 解析 `visual.intro_clip` —— 固定开场视频(跨集复用,不随本集素材换)。
 *
 * 为什么要有:开场那段是账号的"门面",每集换一段实拍,观众认不出是同一个人做的;
 * 对标账号A的固定开场就是同一条素材反复用。配置后开场段(铺垫/栏目语/书名开窗)永远用它,
 * 正文仍从本集素材里排,互不占用。
 *
 * 取值:绝对路径 / 相对集目录 / 相对 skill 根 / 相对池根(如 `river/mixkit_2187.mp4`)。
 * 找不到直接失败 —— 不静默退回"本集第一段",否则换了配置却没生效,成片看着"跑通了"。
 */
export function resolveIntroClip(root, episode) {
  const plan = resolveOpening(episode);
  const raw = String(plan.clip || '').trim();
  if (!raw) return null;
  const candidates = [];
  if (path.isAbsolute(raw)) candidates.push(raw);
  else {
    candidates.push(path.join(root, raw));
    candidates.push(path.join(SKILL_DIR, raw));
    candidates.push(path.join(POOL_ROOT, raw));
  }
  const hit = candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (!hit) {
    throw new CommandError(`开场固定视频="${raw}" 找不到文件(试过:${candidates.map((p) => path.relative(SKILL_DIR, p)).join(' / ')})`);
  }
  return hit;
}

/** 开场素材的完整计划:文件 + 截取窗口 + 来源(品牌/分集)。 */
export function resolveIntroPlan(root, episode) {
  const plan = resolveOpening(episode);
  const file = plan.clip ? resolveIntroClip(root, episode) : null;
  return { ...plan, file };
}

export function cmdAssemble(root, args, log) {
  return withRenderLock({ label: 'assemble', root, log }, () => assembleImpl(root, args, log));
}

function assembleImpl(root, args, log) {
  requireGate(root, 'PREVIEW');
  const episode = ctx(root);
  // zoompan 上采样倍率(消抖口径,见 supersampled() 与 EPISODE_DEFAULTS.visual.zoom_supersample)。
  // 1 = 退回旧行为(抖);3 = 框架默认。
  const zss = Math.max(1, Number(episode.visual?.zoom_supersample
    ?? EPISODE_DEFAULTS.visual.zoom_supersample));
  const stem = epStem(episode);
  const audio = path.join(root, 'audio', `${stem}.mp3`);
  if (!fs.existsSync(audio)) throw new CommandError('没有配音 —— 先跑 `glm voice`');
  const ass = path.join(root, 'subtitles', `${stem}.ass`);
  // 🔴 字幕是**从配音派生**的生成物,没有理由拿旧版来烧 —— 2026-10-12 ep020 实案:
  //    改稿重跑 `glm voice` 后只跑 assemble,拿到的是旧字幕配新配音(全片字幕比人声晚 1.19s),
  //    而 assemble 当时**不校验这层依赖、也不重建**。现在检测到陈旧就**自动重建**;
  //    `glm check` ②c 保留作双保险(万一自动重建被跳过,判据仍会把成片拦下来)。
  const subTimingF = path.join(root, 'subtitles', `${stem}.timing.json`);
  const voiceTimingF = path.join(root, 'audio', `${stem}.timing.json`);
  const currentVoiceTiming = readJson(voiceTimingF, []);
  if (episode.voice?.engine === 'voicestudio' || currentVoiceTiming.some((cue) => cue.timing_source === 'samples')) {
    const errors = currentSpeechErrors(root, episode, stem, currentVoiceTiming);
    if (errors.length) throw new CommandError(errors.join('\n'));
  }
  if (fs.existsSync(voiceTimingF)) {
    const stale = Boolean(args.flags?.force)
      || !fs.existsSync(ass)
      || !fs.existsSync(subTimingF)
      || fs.statSync(subTimingF).mtimeMs < fs.statSync(voiceTimingF).mtimeMs - 1000;
    if (stale) {
      log.warn(args.flags?.force ? '强制合成(--force) —— 重建字幕' : '字幕比配音旧 —— 自动重建(旧字幕配新配音 = 全片字幕错位,见铁律 13g)');
      const code = cmdSubtitle(root, args, log);
      if (code !== 0) throw new CommandError('字幕尚未完整，请先补齐英文对照再合成', code);
    }
  }
  if (!fs.existsSync(ass)) throw new CommandError('没有字幕 —— 先跑 `glm subtitle`');
  const syncErrors = subtitleSyncErrors({ voiceTimingFile: voiceTimingF, subTimingFile: subTimingF,
    voiceTiming: readJson(voiceTimingF, []), subTiming: readJson(subTimingF, []) });
  if (syncErrors.length) throw new CommandError(syncErrors.join('\n'));
  const subtitleErrors = bilingualSubtitleErrors({
    bilingual: episode.subtitle?.bilingual ?? EPISODE_DEFAULTS.subtitle.bilingual,
    assText: fs.readFileSync(ass, 'utf8'),
    subTiming: readJson(subTimingF, []),
  });
  if (subtitleErrors.length) throw new CommandError(subtitleErrors.join('\n'), 4);
  const buildInputs = previewInputs(root);

  const plan = visualPlan(root, episode, { allowFallback: Boolean(args.flags['allow-fallback']) });
  if (plan.errors.length) throw new CommandError(plan.errors.join('；'));
  const evidence = auditMaterials(root, episode, plan);
  if (evidence.errors.length) throw new CommandError(evidence.errors.join('；'));
  const clips = plan.selectedClips;
  const staticSources = plan.selectedImages;
  const sources = plan.sources;
  const introCues = readJson(subTimingF, []);
  // 书名念白 cue 结束(+0.15s 余量) —— BGM 仪式包络的回落点(下方 bgm 链用)。
  const bnName = String(episode.book?.name || '').replace(/[《》]/g, '').trim();
  const bnCue = bnName ? introCues.find((c) => String(c.zh || c.text || '').includes(bnName)) : null;
  const bgmSwellEnd = bnCue ? (Number(bnCue.end) || 0) + 0.15 : 0;
  const opening = introPresentation(root, episode, stem, undefined, { cues: introCues });
  const { layout, montageS } = opening;
  const planDuration = Number(episode.duration_s ?? EPISODE_DEFAULTS.duration_s);
  // 2026-10-24 晚对齐对标账号A:开场仪式把配音整体平移 headS(cmdVoice 已同步平移时间轴)——
  // total 计入平移量,人声在混音层 [narr] 用 adelay 对齐;legacy(旁白含栏目语)不平移。
  const voiceShift = opening.layout.sloganOn ? 0 : opening.layout.headS;
  const total = (Number.isFinite(opening.duration) ? opening.duration : planDuration) + voiceShift;
  const intro = opening.active ? montageS : 0;
  const canvas = (episode.visual?.canvas || EPISODE_DEFAULTS.visual.canvas).split('x').map(Number);
  const [cw, ch] = contentSize(canvas[0], episode.visual?.content_ratio || EPISODE_DEFAULTS.visual.content_ratio);
  const bar = Math.round((canvas[1] - ch) / 2);
  const fps = layout.fps;
  const zoom = episode.visual?.zoom || EPISODE_DEFAULTS.visual.zoom;
  const xfade = Number(episode.visual?.dissolve_s ?? EPISODE_DEFAULTS.visual.dissolve_s);

  // 各开场段连续消费原片，避免从同一位置重复播放。
  const introPlan = resolveIntroPlan(root, episode);
  const fixedIntro = introPlan.file;
  if (introPlan.ignoredEpisodeValue) {
    log.warn(`本集 episode.yaml 写了 intro_clip="${introPlan.ignoredEpisodeValue}",但品牌开场由 assets/brand/opening.json 统一规定 —— 已忽略。`
      + '真要覆盖,写 visual.brand_override: true');
  }
  if (fixedIntro) {
    log.info(`开场固定视频:${path.relative(SKILL_DIR, fixedIntro)}`
      + `(来源:${introPlan.source === 'brand' ? '品牌资产' : '分集配置'} · 窗口 ${introPlan.in}~${introPlan.out}s)`);
  }
  const clipCursor = new Map(clips.map((f) => [f, 0]));
  // 固定开场的截取窗口:源片很长,只取指定那一段(见 visual.intro_clip_in/out)
  const fixedIntroIn = Math.max(0, Number(introPlan.in) || 0);
  const fixedIntroOut = Math.max(0, Number(introPlan.out) || 0);
  const takeClip = (file, dur, label) => {
    if (!file || !(dur > 0.05)) return null;
    const total = probe(file).duration;
    let start = clipCursor.get(file) ?? 0;
    if (fixedIntro && file === fixedIntro && !clipCursor.has(file)) start = Math.min(fixedIntroIn, Math.max(0, total - dur));
    if (fixedIntro && file === fixedIntro && fixedIntroOut > fixedIntroIn) {
      dur = Math.min(dur, fixedIntroOut - fixedIntroIn);
    }
    let wrapped = false;
    if (start + dur > total - 0.05) { start = 0; wrapped = true; }
    clipCursor.set(file, start + dur);
    if (wrapped) {
      log.warn(`素材「${path.basename(file)}」只有 ${total.toFixed(1)}s,${label} 要 ${dur.toFixed(1)}s`
        + ` → 只能回绕到 0 秒,这一段会和前面的画面重复。补素材,或调小该段时长。`);
    }
    return { file, start, wrapped };
  };
  // 配额超过原片长度时必须让输入真正循环，不能只重置逻辑游标。
  const clipInput = (p) => (p.wrapped ? ['-stream_loop', '-1'] : [])
    .concat(['-ss', p.start.toFixed(3), '-i', p.file]);
  const introSrcCfg = (episode.visual?.intro_sources
    && typeof episode.visual.intro_sources === 'object') ? episode.visual.intro_sources : {};
  const groups = plan.mode === 'video' ? Math.max(0, Math.floor(Number(episode.visual?.body_groups ?? 0)) || 0) : 0;
  // 开场占用的素材不再进入正文，选料与预留共用同一映射。
  const introFileByRole = new Map();
  if ((clips.length || fixedIntro) && opening.active) {
    const introRoles = [['lead', opening.layout.leadS, 0], ['slogan', opening.layout.sloganS, 1], ['word', opening.layout.wordS, 2]];
    for (const [role, duration, idx] of introRoles) {
      if (duration <= 0.05) continue;
      if (fixedIntro) { introFileByRole.set(role, fixedIntro); continue; }
      const want = String(introSrcCfg[role] ?? '').trim();
      const hit = want ? clips.find((p) => path.basename(p).includes(want)) : null;
      const f = hit ?? (clips[idx % clips.length] ?? null);
      if (f) introFileByRole.set(role, f);
    }
  }
  const introUsed = new Set(introFileByRole.values());
  const bodyPool = sources.filter((f) => !introUsed.has(f));
  let bodyPlan = bodyPool;
  if (groups > 0) {
    if (bodyPool.length < groups) {
      throw new CommandError(
        `正文素材不够:开场占用 ${introUsed.size} 段后只剩 ${bodyPool.length} 段,`
        + `而 body_groups 要 ${groups} 段(每个素材只用一次的规则下无法复用)。`
        + `请往 visual/clips/ 补素材,或调小 body_groups。`);
    }
    // 轮流分配到 G 个桶,天然把余数摊开(不会出现只剩 1s 的碎段)
    const buckets = Array.from({ length: groups }, () => []);
    bodyPool.forEach((f, i) => buckets[i % groups].push(f));
    bodyPlan = buckets;
    log.info(`正文拼段: ${bodyPool.length} 段素材(开场已剔除 ${introUsed.size} 段)→ ${bodyPlan.length} 段`
      + ` [${buckets.map((b) => b.length).join('+')}]`);
  } else if (introUsed.size) {
    log.info(`正文不拼段:${bodyPool.length} 段实拍各成一段(开场已剔除 ${introUsed.size} 段:` +
      `${[...introUsed].map((f) => path.basename(f)).join('、')})`);
  }
  // 拼接前的长度校验放在 segDur 算出来之后(见下方 segFrames 处)。
  log.info(`素材模式: ${plan.mode} · 实拍 ${clips.length} 段 / 静图 ${staticSources.length} 张`);
  const seen = new Map();
  for (const file of sources) {
    const digest = hashFile(file);
    if (seen.has(digest)) throw new CommandError(`素材内容重复: ${path.basename(file)} == ${path.basename(seen.get(digest))}`);
    seen.set(digest, file);
  }

  const n = bodyPlan.length;
  if (!n) throw new CommandError('开场占用后没有正文素材，请补素材或调整开场来源');

  // 书名开窗的打底图。默认第一张;可用 `visual.intro_img` 指定文件名(子串匹配)。
  // **深色图不适合书名开窗** —— 字内画面发黑,"字内透画面"就看不见了(ep004 用「05_老人与牛」这张亮的)。
  const introSrc = (() => {
    if (fixedIntro) return fixedIntro;
    if (clips.length) return clips[0];
    const want = episode.visual?.intro_img;
    if (!want) return staticSources[0];
    const hit = staticSources.find((p) => path.basename(p).includes(String(want)));
    if (hit) return hit;
    log.warn(`visual.intro_img="${want}" 在画面素材里没匹配到,退回第一张`);
    return staticSources[0];
  })();
  // 铺垫段 + 栏目语段的底:**第一张正文图**(与旁白第一句同调)。
  // 用 intro_img 那张(往往是末段意象)会让"凌晨两点"配上一头牛 —— 画面跟旁白又不搭了。
  const openSrc = fixedIntro || (clips.length ? clips[0] : (staticSources[0] || introSrc));

  const montageAuto = String(episode.visual?.montage_s).toLowerCase() === 'auto';
  if (opening.active && layout.inkflowMode) {
    log.info(`开场 inkflow · 报名 ${layout.sloganS.toFixed(1)}s + 快闪 ${layout.flashRaw.toFixed(1)}s`
      + ` + 墨/钩子 ${(layout.flashS - layout.flashRaw).toFixed(1)}s · 落版=正文第一镜`);
  } else if (opening.active) {
    log.info(`开场 ${intro.toFixed(1)}s · 铺垫 ${layout.leadS.toFixed(1)} / 栏目语 ${layout.sloganS.toFixed(1)} / 快闪与识别 ${layout.flashS.toFixed(1)}s`);
  }
  else if (montageAuto && !layout.sloganOn) log.info('旁白没有栏目语，未启用自动开场');

  const introPicks = new Map();
  // 品牌固定开场(fixedIntro)在 static 模式下也要走 takeClip 连续取片:否则 lead/slogan
  // 各自 `-i openSrc` 都从 0 秒开,栏目语一出现就把开场实拍"倒回开头重播"(ep043 实测)。
  if ((clips.length || fixedIntro) && opening.active) {
    const plan = [
      ['lead', layout.leadS, 0],
      ['slogan', layout.sloganS, 1],
      ['word', layout.wordS, 2],
    ];
    for (const [role, dur, idx] of plan) {
      if (!(dur > 0.05)) continue;
      // 用上面预解析的同一个文件映射,保证"开场占用"与"正文剔除"永远一致
      const f = introFileByRole.get(role);
      introPicks.set(role, takeClip(f, dur, `开场${role}`));
    }
    log.info(`开场素材:`
      + [...introPicks.entries()].map(([r, p]) => `${r}=${path.basename(p.file)}@${p.start.toFixed(1)}s`).join(' · '));
  }

  // 音频才是时间基准;duration_s 只是用来算字数的**计划值**。
  if (planDuration > 0) {
    const drift = (total - planDuration) / planDuration;
    if (Math.abs(drift) > 0.08) {
      log.warn(`音频实测 ${total.toFixed(1)}s 与计划 ${planDuration}s 相差 ${(drift * 100).toFixed(1)}%`);
      log.warn('  成片按实际音频出；需要调整时复核文稿与配音节奏，预算语速本身不会改变音频。');
    }
  }

  if (staticSources.length) {
    const seconds = Math.max(0, total - montageS) / staticSources.length;
    log.info(`正文静图平均停留 ${seconds.toFixed(1)}s；按内容和实际运镜人工验收`);
  }

  // 开场快闪蒙太奇占用开头一段,正文用剩下的时间
  const bodyDur = total - intro;
  const segDur = (bodyDur + (n - 1) * xfade) / n;
  const segFrames = Math.max(2, Math.round(segDur * fps));

  const tmpDir = mkdirp(path.join(root, '.cache', 'assemble'));
  const segments = [];
  let rebuiltSegments = 0;   // 全命中时跳过缓存回写(见循环后的 put)
  // 分段输入包含开场占用位置与合成参数；每个输入版本独立缓存。
  const introPickSig = [...introPicks.values()].map((p) => `${path.basename(p.file)}@${p.start.toFixed(2)}`).join('|');
  const segKey = hashInputs('assemble-seg', [
    ...sources, String(segDur), String(fps), String(cw), String(ch), String(canvas.join('x')),
    JSON.stringify(zoom), String(intro), String(episode.visual?.grade || ''),
    // 分段版本、模式和超采样倍率都影响画面；与具体输入一并参与缓存键。
    String(episode.visual?.body_groups || 0), String(xfade), String(zss), plan.mode, introPickSig, 'v11',
  ]);
  const segManifestFile = path.join(tmpDir, 'manifest.json');
  // 输入版本各自持有分段；未完成的新版本不能覆盖已通过的旧版本。
  const segmentDir = mkdirp(path.join(tmpDir, 'segments', segKey.split(':')[1]));
  const segmentCache = new Cache(root);
  // 清理当前版本多余的分段，输入列表只包含本次计划需要的文件。
  const stale = fs.existsSync(segmentDir)
    ? fs.readdirSync(segmentDir).filter((f) => /^seg_\d+\.mp4$/.test(f)).filter((f) => {
      const idx = Number(f.match(/\d+/)[0]);
      return idx >= n;
    })
    : [];
  for (const f of stale) fs.rmSync(path.join(segmentDir, f), { force: true });
  if (stale.length) log.info(`清掉上一轮残留分段 ${stale.length} 个(${stale.join(', ')})`);
  const grade = gradeChain(episode.visual?.grade);
  // 开场调色与正文**分开**(2026-11-02 用户反馈「开场比原片暗、效果差」):
  // 正文的 film-faded-* 是给静图做「抬黑 + 压对比」的,套到已经调过色的品牌实拍上
  // 再叠 eq=brightness=-0.06 就是净压暗一档。品牌实拍开场默认保真(intro_grade: auto → none),
  // 想恢复旧观感显式写 visual.intro_grade: 'film-faded-warm'。
  const introGradeName = (() => {
    const cfg = episode.visual?.intro_grade;
    if (cfg && cfg !== 'auto') return String(cfg);
    return fixedIntro ? 'none' : (episode.visual?.grade || 'none');
  })();
  const introGrade = gradeChain(introGradeName);
  if (introGradeName !== (episode.visual?.grade || 'none')) {
    log.info(`开场调色:${introGradeName}(正文 ${episode.visual?.grade || 'none'})`);
  }
  log.info(`画布 ${canvas[0]}×${canvas[1]} · 内容 ${cw}×${ch}(${episode.visual?.content_ratio || EPISODE_DEFAULTS.visual?.content_ratio || '9:16'})· 上下黑边 ${bar}px`);
  if (layout.inkflowMode) {
    log.info(`时间轴:开场(报名+快闪 ${intro.toFixed(1)}s + 落版 ${segDur.toFixed(2)}s)`
      + ` + 正文 ${Math.max(0, n - 1)} 段 × ${segDur.toFixed(2)}s(溶解 ${xfade}s)→ 合计 ${total.toFixed(1)}s`);
  } else {
    log.info(`时间轴:开场快闪 ${intro.toFixed(1)}s + 正文 ${n} 段 × ${segDur.toFixed(2)}s(溶解 ${xfade}s)→ 合计 ${total.toFixed(1)}s`);
  }
  // 节奏自检(2026-10-16 调整为现代短视频高频剪辑节奏;对标「对标账号A」实测中位 5.0~5.7s/段)
  if (clips.length && segDur < 3.5) {
    log.warn(`正文每段只有 ${segDur.toFixed(1)}s(基线 ≥3.5s)—— 画面过碎，可能影响观看舒适度`);
  }
  if (clips.length && segDur > 12) {
    log.warn(`正文每段 ${segDur.toFixed(1)}s 偏长(素材只有 ${n} 段)—— 单段素材放太久容易显得滞重空洞，建议增加素材片段`);
  }
  // 2026-10-04 22:45 拼段长度校验:每份配额 = segDur / 该桶文件数。
  // 素材短于配额时 trim 提前结束 → concat 后段尾黑屏(ffmpeg 不报错,成片才发现)。
  // ⚠️ 判据必须看**结构**(`bodyPlan[i]` 是不是数组),不能写 `bodyPlan !== sources` ——
  //    body_groups: 0 时 bodyPlan 是新建的过滤数组,引用必不相等,会误进这个循环;
  //    而它的成员是字符串路径,`for (const f of bucket)` 会逐字符遍历 → probe('/') 炸掉(2026-10-08 ep009)。
  if (clips.length && Array.isArray(bodyPlan[0])) {
    for (const [gi, bucket] of bodyPlan.entries()) {
      const each = segDur / bucket.length;
      for (const f of bucket) {
        const d = probe(f).duration;
        if (d < each - 0.15) {
          log.warn(`正文第 ${gi + 1} 段要拼 ${bucket.length} 段素材(每份配额 ${each.toFixed(2)}s),`
            + `但「${path.basename(f)}」只有 ${d.toFixed(1)}s —— 拼起来段尾会黑屏。`
            + ` 换长素材,或把 body_groups 调大(少拼几段)。`);
        }
      }
    }
  }
  if (!segmentCache.has(segKey) && !args.flags.force && fs.existsSync(segManifestFile)) {
    log.info('源图或参数变了 → 重建分段');
  }

  for (let i = 0; i < n; i++) {
    const seg = path.join(segmentDir, `seg_${String(i).padStart(2, '0')}.mp4`);
    segments.push(seg);
    const reusable = !args.flags.force && segmentCache.hits(segKey, [seg])
      && probe(seg).duration >= segDur - 0.1;
    if (reusable) continue;
    rebuiltSegments += 1;
    const sw = Math.round(cw * 1.4 / 2) * 2;
    const sh = Math.round(ch * 1.4 / 2) * 2;
    // 上采样后的实际输入尺寸(zoompan 消抖,见 supersampled());只放大输入,输出仍是 cw×ch。
    const [swSs, shSs] = supersampled(sw, sh, zss);
    // bodyPlan[i] 可能是「文件路径数组」(body_groups 拼段)或单个路径
    const files = Array.isArray(bodyPlan[i]) ? bodyPlan[i] : [bodyPlan[i]];
    const isVideo = String(files[0] || '').toLowerCase().endsWith('.mp4');
    if (isVideo) {
      // 实拍视频:从**游标位置**往后取 segDur 秒(素材自带运动,不叠 Ken Burns 抖动),
      // 裁进内容区 + 调色。游标保证同一素材不会在正文里被从 0 秒重复读。
      // body_groups > 1 时 files 会有多段 —— 首尾相接各取等长,段内**不切**(切了又是硬切)。
      const eachQuota = files.length === 1 ? segDur : (segDur / files.length + xfade);
      const picks = files.map((f) => takeClip(f, eachQuota, `正文第 ${i + 1} 段`));
      if (files.length === 1) {
        const p = picks[0];
        ffmpeg([
          ...clipInput(p),
          '-t', String(segDur), '-r', String(fps),
          '-vf', [
            `scale=${cw}:${ch}:force_original_aspect_ratio=increase`,
            `crop=${cw}:${ch}`,
            'setsar=1',
            fpsNormalize(p.file, fps),   // 源低于成片帧率时混合补帧(见 fpsNormalize)
            ...grade,
          ].join(','),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-an', seg,
        ]);
      } else {
        // 桶内多段也要**交叉溶解**,不能 concat 硬切 ——
        // 2026-10-04 22:48 实测:桶内硬切在 21.4s / 40.8s 各留一个 diff>22 的点,用户会当成闪屏。
        // 配额要给每份多留 xfade 的量,否则总长会短 segDur。
        const inXf = xfade;
        const eachF = Math.max(2, Math.round(Number(eachQuota.toFixed(3)) * fps));
        const xfInF = Math.max(1, Math.round(inXf * fps));
        const ins = picks.flatMap((p) => clipInput(p));
        // 空调色链也是有效配置；按滤镜项拼接，避免产生连续逗号。
        const chains = picks.map((p, j) => `[${j}:v]` + [
          `scale=${cw}:${ch}:force_original_aspect_ratio=increase`,
          `crop=${cw}:${ch}`, 'setsar=1', fpsNormalize(p.file, fps), ...grade,
          `trim=start_frame=0:end_frame=${eachF}`,
        ].join(',') + `[g${j}]`);
        // 逐份 xfade。**offset 单位是秒,且第一步不能是 0** ——
        // 2026-10-04 22:54 踩过:offset=0 时 ffmpeg 只输出 12.67s(而应为 20.7s),段落凭空短一半。
        // 正确值 = 该次 xfade 在**输出时间轴**上的起点 = (已展开帧数 - 重叠帧数) / fps。
        let fc = [...chains];
        let last = '[g0]';
        let acc = 0;
        for (let j = 1; j < files.length; j++) {
          acc += eachF - xfInF;
          const out = j === files.length - 1 ? 'gs' : `bx${j}`;
          fc.push(`${last}[g${j}]xfade=transition=fade:duration=${inXf}`
            + `:offset=${(acc / fps).toFixed(4)}[${out}]`);
          last = `[${out}]`;
        }
        ffmpeg([
          ...ins, '-filter_complex', fc.join(';'), '-map', '[gs]',
          '-t', String(segDur), '-r', String(fps),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-an', seg,
        ]);
      }
      continue;
    }
    // 统一慢速推近(zoom-in),避免"拉近拉远"拉风箱眩晕感(对标账号均为平缓推近)
    const z = `'min(${zoom[0]}+${(zoom[1] - zoom[0]).toFixed(3)}*on/${segFrames},${zoom[1]})'`;
    ffmpeg([
      '-loop', '1', '-i', files[0],
      '-frames:v', String(segFrames), '-r', String(fps),
      '-vf', [
        `scale=${swSs}:${shSs}:force_original_aspect_ratio=increase`,
        `crop=${swSs}:${shSs}`,
        `zoompan=z=${z}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${cw}x${ch}:fps=${fps}`,
        'setsar=1',
        ...grade,
      ].join(','),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-an', seg,
    ]);
  }
  // 全命中时不再回写缓存:put 会把 n 个分段再全文哈希一遍(hashFile 有进程内记忆化后
  // 这已是内存价,但重跑 assemble 的"快路径"没必要为已命中的缓存多写一遍台账)。
  if (rebuiltSegments > 0 || !segmentCache.has(segKey)) {
    segmentCache.put(segKey, { segments: n }, segments);
  }
  writeArtifactRecord(segManifestFile, { key: segKey, segments: n, at: new Date().toISOString() });
  log.ok(`正文分段已就绪(${n} 段)`);

  // ---- 开场(对标同构 v2 · 2026-10-02 逐帧修正)----
  // 对标实测:0~3s 黑底钩子句 → 2.96~4.24s 书封快闪(**圆角白描边窗** + 底层同图放大模糊 +
  // 硬切 8 刀 / 0.1~0.3s 每刀)→ 5s 进正文。旧版是"代码画的金色卡 + 全屏 slideleft",太糙。
  // 素材:assets/covers/ 下的**真实书封**优先;没有才退回代码画的封面卡。
  // 时长:开场总长不额外增加 —— intro_hook_s + 快闪,全部从正文时长里扣。
  let coverSlots = [];                   // 书封切换时刻(秒),per-slot 模式下的打点
  let coverSpan = null;                  // {start, dur} —— 快闪段整体区间(continuous 模式用)
  let cardSlot = 0;                      // 本集书"停住"那一刻(快闪结束点),落地音效打这里
  let introActual = 0;
  let introSeg = null;
  if (intro > 0) {
    introSeg = path.join(tmpDir, 'intro.mp4');
    // 开场各段 zoompan 的上采样输入尺寸。
    // 实拍源**不做超采样**(2026-11-02):源本来就是 1080 宽,`cw*1.4*zss(=3)` 会把它
    // 放大到 4536×6048 再缩回 1080×1440 —— 纯插值损耗 + 多算 27MP/帧,开场肉眼可见变软。
    // 实拍有运动掩盖 zoompan 的像素台阶,1.0 倍即可;静图才需要按 zss 超采样消抖。
    const introIsVideoSrc = /\.(mp4|mov|m4v|mkv|webm)$/i.test(String(openSrc || ''));
    const [introSsW, introSsH] = introIsVideoSrc
      ? [cw, ch]
      : supersampled(Math.round(cw * 1.4), Math.round(ch * 1.4), zss);
    // 书名开窗 / 书封识别段的底是 cw×ch(不是 1.4 倍),单独算一份。
    // 实拍源同样不做 3x 超采样(同 introSs 的理由);静图才按 zss 消抖。
    const cardIsVideoSrc = /\.(mp4|mov|m4v|mkv|webm)$/i.test(String(introSrc || ''));
    const [cardSsW, cardSsH] = cardIsVideoSrc ? [cw, ch] : supersampled(cw, ch, zss);
    // 开场四段(2026-10-04 重构):铺垫 → 栏目语 → 书名开窗 → 书封快闪。
    // 时长全部取自 `layout`(旁白驱动) —— 原来 hold 的算式在 assemble/check/DELIVERY 各写一遍,
    // 改一处就不同步,现在只有一个实现(`introLayout`)。
    const leadS = layout.leadS;                  // 铺垫段:旁白先说话,画面缓慢推进,不抢话
    const hasLead = leadS > 0.2;
    const sloganS = layout.sloganS;              // 栏目语段:大字「今天分享的是」
    const hasSlogan = sloganS > 0.2 && !layout.sloganMerged;
    const wordUsed = layout.wordS;               // 书名大字开窗(要素材打底)
    const slot = layout.slot;
    const blackS = layout.black;
    const realCovers = layout.covers;
    const flashS = opening.hasFlash ? layout.flashS : 0;
    // 显式关掉快闪(intro_flash:false/intro_cover:false)时不要求书封与时长;想要快闪才拦。
    const flashWanted = parseFlashAt(episode.visual).enabled;
    if (flashWanted && flashS < 0.6) throw new CommandError(
      `开场时长 ${intro.toFixed(1)}s 不够分:铺垫 ${leadS.toFixed(1)}s + 栏目语 ${sloganS.toFixed(1)}s`
      + ` + 书名开窗 ${wordUsed.toFixed(1)}s 已占满,书封快闪只剩 ${flashS.toFixed(2)}s。\n`
      + `  把 visual.montage_s 写成 auto(按旁白自动算),或加长到 ≥${(leadS + sloganS + wordUsed + 1.2).toFixed(1)}`,
    );
    // 2026-10-04:书封只有 1 张时"快闪"退化成定格 → 开场转场整个消失(ep004 事故),
    // 且这段是 log.ok 静默兜底,不看日志根本发现不了。现在 <2 张直接拦。
    if (flashWanted && realCovers.length < 2 && !args?.flags?.['allow-fallback']) {
      const prev = nearestPrevEpisodeDir(root, path.join('assets', 'covers'));
      let hint = `需要 ≥2 张竖版书封(1 张 = 没有切换动作 = 无快闪转场)`;
      hint += prev ? `,可直接复用上一集:cp ${prev}/*.jpg assets/covers/` : '(图源豆瓣,见 references/intro-template.md)';
      throw new CommandError(
        `assets/covers/ 只有 ${realCovers.length} 张书封 —— 开场快闪转场会退化/用代码卡兜底。\n`
        + `  ${hint}\n`
        + `  只想先看时间轴:glm assemble --allow-fallback`,
      );
    }
    // drop 模式:本集书封单独落版,不能退回"快闪最后一本"(那会是别人的书)。
    if (layout.dropMode && !layout.ownCover && !args?.flags?.['allow-fallback']) {
      throw new CommandError(
        `drop 模式缺少本集书封:assets/covers/ 里要有文件名含《${episode.book?.name || '书名'}》的封面。`
        + '\n  先把本集书封放进 assets/covers/,或改回 visual.intro_style: classic。',
      );
    }
    const pieces = [];                   // [{file, dur}]

    // 1) 铺垫段 —— 用户说的"别人一开始会先**说**旁白":这一段**只有画面在缓慢推进**,
    //    不叠大字(除非显式配了 hook_text)。旁白说什么观众就听什么,画面不抢话。
    //    时长由旁白锚定 —— 栏目语句之前的所有时间都算铺垫。
    const leadPick = introPicks.get('lead');
    const sloganPick = introPicks.get('slogan');
    const shareClip = hasLead && hasSlogan && leadPick && sloganPick && leadPick.file === sloganPick.file;

    if (shareClip) {
      // 铺垫段与栏目语共用同一实拍视频(对标无缝镜头):全段合为一刀连续运镜,避免中间切断或运镜重置跳帧
      const introLeadFile = path.join(tmpDir, 'lead_slogan.mp4');
      const font = cjkFont();
      const leadTiming = readVoiceTiming(root, stem);
      // 2026-10-30 钩子前置:前置钩子不再画白字(旧范式的 hook_text 白字会烧在画面上)
      const lines = leadS > 0.05 ? [] : hookTextOf(episode, leadTiming);
      // 铺垫+栏目语共用同一段实拍:连"栏目卡停留"(cardLingerS)一起连续取片,
      // 与文案段(sloganPieceS = sloganS + cardLingerS)口径一致;否则开场比 headS 短一截。
      const combinedS = leadS + sloganS + (layout.cardLingerS || 0);
      const totalFrames = Math.max(2, Math.round(combinedS * fps));
      const vf = [
        `scale=${introSsW}:${introSsH}:force_original_aspect_ratio=increase`,
        `crop=${introSsW}:${introSsH}`,
        `zoompan=z='min(1+${(0.10 / totalFrames).toFixed(5)}*on,1.10)'`
          + `:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${cw}x${ch}:fps=${fps}`,
        ...introGrade,
      ];
      const shareClipLines = layout.inkflowMode
        ? hookTextOf(episode, layout.inkflowHookCue ? [layout.inkflowHookCue] : [], { singleLineMax: 10 })
        : lines;
      if (font && shareClipLines.length) {
        const rawSize = Math.round(cw * TITLE_STYLE.titleRatio);
        const maxLen = Math.max(...shareClipLines.map((l) => Array.from(l).length));
        const maxAllowed = Math.floor((cw * 0.82) / Math.max(1, maxLen));
        const size = Math.min(rawSize, maxAllowed);
        const lh = Math.round(size * 1.5);
        const spacing = Math.round(size * 1.088);
        const totalH = (shareClipLines.length - 1) * lh + size;
        const top = Math.round(ch * 0.42 - totalH / 2);
        const hookHold = layout.inkflowMode
          ? Math.max(0.3, (Number(layout.inkflowHookCue?.end) || 0) - (Number(layout.inkflowHookCue?.start) || 0))
          : hookHoldOf(episode, leadTiming);
        const hookFrom = 0; // 旧范式(旁白有铺垫):钩子白字从 0s 画起
        const gate = hookHold > 0.05
          ? `:enable='between(t,${hookFrom.toFixed(2)},${(hookFrom + hookHold).toFixed(2)})'` : '';
        shareClipLines.forEach((line, li) => {
          vf.push(`drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(line)}'`
            + `:fontsize=${size}:fontcolor=white@0.96:borderw=4:bordercolor=black@0.85`
            + `:x=(w-text_w)/2:y=${top + li * lh}:enable='between(t,0.15,${hookHold.toFixed(2)})'`);
        });
      }
      if (font && layout.slogan) {
        vf.push(`drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(layout.slogan)}'`
          + `:fontsize=${Math.round(cw * TITLE_STYLE.sloganRatio)}:fontcolor=white@0.98`
          + `:borderw=${TITLE_STYLE.sloganStroke}:bordercolor=black@0.85:x=(w-text_w)/2:y=${Math.round(ch * 0.34)}`
          + `:enable='between(t,${leadS.toFixed(2)},${combinedS.toFixed(2)})'`);
      }
      const account = String(episode.visual?.account || '').trim();
      if (font && account) {
        vf.push(`drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(account)}'`
          + `:fontsize=${Math.round(cw * TITLE_STYLE.authorRatio)}:fontcolor=white@0.72`
          + `:x=(w-text_w)/2:y=${Math.round(ch * 0.88)}`
          + `:enable='between(t,${leadS.toFixed(2)},${combinedS.toFixed(2)})'`);
      }
      vf.push('setsar=1', fpsNormalize(leadPick.file, fps));
      ffmpeg([
        ...clipInput({ file: leadPick.file, start: leadPick.start, wrapped: leadPick.wrapped }),
        '-frames:v', String(totalFrames), '-vf', vf.join(','),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-an', introLeadFile,
      ]);
      pieces.push({ file: introLeadFile, dur: totalFrames / fps });
      // 游标推进到本片尾:后续书名开窗(word)若复用同一素材,应从这之后继续,而不是跳回 0。
      clipCursor.set(leadPick.file, leadPick.start + totalFrames / fps);
      log.ok(`开场铺垫+栏目语 ${combinedS.toFixed(1)}s(共用素材「${path.basename(leadPick.file)}」· 连续缓推运镜无硬切)`);
    } else {
      if (hasLead) {
        const leadFile = path.join(tmpDir, 'lead.mp4');
        const font = cjkFont();
        // 白字内容/时长走**同一个口径函数**(显式配置 > 旁白推导),别再各写一份 —— 见 hookTextOf 的注释。
        const leadTiming = readVoiceTiming(root, stem);
        const lines = leadS > 0.05 ? [] : hookTextOf(episode, leadTiming);
        const leadFrames = Math.max(2, Math.round(leadS * fps));
        const vf = [
          `scale=${introSsW}:${introSsH}:force_original_aspect_ratio=increase`,
          `crop=${introSsW}:${introSsH}`,
          `zoompan=z='min(1+${(0.10 / leadFrames).toFixed(5)}*on,1.10)'`
            + `:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${cw}x${ch}:fps=${fps}`,
          ...introGrade,
        ];
        if (font && lines.length) {
          // 字号与成片顶栏书名**同源**(TITLE_STYLE.titleRatio)—— 曾在这里直接写 0.082,
          // 改媒体口径时两处会各走各的。基数不同(cw 是内容区宽),但比例只认 TITLE_STYLE。
          const rawSize = Math.round(cw * TITLE_STYLE.titleRatio);
          const maxLen = Math.max(...lines.map((l) => Array.from(l).length));
          const maxAllowed = Math.floor((cw * 0.82) / Math.max(1, maxLen));
          const size = Math.min(rawSize, maxAllowed);
          const lh = Math.round(size * 1.5);
          const spacing = Math.round(size * 1.088);
        const top = Math.round(ch * 0.42 - size / 2);
          // 钩子句**限时显示**,不撑满整段 —— 对标《一生》0~2.4s 是"钩子句 + 大字"同屏,
          // 2.4s 后就只剩画面了。我方 lead 由旁白锚定(ep005 是 5.87s),钩子字挂满 5.87s 会很呆。
          // `visual.hook_hold_s` 控制显示时长(默认 2.6s,≈对标);给 0 或负数 = 整段常显。
          const hookHold = layout.inkflowMode
          ? Math.max(0.3, (Number(layout.inkflowHookCue?.end) || 0) - (Number(layout.inkflowHookCue?.start) || 0))
          : hookHoldOf(episode, leadTiming);
          const hookFrom = 0; // 旧范式(旁白有铺垫):钩子白字从 0s 画起
          const gate = hookHold > 0.05
            ? `:enable='between(t,${hookFrom.toFixed(2)},${(hookFrom + hookHold).toFixed(2)})'` : '';
        lines.forEach((line) => {
          vf.push(`drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(line)}'`
            + `:fontsize=${size}:fontcolor=white@0.96:borderw=4:bordercolor=black@0.85`
            + `:x=(w-text_w)/2:y=${top}:enable='between(t,0.15,${hookHold.toFixed(2)})'`);
        });
        }
        // 实拍源低于成片帧率时混合补帧(24fps 素材 3:2 抽拉 = 节奏不匀,见 fpsNormalize)
        vf.push('setsar=1', fpsNormalize(leadPick?.file || (/\\.(mp4|mov|m4v|mkv|webm)$/i.test(String(openSrc||'')) ? openSrc : ''), fps));
        // 输入方式按**文件类型**判,不按素材模式判:static 模式下开场也可能是品牌视频(mp4),
        // 用 `-loop 1` 会报 "Option loop not found"。
        const openIsVideo = /\.(mp4|mov|m4v|mkv|webm)$/i.test(String(openSrc || ''));
        const leadInput = leadPick
          ? clipInput(leadPick)
          : (openIsVideo || clips.length
            ? ['-i', openSrc]
            : ['-loop', '1', '-i', openSrc]);
        ffmpeg([
          ...leadInput,
          '-frames:v', String(leadFrames), '-vf', vf.join(','),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-an', leadFile,
        ]);
        pieces.push({ file: leadFile, dur: leadFrames / fps });
        log.ok(`开场铺垫 ${leadS.toFixed(1)}s · 画面缓慢推进(旁白先说话`
          + `${lines.length ? ` ·「${lines[0]}」` : ',不叠大字'})`);
      }

      // 1b) 栏目语段 —— 对标「对标账号D」0~1s 的**栏目固定语**「今天分享的是」+ 意境画面 + 底部账号角标。
      //     这一段此前被我换成了自造的情绪钩子句,用户点出"别人的做法是先说旁白 → 今天分享的是什么"。
      //     现在回到对标形态:先报"今天分享的是什么",再进书名。
      if (hasSlogan) {
        const sloganFile = path.join(tmpDir, 'slogan.mp4');
        const font = cjkFont();
        // 2026-10-25 对齐对标账号A节奏:栏目语说完后卡片**多停 cardLingerS 秒**再切快闪 ——
        // 片段时长与 introLayout.flashAt 同口径(卡片停留到位,快闪才进),别只挪 flashAt 数字。
        const sloganPieceS = sloganS + (layout.cardLingerS || 0);
        const sFrames = Math.max(2, Math.round(sloganPieceS * fps));
        const vf = [
          `scale=${introSsW}:${introSsH}:force_original_aspect_ratio=increase`,
          `crop=${introSsW}:${introSsH}`,
          `zoompan=z='min(1.05+${(0.09 / sFrames).toFixed(5)}*on,1.14)'`
            + `:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${cw}x${ch}:fps=${fps}`,
          ...introGrade,
        ];
        if (font) {
          const sloganSize = Math.round(cw * TITLE_STYLE.sloganRatio);
          vf.push(`drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(layout.slogan)}'`
            + `:fontsize=${sloganSize}:fontcolor=white@0.98`
            + `:borderw=${TITLE_STYLE.sloganStroke}:bordercolor=black@0.85:x=(w-text_w)/2:y=${Math.round(ch * 0.34)}`);
          // 英文行(2026-10-24 对齐对标账号A:开场栏目卡为双语,ZH 大字 + EN 小字随行)。
          // drawtext 要字体**文件**路径(ASS 层才吃字体名):Times New Roman 走系统 Supplemental,
          // 找不到就跳过英文行(中文卡仍然成立),不因字体缺失拦出片。
          const enFontFile = ['/System/Library/Fonts/Supplemental/Times New Roman.ttf',
            '/System/Library/Fonts/Times New Roman.ttf', '/Library/Fonts/Times New Roman.ttf']
            .find((f) => fs.existsSync(f));
          if (enFontFile) {
            // 撇号用 U+2019 印刷体:ASCII ' 会被 escDrawtext 转成 \' 撕破滤镜引号(踩过:合成 0 帧报 -22)。
            vf.push(`drawtext=fontfile='${escDrawtext(enFontFile)}':text='${escDrawtext('Today’s share is')}'`
              + `:fontsize=${Math.round(cw * TITLE_STYLE.sloganEnRatio)}:fontcolor=white@0.85`
              + `:borderw=${Math.max(2, Math.round(TITLE_STYLE.sloganStroke * 0.6))}:bordercolor=black@0.8:x=(w-text_w)/2:y=${Math.round(ch * 0.34) + Math.round(sloganSize * 1.5)}`);
          }
        }
        const account = String(episode.visual?.account || '').trim();
        if (font && account) {
          vf.push(`drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(account)}'`
            + `:fontsize=${Math.round(cw * TITLE_STYLE.authorRatio)}:fontcolor=white@0.72`
            + `:x=(w-text_w)/2:y=${Math.round(ch * 0.88)}`);
        }
        vf.push('setsar=1', fpsNormalize(sloganPick?.file || (/\\.(mp4|mov|m4v|mkv|webm)$/i.test(String(openSrc||'')) ? openSrc : ''), fps));
        const sOpenIsVideo = /\.(mp4|mov|m4v|mkv|webm)$/i.test(String(openSrc || ''));
        const sInput = sloganPick
          ? clipInput(sloganPick)
          : (sOpenIsVideo || clips.length
            ? ['-i', openSrc]
            : ['-loop', '1', '-i', openSrc]);
        ffmpeg([
          ...sInput,
          '-frames:v', String(sFrames), '-vf', vf.join(','),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-an', sloganFile,
        ]);
        pieces.push({ file: sloganFile, dur: sFrames / fps });
        log.ok(`开场栏目语 ${sloganS.toFixed(1)}s ·「${layout.slogan}」`
          + `${account ? ` + 角标 ${account}` : '(未设 visual.account,无角标)'}`);
      }
    }

    // 2) 书名大字开窗 —— 巨大的书名(宋体),**字内透着画面且画面渐涨**。
    // 代码化做法:白字蒙版 format=gray → alphamerge 把素材填进字里 → 叠回黑底。
    if (layout.wordS === 0 && Number(episode.visual?.intro_word_s ?? 0) > 0.2) {
      log.warn(`书名开窗需要一段画面素材打底,当前无 clips / AI 意境图 → 跳过(visual.intro_word_s=${episode.visual?.intro_word_s})`);
    }
    if (wordUsed > 0.2) {
      const wordFile = path.join(tmpDir, 'word.mp4');
      const font = cjkFont();
      const name = String(episode.book.name).replace(/[《》]/g, '');
      const size = Math.round(Math.min(ch * 0.55, (cw * 0.86) / Math.max(1, name.length)));
      const wFrames = Math.max(2, Math.round(wordUsed * fps));
      const grow = (0.35 / wFrames).toFixed(5);       // 字内画面"渐涨":1.0 → 1.35(2026-10-04 从 2.2 降下来)
      const vf = [
        '[0:v]split=2[m0][b0]',
        font
          ? `[m0]drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(name)}'`
            + `:fontsize=${size}:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2,format=gray[mask]`
          : '[m0]format=gray[mask]',
        `[1:v]trim=0:${wordUsed},scale=${cardSsW}:${cardSsH}:force_original_aspect_ratio=increase,crop=${cardSsW}:${cardSsH},`
          + `setsar=1,${fpsNormalize(introSrc, fps)},`
          + `zoompan=z='min(1+${grow}*on,1.35)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`
          + `:d=1:s=${cw}x${ch}:fps=${fps},`
          // 字内画面套正文同款调色 + 再降饱和:开场是"深夜",别让素材在字里鲜艳抢戏
          + `${[...gradeChain(episode.visual?.grade), 'eq=saturation=0.62:brightness=-0.05'].join(',')}[bg]`,
        '[bg][mask]alphamerge[wd]',
        `[b0]trim=0:${wordUsed},setsar=1,${fpsNormalize(introSrc, fps)}[base]`,
        '[base][wd]overlay=0:0,setsar=1[vout]',
      ].join(';');
      // 打底素材按**文件类型**取:视频走 takeClip 游标(接着前一段继续,不跳回 0),
      // 静图才用 `-loop 1`。static 模式下 introSrc 可能是品牌视频,`-loop 1` 会报 "Option loop not found"。
      const wordIsVideo = /\.(mp4|mov|m4v|mkv|webm)$/i.test(String(introSrc || ''));
      const wordPick = wordIsVideo ? takeClip(introSrc, wordUsed, '书名开窗') : null;
      ffmpeg([
        '-f', 'lavfi', '-i', `color=c=black:s=${cw}x${ch}:r=${fps}`,
        ...(wordPick
          ? clipInput(wordPick)
          : (wordIsVideo
            ? ['-i', introSrc]
            : ['-framerate', String(fps), '-loop', '1', '-i', introSrc])),
        '-filter_complex', vf, '-map', '[vout]', '-frames:v', String(wFrames),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-an', wordFile,
      ]);
      pieces.push({ file: wordFile, dur: wFrames / fps });
      log.ok(`书名大字开窗 ${wordUsed.toFixed(1)}s ·「${name}」(宋体 · 字内透画面渐涨)`);
    }

    // 3) 书封快闪 —— 2026-10-24 深夜对齐对标账号A(0.2s 步进逐帧):书封**全屏出血**,
    //    整张封面撑满画幅居中裁边,硬切,~0.12-0.15s/刀 —— 画面之上不叠任何字。
    //    旧「居中卡片(50% 宽)+ 底层同图放大虚化」是 10-04 按「对标账号E」实测的形态,换对标后废弃;
    //    更早的「全屏铺满+末张定格」是为「对标账号D」自定的。快闪卖的是书墙密度感,认书名靠识别段。
    if (realCovers.length) {
      const k = realCovers.length;
      const xfS = layout.xf;
      // 帧预算与布局相同；黑场关闭时不创建零帧输入。
      const blkF = Math.round(blackS * fps);
      const fSlot = Math.round(slot * fps);
      const xfF = Math.round(xfS * fps);
      const fSlots = (layout.dropMode || layout.inkflowMode) && Array.isArray(layout.flashSlots) && layout.flashSlots.length
        ? layout.flashSlots.map((v) => Math.max(1, Math.round(Number(v) * fps)))
        : Array.from({ length: k }, () => fSlot);
      const inputs = [];
      const parts = [];
      for (let i = 0; i < k; i++) {
        inputs.push('-loop', '1', '-i', realCovers[i]);
        const y = coverYAvg(realCovers[i], cw, ch);
        // 目标 90：按实测 YAVG 乘增益，直接映射 Y 平面；亮封压暗、暗封提亮。
        const k = y && y > 1 ? Math.max(0.5, Math.min(1.8, 90 / y)) : 1;
        parts.push(
          `[${i}:v]scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},`
            + `setsar=1,fps=${fps},lutyuv=y='clip(val*${k.toFixed(4)},0,255)',`
            + `trim=end_frame=${fSlots[i]}[cf${i}]`,
        );
      }
      let flashOrder;
      let totalF;
      if (xfF > 0) {
        // 逐本 xfade。注意两点:
        //  1) 输出标签前必须有 ':' —— 写成 `offset=0.000xf1` 会被 ffmpeg 当成 duration 值解析而报错
        //  2) offset 单位是**秒**(duration 也是),不是帧。累加步长 = (fSlot - xfF) / fps
        let last = '[cf0]';
        let acc = fSlot - xfF;
        for (let i = 1; i < k; i++) {
          const out = i === k - 1 ? 'vflashlast' : `xfi${i}`;
          parts.push(`${last}[cf${i}]xfade=transition=fade:duration=${xfS}`
            + `:offset=${(acc / fps).toFixed(4)}[${out}]`);
          last = `[${out}]`;
          acc += fSlot - xfF;
        }
        totalF = k * fSlot - (k - 1) * xfF;
        if (blkF > 0) {
          inputs.push('-f', 'lavfi', '-i', `color=c=black:s=${cw}x${ch}:r=${fps}`);
          parts.push(`[${k}:v]trim=start_frame=0:end_frame=${blkF},setpts=PTS-STARTPTS[blk]`);
          parts.push(`[vflashlast][blk]concat=n=2:v=1:a=0[vflash]`);
          totalF += blkF;
        } else {
          parts.push('[vflashlast]null[vflash]');
        }
      } else {
        flashOrder = Array.from({ length: k }, (_, i) => `[cf${i}]`);
        if (blkF > 0) {
          inputs.push('-f', 'lavfi', '-i', `color=c=black:s=${cw}x${ch}:r=${fps}`);
          parts.push(`[${k}:v]trim=start_frame=0:end_frame=${blkF},setpts=PTS-STARTPTS[blk]`);
          flashOrder.push('[blk]');
        }
        parts.push(`${flashOrder.join('')}concat=n=${flashOrder.length}:v=1:a=0[vflash]`);
        totalF = (layout.dropMode || layout.inkflowMode) ? fSlots.reduce((a, b) => a + b, 0) + blkF : k * fSlot + blkF;
      }
      const flashFile = path.join(tmpDir, 'flash.mp4');
      ffmpeg([
        ...inputs, '-filter_complex', parts.join(';'), '-map', '[vflash]',
        '-r', String(fps), '-frames:v', String(totalF),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-an', flashFile,
      ]);
      const measuredFlash = probe(flashFile);
      if (!measuredFlash.hasVideo || Math.abs(measuredFlash.duration * fps - totalF) > 0.51) {
        throw new CommandError(`快闪实际时长不符: 预算 ${totalF} 帧，实测 ${measuredFlash.duration}s，停止合成`);
      }
      pieces.push({ file: flashFile, dur: totalF / fps });
      const flashRealS = totalF / fps;         // 实际拼出来的帧长(= 布局口径,见 introLayout.onGrid)
      // hold = 识别段时长。flashS 是布局给的"快闪+识别段"总长,减掉快闪实占就是识别段。
      // 用 flashRealS 而不是秒算值 —— 两者已由 onGrid 对齐,这里是第二道保险。
      const hold = Math.max(0.35, flashS - flashRealS);
      // 快闪段的时间区间:第一本的书封起点 → 快闪结束。连续翻页声整体铺在这一段上。
      const flashStart = opening.flashStart;
      coverSpan = { start: flashStart, dur: flashRealS };
      // 快闪末张就是本集书(assets/covers 最后一本),它的"停住"刻 = 快闪结束点。
      // 2026-10-05:识别段已改成同一张书封"停住 + 缓推",所以这一刀正好接上,音效也打这里。
      // drop 水墨雾化叠化(2026-11-03):停住刻 = 叠化完成那一刻 —— 只有一层特效,无黑场无编排。
      const landS = Math.max(0.4, Math.min(1.4, Number(episode.visual?.flash_land_s ?? 1.00)));
      cardSlot = flashStart + flashRealS + ((layout.dropMode || layout.inkflowMode) ? landS : 0);
      // 🔴 打点间隔是 `fSlot - xfF`(**交叉溶解吃掉重叠**),不是 `slot`。
      //    2026-10-05 踩:写成 `acc += slot`(0.233s),9 枪会铺到 1.87s,
      //    而快闪实占只有 1.30s —— 后 3 枪漏进识别段,且每枪都与画面切换点错位。
      //    (每本视觉上只占 `slot - xfade`:`totalF = k*fSlot - (k-1)*xfF`。)
      if (layout.dropMode || layout.inkflowMode) {
        let accF = 0;
        for (let i = 0; i < k; i++) { coverSlots.push(flashStart + accF / fps); accF += fSlots[i]; }
      } else {
        const stepS = (fSlot - xfF) / fps;
        let acc = 0;
        for (let i = 0; i < k; i++) { coverSlots.push(flashStart + acc); acc += stepS; }
      }

      // 3b) 本集书识别段 —— 2026-10-24 深夜对齐对标账号A:本集书封**全屏出血**停住(静→缓推)。
      //     节奏口径沿用 10-05 实测的「快 → 慢落差」:前 40% 完全静止,后 60% 缓推 —— 停顿是节奏不是留白,
      //     垫乐铺满。旧「居中卡片 + 虚化底」随快闪一起废弃(同属对标账号E形态)。
      //     顶部书名角标不在这里画(ASS 层统一渲染);顶栏胶囊卡由视频层 bookplateStart 淡入。
      if (hold > 0.3) {
        if (layout.inkflowMode) {
          // inkflow v3 落版（2026-11-04）：末张快闪 → 墨扫 → 正文第一镜 + 钩子字逐字透出。
          // 落版块时长 = 正文第一段 segDur；正文链从 seg_01 起（seg_00 已在这里消费）。
          const landingFile = path.join(tmpDir, 'landing.mp4');
          const landF = Math.max(2, Math.round(layout.inkflowLandS * fps));
          const textEnd = layout.inkflowLandS + layout.inkflowHookHold;
          // hook-first：墨窗透的是书名（钩子已在开头出现过）。
          const hookLines = layout.inkflowBookCue
            ? hookTextOf(episode, [layout.inkflowBookCue], { singleLineMax: 13, ignoreExplicit: true })
            : [];
          const fogFile = inkCloudFieldClip(tmpDir, { cw, ch, fps, landS: layout.inkflowLandS }, log);
          const coverFile = realCovers[k - 1];
          const seg0 = segments[0];
          const font = cjkFont();
          const textFilters = [];
          let prev = 'withink';
          if (font && hookLines.length) {
            const rawSize = Math.round(ch * (TITLE_STYLE.hookRatio ?? 0.094));
            const maxLen = Math.max(...hookLines.map((line) => Array.from(line).length));
            const maxAllowed = Math.floor((cw * 0.86) / Math.max(1, maxLen));
            const size = Math.min(rawSize, maxAllowed);
            const spacing = Math.round(size * 1.088);
            const lineGap = Math.round(size * 1.35);
            const totalH = (hookLines.length - 1) * lineGap + size;
            const top = Math.round(ch * 0.34 - totalH / 2);
            const totalChars = hookLines.reduce((n, line) => n + Array.from(line).length, 0);
            const step = Math.min(0.10, Math.max(0.04, (layout.inkflowLandS - 0.15) / Math.max(1, totalChars)));
            hookLines.forEach((line, li) => {
              const chars = Array.from(line);
              const x0 = Math.round((cw - chars.length * spacing) / 2);
              chars.forEach((ch2, ci) => {
                const t0 = 0.15 + (li * chars.length + ci) * step;
                const alpha = `if(lt(t,${t0.toFixed(2)}),0,min(1,(t-${t0.toFixed(2)})/0.12))`
                  + `*if(lt(t,${textEnd.toFixed(2)}),1,max(0,1-(t-${textEnd.toFixed(2)})/0.25))`;
                const out = `ht${li}_${ci}`;
                textFilters.push(`[${prev}]drawtext=fontfile='${escDrawtext(font)}':text='${escDrawtext(ch2)}'`
                  + `:fontsize=${size}:fontcolor=white@0.96:borderw=4:bordercolor=black@0.45`
                  + `:x=${x0 + ci * spacing}:y=${top + li * lineGap}:alpha='${alpha}'[${out}]`);
                prev = out;
              });
            });
          } else if (!font) {
            log.warn('inkflow 钩子字:未找到 CJK 字体,落版段没有钩子字(检查 cjkFont)');
          }
          const riseF = Math.max(1, Math.round(landF * 0.20));
          const holdF = Math.max(riseF + 1, Math.min(landF - 2, Math.round(landF * 0.55)));
          const clearF = Math.max(1, landF - 1 - holdF);
          const bellExpr = `255*if(lt(N,${riseF}),N/${riseF},`
            + `if(lt(N,${holdF}),1,pow(1-(N-${holdF})/${clearF},3)))`;
          const norm2 = `scale=${cw}:${ch}:force_original_aspect_ratio=increase,`
            + `crop=${cw}:${ch},fps=${fps},setsar=1`;
          // drop 墨雾模型：主题书封→正文在底下连续叠化，黑衬+墨云在上面做颜色层；
          // 墨云是“盖住/吃掉”，不是 cover/body 二选一，所以不会双曝或锯齿。
          const parts = [
            `[0:v]${norm2}[wa]`,
            `[1:v]${norm2}[wb]`,
            `[wa][wb]xfade=transition=fade:duration=${layout.inkflowLandS.toFixed(3)}:offset=0,format=gbrp[xf]`,
            `[4:v]format=rgba,colorchannelmixer=aa=0.20,`
              + `fade=t=in:st=0.05:d=${(layout.inkflowLandS * 0.20).toFixed(3)}:alpha=1,`
              + `fade=t=out:st=${(layout.inkflowLandS * 0.55).toFixed(3)}:d=${(layout.inkflowLandS * 0.45).toFixed(3)}:alpha=1[blk]`,
            `[xf][blk]overlay=format=gbrp:shortest=1[under]`,
            `[2:v]fps=${fps},format=gbrp,split=2[crgb][cl]`,
            `[crgb]eq=brightness=-0.10:contrast=1.05[crgb2]`,
            `[cl]format=gray,lut=y='min(val*0.55+40,255)',lut=y='max(val,110)',lut=y='min(val*1.05,255)'[clfloor]`,
            `[3:v]geq=lum='${bellExpr}':cb=128:cr=128,scale=${cw}:${ch}:flags=bilinear,setsar=1,format=gray[bell]`,
            `[bell][clfloor]blend=all_mode=multiply:shortest=1,format=gbrp[cm]`,
            `[under][crgb2][cm]maskedmerge,format=yuv420p[withink]`,
            ...textFilters,
            `[${prev}]format=yuv420p[vout]`,
          ];
          ffmpeg([
            '-loop', '1', '-framerate', String(fps), '-t', (landF / fps).toFixed(4), '-i', coverFile,
            '-i', seg0,
            '-i', fogFile,
            '-f', 'lavfi', '-i', `color=white:s=16x16:r=${fps}:d=${layout.inkflowLandS.toFixed(3)}`,
            '-f', 'lavfi', '-i', `color=0x303a46:s=${cw}x${ch}:r=${fps}:d=${(segFrames / fps).toFixed(4)}`,
            '-filter_complex', parts.join(';'),
            '-map', '[vout]', '-frames:v', String(segFrames), '-r', String(fps),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
            '-an', landingFile,
          ]);
          pieces.push({ file: landingFile, dur: segFrames / fps });
          log.ok(`墨落版 ${(segFrames / fps).toFixed(1)}s · 墨扫 ${layout.inkflowLandS.toFixed(2)}s`
            + ` + 钩子字 ${layout.inkflowHookHold.toFixed(1)}s · 落版=正文第一镜「${episode.book?.name || ''}」`);
        } else {
        const cardFile = path.join(tmpDir, 'bookcard.mp4');
        const bname = String(episode.book?.name || '').replace(/[《》]/g, '');
        const bauthor = String(episode.book?.author || '');
        const bFrames = Math.max(2, Math.round(hold * fps));
        // 停顿配比:前 40% 底图完全静止(z 锁 1.0),后 60% 才缓推到 1.06。
        const stillF = Math.round(bFrames * 0.4);
        const tailF = Math.max(1, bFrames - stillF);
        const norm = `scale=${cardSsW}:${cardSsH}:force_original_aspect_ratio=increase,crop=${cardSsW}:${cardSsH}`;
        const ownCover = layout.ownCover || realCovers[k - 1];  // drop: 本集书单独落版;classic: 快闪最后一本
        // 2026-10-26 用户裁决(推翻 10-24"无淡入"):报书名段对齐对标账号A"水墨浮现"——
        // 对标账号A逐帧实测(78s/62s 两条同构):黑场 ≈0.1s → 书封**从黑缓升 ~1.1s**(16→70,
        // 前慢中快后收),书名白字先亮、画面随后洇出。我们原实现 3 帧阶跃到全亮 = "啪"地弹出。
        // 顶部胶囊卡 fade 0.4s < 本淡入 → 字先亮于画面,天然同构。10-24 的"卡顿感"根因
        // 是当时**无黑场**下淡出又淡回同一张;现在黑场 0.2s 在前,慢淡入读作"揭示"不再卡顿。
        const cardFadeS = layout.dropMode ? 0 : Math.max(0, Math.min(1.5,
          Number(episode.visual?.intro_card_fade_s ?? EPISODE_DEFAULTS.visual.intro_card_fade_s)));
        // drop 模式(2026-11-03 深夜 v2,回应用户「不够同步 / 墨云太深太厚」):
        //   1) 底图仍是 A→B 连续叠化,但在它上面垫一层深墨蓝黑衬:
        //      云起时黑衬 0→0.20D 淡入,把旧封面吞掉;云落时 0.75D→D 淡出。
        //      云层半透处露出的永远是「黑水」,不再是旧封面的鬼影 —— 灰幕/厚感的主因。
        //   2) 云遮罩不再压成 0.85 的平灰:lift(黑水→80) + floor 0.59 + 1.16 增益,
        //      再把云层提亮 6%(eq brightness)保住黑水白云的纤维纹理;钟形 0.20D 涨满、
        //      0.75D 起 cubic 在 0.25D 内归零。
        //      末帧让位与停住音同拍(bookplateStart = flashEnd + land_s),不再提前半秒「慢慢透出」。
        //   3) 书名胶囊在 drop 模式的淡入缩短到 0.16s(见下方 bookplate fade),标题与落点同一拍。
        if (layout.dropMode) {
          const norm2 = `scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},fps=${fps},setsar=1`;
          const fogFile = inkFogClip(tmpDir, { cw, ch, fps, landS }, log);
          const fogF = Math.max(2, Math.round(landS * fps));
          const riseF = Math.max(1, Math.round(fogF * 0.20));
          const holdF = Math.max(riseF + 1, Math.min(fogF - 2, Math.round(fogF * 0.75)));
          const clearF = Math.max(1, fogF - 1 - holdF);
          const bellExpr = `255*if(lt(N,${riseF}),N/${riseF},`
            + `if(lt(N,${holdF}),1,pow(1-(N-${holdF})/${clearF},3)))`;
          ffmpeg([
            '-loop', '1', '-framerate', String(fps), '-t', (bFrames / fps).toFixed(4), '-i', realCovers[k - 1],
            '-loop', '1', '-framerate', String(fps), '-t', (bFrames / fps).toFixed(4), '-i', ownCover,
            '-i', fogFile,
            '-f', 'lavfi', '-i', `color=white:s=16x16:r=${fps}:d=${landS.toFixed(3)}`,
            '-f', 'lavfi', '-i', `color=c=0x303a46:s=${cw}x${ch}:r=${fps}:d=${(bFrames / fps).toFixed(4)}`,
            '-filter_complex',
            `[0:v]${norm2}[wa];[1:v]${norm2}[wb];`
              + `[wa][wb]xfade=transition=fade:duration=${landS.toFixed(3)}:offset=0,format=gbrp[xf];`
              + `[4:v]format=rgba,fade=t=in:st=0.05:d=${(landS * 0.20).toFixed(3)}:alpha=1,`
              + `fade=t=out:st=${(landS * 0.75).toFixed(3)}:d=${(landS * 0.25).toFixed(3)}:alpha=1[blk];`
              + `[xf][blk]overlay=format=gbrp:shortest=1[under];`
              + `[2:v]fps=${fps},format=gbrp,split=2[crgb][cl];`
              + `[crgb]eq=brightness=0.06:contrast=0.95[crgb2];`
              + `[cl]format=gray,lut=y='min(val*0.75+80,255)',lut=y='max(val,150)',lut=y='min(val*1.16,255)'[clfloor];`
              + `[3:v]geq=lum='${bellExpr}':cb=128:cr=128,scale=${cw}:${ch}:flags=bilinear,setsar=1,format=gray[bell];`
              + `[bell][clfloor]blend=all_mode=multiply:shortest=1,format=gbrp[cm];`
              + `[under][crgb2][cm]maskedmerge,format=yuv420p[vout]`,
            '-map', '[vout]',
            '-frames:v', String(bFrames), '-r', String(fps),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
            '-an', cardFile,
          ]);
        } else {
          const cf = [
            `[0:v]${norm},fps=${fps},`
              + `zoompan=z='min(1+0.06*max(0,on-${stillF})/${tailF},1.06)'`
              + `:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${cw}x${ch}:fps=${fps},`
              + `trim=end_frame=${bFrames},setpts=PTS-STARTPTS,`
              + (cardFadeS > 0.01 ? `fade=t=in:st=0:d=${cardFadeS.toFixed(3)},` : '')
              + `setsar=1[vout]`,
          ];
          // 顶部《书名》角标不在这里画,交给 ASS 层统一渲染。
          ffmpeg([
            '-loop', '1', '-framerate', String(fps), '-i', ownCover,
            '-filter_complex', cf.join(';'), '-map', '[vout]', '-frames:v', String(bFrames),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
            '-an', cardFile,
          ]);
        }
        pieces.push({ file: cardFile, dur: bFrames / fps });
        if (layout.dropMode) {
          log.ok(`开场书封快闪 ${(totalF / fps).toFixed(1)}s · 别人的书 ${k} 本`
            + `(全屏出血 · 每刀 ${layout.flashSlots.map((v) => v.toFixed(2)).join('/')}s · 硬切 · 无黑场)`);
          log.ok(`本集书落版 ${hold.toFixed(1)}s ·「${bname}」黑水白云 ${landS.toFixed(2)}s`
            + `(旧封面吞没 → 黑相翻涌 → 末帧让位 · 胶囊/停住音同拍 @${cardSlot.toFixed(2)}s)`);
        } else {
          log.ok(`开场书封快闪 ${(totalF / fps).toFixed(1)}s · 真实书封 ${k} 本`
            + `(全屏出血 · 每本 ${slot.toFixed(2)}s · 硬切${blackS > 0 ? ` · 黑场 ${blackS}s` : ''})`);
          log.ok(`本集书识别段 ${hold.toFixed(1)}s ·「${bname}」真书封全屏停住`
            + `(水墨淡入 ${cardFadeS.toFixed(2)}s → 静 ${(stillF / fps).toFixed(1)}s → 缓推 ${(tailF / fps).toFixed(1)}s · 顶部书名角标)`);
        }
        }
      } else {
        log.ok(`开场书封快闪 ${(totalF / fps).toFixed(1)}s · 真实书封 ${k} 本`
          + `(全屏出血 · 每本 ${slot}s · 硬切${blackS > 0 ? ` · 黑场 ${blackS}s` : ''})`);
      }
    } else {
      // 没有真实书封:退回代码画的封面卡(旧行为,slideleft 滚动)
      const introBooks = Array.isArray(episode.visual?.intro_books)
        ? episode.visual.intro_books.slice(0, 5) : [];
      const ownCard = episode.visual?.intro_cover !== false
        ? ensureCoverCard(root, tmpDir, { name: episode.book?.name, author: episode.book?.author }, cw, ch, log, episode)
        : null;
      const cards = [];
      if (ownCard && !introBooks.length) cards.push(ownCard);
      if (introBooks.length) {
        for (const b of introBooks) {
          const c = ensureCoverCard(root, tmpDir, { name: b[0] ?? b.name, author: b[1] ?? b.author }, cw, ch, log, episode);
          if (c) cards.push(c);
        }
        if (ownCard) cards.push(ownCard);
      }
      if (cards.length) {
        const xfd = 0.12;
        const hold = 1.0;
        const sum = flashS + (cards.length - 1) * xfd;
        const rollDur = cards.length > 1 ? (sum - hold) / (cards.length - 1) : sum;
        const durs = cards.map((_, i) => (i === cards.length - 1 ? hold : rollDur));
        const inputs = [];
        for (const c of cards) inputs.push('-loop', '1', '-i', c);
        const parts = [];
        for (let kk = 0; kk < cards.length; kk++) {
          parts.push(`[${kk}:v]scale=${Math.round(cw * 1.3)}:${Math.round(ch * 1.3)}:force_original_aspect_ratio=increase,`
            + `crop=${cw}:${ch},setsar=1,fps=${fps}[v${kk}]`);
        }
        let lastLabel = '[v0]';
        let acc = durs[0];
        for (let kk = 1; kk < cards.length; kk++) {
          const out = kk === cards.length - 1 ? '[vroll]' : `[vx${kk}]`;
          parts.push(`${lastLabel}[v${kk}]xfade=transition=slideleft:duration=${xfd}:offset=${acc.toFixed(3)}${out}`);
          lastLabel = out;
          acc += durs[kk] - xfd;
        }
        let t0 = 0;
        for (let kk = 0; kk < cards.length; kk++) { coverSlots.push(leadS + sloganS + wordUsed + t0 + 0.05); t0 += durs[kk] - (kk ? xfd : 0); }
        const flashFile = path.join(tmpDir, 'flash.mp4');
        ffmpeg([
          ...inputs, '-filter_complex', parts.join(';'), '-map', '[vroll]',
          '-frames:v', String(Math.round(sum * fps)),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-an', flashFile,
        ]);
        pieces.push({ file: flashFile, dur: sum });
        log.ok(`开场书封滚动 ${sum.toFixed(1)}s(代码卡兜底 —— assets/covers/ 里放真实书封可升级)`);
      } else {
        // 连封面卡都没有:节拍底图快切(老兜底)
        const slot = 0.25;
        const flashSs = supersampled(Math.round(cw * 1.3), Math.round(ch * 1.3), zss);
        const slotFrames = Math.max(2, Math.round(slot * fps));
        const slots = Math.max(4, Math.floor(flashS * fps / slotFrames));
        const inputs = [];
        for (let kk = 0; kk < slots; kk++) inputs.push('-i', staticSources[kk % staticSources.length]);
        const parts = [];
        for (let kk = 0; kk < slots; kk++) {
          const zin = kk % 2 === 0;
          const z = zin
            ? `'min(1.04+0.06*on/${slotFrames},1.10)'`
            : `'max(1.10-0.06*on/${slotFrames},1.04)'`;
          parts.push(
            `[${kk}:v]scale=${flashSs[0]}:${flashSs[1]}:force_original_aspect_ratio=increase,`
            + `crop=${flashSs[0]}:${flashSs[1]},`
            + `zoompan=z=${z}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${slotFrames}:s=${cw}x${ch}:fps=${fps},`
            + `setsar=1[v${kk}]`,
          );
        }
        parts.push(`${Array.from({ length: slots }, (_, kk) => `[v${kk}]`).join('')}concat=n=${slots}:v=1:a=0[vout]`);
        const flashFile = path.join(tmpDir, 'flash.mp4');
        ffmpeg([
          ...inputs, '-filter_complex', parts.join(';'), '-map', '[vout]',
          '-frames:v', String(slots * slotFrames),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-an', flashFile,
        ]);
        pieces.push({ file: flashFile, dur: slots * slotFrames / fps });
        log.ok(`开场底图快切 ${(slots * slotFrames / fps).toFixed(1)}s(兜底)`);
      }
    }

    // 3) 拼成一条 intro
    introActual = pieces.reduce((s, p) => s + p.dur, 0);
    if (pieces.length === 1) {
      fs.copyFileSync(pieces[0].file, introSeg);
    } else if (pieces.length > 1) {
      const ins = [];
      for (const p of pieces) ins.push('-i', p.file);
      ffmpeg([
        ...ins,
        '-filter_complex', `${pieces.map((_, i) => `[${i}:v]`).join('')}concat=n=${pieces.length}:v=1:a=0[vout]`,
        '-map', '[vout]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-an', introSeg,
      ]);
    } else {
      introSeg = null;
    }
    if (introSeg) {
      const measuredIntro = probe(introSeg).duration;
      if (Math.abs(measuredIntro - introActual) > 1 / fps + 0.005) {
        throw new CommandError(`开场实际时长不符: 布局 ${introActual.toFixed(3)}s，实测 ${measuredIntro}s，停止合成`);
      }
    }
  }

  // ---- 拼接 + 质感 + 烧录字幕 ----
  // inkflow：seg_00 已被落版块消费（开场尾块），正文链从 seg_01 起。
  const bodySegments = layout.inkflowMode ? segments.slice(1) : segments;
  const bn = bodySegments.length;
  const inputs = [];
  const segBase = introSeg ? 1 : 0;      // 有快闪时,正文分段从输入 1 开始
  if (introSeg) inputs.push('-i', introSeg);
  for (const seg of bodySegments) inputs.push('-i', seg);
  const audioIdx = segBase + bn;
  inputs.push('-i', audio);

  const filters = [];
  // 输入统一到 bt709 / tv(2026-11-02):正文分段是 JPEG 解出来的 yuvj420p(pc/bt601),
  // 品牌开场是 bt709/tv。不归一化时 xfade 只能二选一,母带还会被标成 pc/bt601,
  // 播放器按错矩阵解释 → 颜色发闷、暗部发灰。逐条输入用 auto 读实际 tag 再转 709/tv。
  const colorNorm = 'scale=in_range=auto:out_range=tv:in_color_matrix=auto:out_color_matrix=bt709,format=yuv420p';
  for (let k = 0; k < bn; k++) {
    filters.push(`[${segBase + k}:v]${colorNorm}[vseg${k}]`);
  }
  let last = '[vseg0]';
  for (let k = 1; k < bn; k++) {
    // ⚠️ offset 相对**正文链自己的起点**,不能加 intro 偏移 —— 正文链是独立的一条,
    // concat 时才接到快闪后面。加了 intro 会在链里留出 3 秒空洞,
    // ffmpeg 报 "non monotonically increasing dts",音频被截断(踩过:49.2s 的音频只剩 36.3s)
    const offset = (k * (segDur - xfade)).toFixed(3);
    const tag = `[vx${k}]`;
    filters.push(`${last}[vseg${k}]xfade=transition=fade:duration=${xfade}:offset=${offset}${tag}`);
    last = tag;
  }
  // 颗粒/暗角**只作用正文**(2026-11-02):品牌实拍开场默认保真,不叠这两层。
  // 想要开场也有质感,分集写 visual.intro_grain / visual.intro_vignette。
  const bodyTexture = [];
  // 颗粒/暗角:对标实测颗粒 ~102~114(我们旧值 alls=6 粗了 30%)、角落亮度≈中心(无重暗角)。
  // grain 接受布尔或数字(alls);vignette 接受角度串('PI/9')或 false 关掉。
  const grainCfg = episode.visual?.grain;
  const grainAlls = typeof grainCfg === 'number' ? grainCfg : grainCfg === false ? 0 : 3;
  if (grainAlls > 0) bodyTexture.push(`noise=alls=${grainAlls}:allf=t`);
  const vigCfg = episode.visual?.vignette;
  if (vigCfg !== false) bodyTexture.push(`vignette=${typeof vigCfg === 'string' ? vigCfg : EPISODE_DEFAULTS.visual.vignette}`);
  const bodyTex = bodyTexture.length ? `,${bodyTexture.join(',')}` : '';
  const introTexture = [];
  const ivCfg = episode.visual?.intro_vignette;
  if (ivCfg) introTexture.push(`vignette=${typeof ivCfg === 'string' ? ivCfg : 'PI/12'}`);
  const igCfg = episode.visual?.intro_grain;
  const introGrain = typeof igCfg === 'number' ? igCfg : igCfg === true ? 3 : 0;
  if (introGrain > 0 && igCfg !== false) introTexture.push(`noise=alls=${introGrain}:allf=t`);
  const introTex = introTexture.length ? `,${introTexture.join(',')}` : '';
  const escapedAss = ass.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
  // 结尾留白:旁白落完直接掐断显得急(踩过:ep003 只有 0.65s,对标留 ~3.2s)。
  // 尾部冻结末帧 + 垫乐淡出;占用在 51~59s 预算内,别设超过 2.5。
  // 🔴 tpad 前必须补 `fps`(2026-10-08 ep008 踩):xfade/overlay 之后帧率元数据变 unknown,
  //    tpad 静默失效 → 视频流比音频短 tailS 秒,结尾黑屏 —— 与「overlay 后必须补 fps」同类坑。
  const tailS = Math.max(0, Math.min(4, Number(episode.audio?.tail_s ?? EPISODE_DEFAULTS.audio.tail_s)));
  const tailPad = tailS > 0 ? `,fps=${fps},tpad=stop_mode=clone:stop_duration=${tailS.toFixed(3)}` : '';
  // 排版层(全片):先补黑边、最后叠字幕。质感层只走了正文(见 bodyTexture)。
  const texture = [];
  texture.push(`pad=${canvas[0]}:${canvas[1]}:0:${bar}:color=black`);
  const fontsDir = path.join(SKILL_DIR, 'assets', 'fonts');
  const escFontsDir = fontsDir.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
  texture.push(`subtitles='${escapedAss}':fontsdir='${escFontsDir}'`);
  // 底部品牌双行水印（对标「对标账号A」）已统一由 buildAss 编译进 ASS 字幕流（libass 矢量抗锯齿渲染 +
  // 精确字偶间距 \\fsp + 与正文字幕和平台安全区统一坐标系）。
  // 此处彻底废除旧版 drawtext 滤镜，消灭 bar=0 时画到画面外(y=1902)以及双重渲染的问题。
  // 结尾卡(2026-10-06):对标《一生》49.4s 起画面切搜索卡、BGM+人声整段抽掉(实测 -120dB,不是淡出)。
  // 设 audio.end_card 后:视频尾段不冻帧(tpad 跳过),直接接一张静帧卡;音频侧 BGM 截到旁白落完(见 bgmSegs)。
  const endCard = episode.audio?.end_card ? resolveSfx(root, episode.audio.end_card, log, episode) : null;
  if (endCard) {
    // 🔴 静帧默认只有 1 帧(0.03s),concat 完视频流会比音频短一截(踩过:容器 62.3s / 视频流 58.9s)。
    //    不能用 `-loop 1` 输入选项 —— inputs 按"成对"数索引,多出来的选项会把后面所有音效索引顶偏一位。
    //    改用 loop 滤镜把那 1 帧循环起来,再 trim 到尾段时长。
    inputs.push('-i', endCard);
    const cardIdx = inputs.length / 2 - 1;
    filters.push(`[${cardIdx}:v]scale=${canvas[0]}:${canvas[1]}:force_original_aspect_ratio=increase,`
      + `crop=${canvas[0]}:${canvas[1]},setsar=1,fps=${fps},`
      + `loop=loop=-1:size=1,trim=duration=${tailS.toFixed(3)},setpts=PTS-STARTPTS[cardv]`);
    log.info(`end_card:${path.basename(endCard)},尾段 ${tailS.toFixed(1)}s 用卡替代冻帧`);
  }
  const tailTexture = endCard ? texture : (tailPad ? [...texture, tailPad.slice(1)] : texture);
  const postChain = tailTexture.join(',');
  // 开场 → 正文的过渡(2026-10-09)。原来是 concat **硬切** —— 而正文段之间都是 dissolve_s 溶解,
  // 这是全片唯一一处没有过渡的接缝(用户反馈"快闪结束后,转场画面跳得太快")。
  // `intro_dissolve_s` > 0 时改成 xfade:先用 tpad 把 intro 末帧**多冻 xfIn 秒**,
  // 再由 xfade 吃掉这段重叠 → **总时长不变**(introActual + xfIn − xfIn),
  // 所以字幕/音频时间轴一个数都不用跟着改。写 0 = 显式退回硬切。
  // 🔴 缺省取 `EPISODE_DEFAULTS.visual.intro_dissolve_s`(=1.0),**不是 0** ——
  //    老写法 `?? 0` 让"没写这个键"= 硬切,新集只要漏写就退回老毛病(ep010 就是这样踩的)。
  // inkflow：introPresentation 已把 xfIn 归一为 dissolve_s（与正文段间同值），
  // 否则“落版=正文第一镜”会多算/少算一个 xfade；classic/drop 仍是 intro_dissolve_s。
  const xfIn = layout.inkflowMode
    ? Math.max(0, Math.min(1.5, Number(opening.introXfadeS ?? 0)))
    : Math.max(0, Math.min(1.5,
      Number(episode.visual?.intro_dissolve_s ?? EPISODE_DEFAULTS.visual.intro_dissolve_s)));
  if (introSeg) {
    // concat/xfade 都需要两个具名输入,所以先给正文链打个标记。
    // `settb=AVTB` 是为了和 [ivpad] 对齐时基 —— concat 不在乎,但 xfade 必须有(见下)。
    filters.push(`${last}fps=${fps},settb=AVTB${bodyTex}[vbody]`);
    if (xfIn > 0) {
      // ⚠️ 三个坑叠在这一处,缺一个都报 "Failed to configure output pad on Parsed_xfade":
      //  ① tpad 前必须补 fps(同 §尾帧冻结那条坑),否则帧率元数据 unknown;
      //  ② **两个输入必须同 time_base** —— 解码出来的是 1/15360,正文链是 1/30,
      //     不统一时 xfade 协商输出 pad 直接失败(2026-10-09 实测踩到,加 `settb=AVTB` 解决);
      //  ③ 冻帧要多留 0.5s 余量(`len(first) − offset ≥ duration`,理论值有帧取整误差)。
      //     多冻的部分被 xfade 丢掉,不进成片。
      const padS = xfIn + 0.5;
      filters.push(`[0:v]${colorNorm},fps=${fps},settb=AVTB${introTex},`
        + `tpad=stop_mode=clone:stop_duration=${padS.toFixed(3)},settb=AVTB[ivpad]`);
      filters.push(`[ivpad][vbody]xfade=transition=fade:duration=${xfIn.toFixed(3)}`
        + `:offset=${introActual.toFixed(3)},${postChain}[vpre]`);
      log.info(`开场→正文 溶解 ${xfIn.toFixed(2)}s(末帧多冻 ${padS.toFixed(2)}s 吸收重叠,总长不变)`);
    } else {
      filters.push(`[0:v]${colorNorm},fps=${fps},settb=AVTB${introTex}[iv]`);
      filters.push(`[iv][vbody]concat=n=2:v=1:a=0,${postChain}[vpre]`);
    }
  } else {
    filters.push(`${last}${bodyTex},${postChain}[vpre]`);
  }
  // 顶栏书名卡/浮尘微粒包装层与 endCard 移至音频混音完成后接入，确保 inputs 索引不被顶偏
  const targetLufs = Number(episode.audio?.target_lufs ?? EPISODE_DEFAULTS.audio.target_lufs);
  // ---- 音频混合:人声整形 + 音效 + BGM 垫底 ----
  // 人声与音效先在 48k 立体声上混合(normalize=0 保持各自设定的音量),再整体 loudnorm。
  // 对标实测:人声要"贴脸"(压缩后语音峰 ~-12 dB),语音间隙有垫乐。
  // 🔴 垫底目标(2026-10-06 二次修正,原写 -27 dB 错,首修 0.83/-19 也偏):两条独立测量取交集。
  //    ① 对标 5 条归一 -14 LUFS:句间 p20 = -19.4 / 人声 p80 = -15.0,差 4.4 dB;ep006 差 12.5 dB。
  //    ② 全片 50ms 窗 p90-p10:对标 16.0 dB,ep006 21.7 dB。
  //    ⇒ ep006 该抬的只有垫底(人声 p80 已与对标齐),volume 0.23 → 0.55(+7.6dB)。
  //    注意 loudnorm 把整体钉在 target_lufs —— 人声绝对电平跟着整体走,想再"贴脸"只能抬 target_lufs。
  const sfxCfg = episode.audio?.sfx || {};
  const segEnv = (episode.audio?.bgm?.segments || [episode.audio?.bgm])[0] || {};
  const sfxParts = [];
  const sfxLabels = [];
  const fmt = 'aformat=sample_rates=48000:channel_layouts=stereo';
  // inputs 存的是参数列表,输入文件索引严格统计 -i 的个数(避免 -stream_loop/-loop 等前置选项破坏计算)
  const inputCount = () => {
    let c = 0;
    for (let i = 0; i < inputs.length; i++) if (inputs[i] === '-i') c++;
    return c;
  };
  // 音效音量允许 **>1(增益)**:素材 RMS 参差极大(放映机 -28.4 dB、快门 -22 dB、riser 响得多),
  // 一律 clamp 到 1 会让轻素材根本听不见。上限 4.0 = +12 dB,后面还有 loudnorm 兜底,不会爆。
  const sfxVol = (v, dflt) => Math.max(0.01, Math.min(4, Number(v ?? dflt)));
  if (intro > 0) {
    requireFlashVoices(sfxCfg, log, episode);
    const vol = sfxVol(sfxCfg.volume, 0.7);
    const introSfx = resolveSfx(root, sfxCfg.intro, log, episode);
    if (introSfx) {
      sfxParts.push(`[${inputCount()}:a]${fmt},atrim=0:${introActual.toFixed(3)},`
        + `afade=t=out:st=${Math.max(0, introActual - 0.4).toFixed(3)}:d=0.4,volume=${vol}[sfxi]`);
      sfxLabels.push('[sfxi]');
      inputs.push('-i', introSfx);
    }
    // 翻页音效。2026-10-05 修掉「快闪段咔咔咔」:
    // 老写法是**逐本打点** —— 9 本 × 0.22s 间隔,可 page-turn 素材本身 0.50s,
    // 每个还没播完下一个就压上来(重叠 56%),9 次同源同相位叠加 → 连成一片"咔咔咔"。
    // 它其实不是 BGM 的锅(垫乐只按段换,不打点),是**音效打点太密**。
    // 现在默认 `continuous`:让**素材本身就是连续翻页声**的曲子整段铺满快闪,
    // 一次 atrim、一次 adelay,不存在叠加。要回老行为写 `sfx.cover_mode: per-slot`。
    const coverMode = String(sfxCfg.cover_mode || 'continuous');
    // 打点间隔从 coverSlots **实际差分**算,别引用 `slot` —— 那是拼装函数里的局部变量,
    // 在这段混音代码的作用域里拿不到(2026-10-05 踩:直接写 slot 会 "slot is not defined")。
    const gapS = coverSlots.length > 1
      ? Math.max(0.05, coverSlots[1] - coverSlots[0])
      : 0.2;
    const coverSfx = resolveSfx(root, sfxCfg.cover, log, episode);
    if (coverSfx && (coverSpan || coverSlots.length)) {
      inputs.push('-i', coverSfx);
      const base = `[${inputCount() - 1}:a]${fmt}`;
      if (coverMode === 'per-slot' && coverSlots.length) {
        if (coverSlots.length === 1) {
          sfxParts.push(`${base},adelay=${Math.round(coverSlots[0] * 1000)}:all=1,volume=${vol}[sfxd0]`);
          sfxLabels.push('[sfxd0]');
        } else {
          const outs = Array.from({ length: coverSlots.length }, (_, i) => `[sc${i}]`).join('');
          sfxParts.push(`${base},asplit=${coverSlots.length}${outs}`);
          coverSlots.forEach((t, i) => {
            sfxParts.push(`[sc${i}]adelay=${Math.round(t * 1000)}:all=1,volume=${vol}[sfxd${i}]`);
            sfxLabels.push(`[sfxd${i}]`);
          });
        }
        log.info(`翻页音效 per-slot:${coverSlots.length} 次打点(@${coverSlots[0].toFixed(2)}s 起,间隔 ${gapS.toFixed(2)}s)`
          + ' —— 素材若长于间隔会重叠成"咔咔咔",优先用 continuous');
      } else if (coverSpan) {
        const coverTailS = Math.max(0, Number(sfxCfg.cover_tail_s
          ?? EPISODE_DEFAULTS.audio.sfx.cover_tail_s ?? 0));
        const spanS = Math.max(0.3, coverSpan.dur + coverTailS);
        const cVol = sfxVol(sfxCfg.cover_volume, vol * 0.7);
        const fadeOutS = Math.max(0, Number(sfxCfg.cover_fade_out_s
          ?? EPISODE_DEFAULTS.audio.sfx.cover_fade_out_s ?? 0.25));
        const fadeOut = fadeOutS > 0
          ? `,afade=t=out:st=${Math.max(0, spanS - fadeOutS).toFixed(3)}:d=${fadeOutS.toFixed(3)}` : '';
        sfxParts.push(`${base},atrim=0:${spanS.toFixed(3)},volume=${cVol},`
          + `afade=t=in:st=0:d=0.10${fadeOut},`
          + `adelay=${Math.round(coverSpan.start * 1000)}:all=1[sfxc]`);
        sfxLabels.push('[sfxc]');
        log.info(`快闪音效 continuous:连续铺 ${spanS.toFixed(2)}s @${coverSpan.start.toFixed(2)}s`
          + `(vol ${cVol.toFixed(2)},单次不叠加${coverTailS > 0 ? `,含墨内 ${coverTailS.toFixed(2)}s` : ''})`);
      }
    }
    // 逐本咔哒(机械快门):**与画面切换同点**,给快闪一个"每刀一响"的节奏锚。
    // 和 cover 是**两层** —— cover 卖"胶卷在转"(连续底噪),tick 卖"每一刀"(离散落点)。
    // 依据:对标《一生》快闪段 1.35s 内高频瞬态 ≈9 下 ≈ 9 本每本一下,且间隔 CV 0.47(规律机械感),
    // 而正文段同样测法 CV 0.97~1.25(随机,是人声辅音)—— 快闪段确实有独立的机械声源。
    // 素材**必须短促**(衰减 <30ms)。旧的 page-turn 衰减慢且长 0.50s,按 0.22s 打 9 次会叠成一片。
    const tickSfx = resolveSfx(root, sfxCfg.tick, log, episode);
    if (tickSfx && coverSlots.length) {
      inputs.push('-i', tickSfx);
      const base = `[${inputCount() - 1}:a]${fmt}`;
      const tVol = sfxVol(sfxCfg.tick_volume, vol);
      // 裁到间隔长度:保证相邻两枪**不重叠**(素材若长于间隔会连成"咔咔咔")
      const trim = `atrim=0:${gapS.toFixed(3)}`;
      if (coverSlots.length === 1) {
        sfxParts.push(`${base},${trim},adelay=${Math.round(coverSlots[0] * 1000)}:all=1,volume=${tVol}[sfxt0]`);
        sfxLabels.push('[sfxt0]');
      } else {
        const outs = Array.from({ length: coverSlots.length }, (_, i) => `[st${i}]`).join('');
        sfxParts.push(`${base},asplit=${coverSlots.length}${outs}`);
        coverSlots.forEach((t, i) => {
          sfxParts.push(`[st${i}]${trim},adelay=${Math.round(t * 1000)}:all=1,volume=${tVol}[sfxt${i}]`);
          sfxLabels.push(`[sfxt${i}]`);
        });
      }
      log.info(`逐本咔哒 ${coverSlots.length} 枪 @${coverSlots[0].toFixed(2)}s 起 · 间隔 ${gapS.toFixed(2)}s`
        + ` · 每枪裁到 ${gapS.toFixed(2)}s(不重叠) · vol ${tVol.toFixed(2)}`);
    }
    // 书封"落地"音:识别段那张书封停住的一下 —— **单次**,给停顿一个听觉落点。
    // 和对标的节奏对齐:快闪是"刷刷刷"(连续),落地是"嗒"(单声),快慢对比才立得住。
    const cardSfx = resolveSfx(root, sfxCfg.card, log, episode);
    if (cardSfx && cardSlot > 0) {
      inputs.push('-i', cardSfx);
      const cdVol = sfxVol(sfxCfg.card_volume, vol);
      sfxParts.push(`[${inputCount() - 1}:a]${fmt},volume=${cdVol},`
        + `adelay=${Math.round(cardSlot * 1000)}:all=1,apad=whole_dur=${(total + tailS).toFixed(3)}[sfxd]`);
      sfxLabels.push('[sfxd]');
      log.info(`书封落地音 @${cardSlot.toFixed(2)}s(vol ${cdVol},单次)`);
    }
  }
  // BGM 垫底:全程铺 + 尾部淡出。**比例不写死在一处** —— 每首曲子的 volume/gain 由
  // assets/bgm/manifest.json 定标,`glm bgm use` 写进 episode.yaml(见 cli/lib/bgm.mjs)。
  // 下面两个数是 2026-10-06 的历史结论,留作「为什么不能按整体响度反推比例」的记录:
  // 🔴 2026-10-06 终值 0.55(0.23 → 0.55,+7.6dB,依据见上面混音注释的两条测量);
  //    0.83 那版只对了垫底绝对值、没顾人声-垫底差,会让对标 16dB 的差值塌到 10dB。
  //    ⚠️ 2026-10-23:该值已被「每首单独定标」取代,别再当默认值引用;
  //    只写 track 没写 volume 时的回落是 BGM_VOL_FALLBACK(0.23，老集兼容；新集总会写 volume)。
  //
  // 2026-10-05 新增 `bgm.segments`(分阶段 BGM) —— 对标《一生》在不同阶段换曲子。
  // 实现直接复用上面封面音效那套 `adelay`:每段自带 atrim(取自己那截)/volume/头尾淡入淡出,
  // 再 adelay 到自己的起点。**相邻段让时间轴重叠 0.6s 左右就是交叉溶解**,别硬切(会有咔哒)。
  // 不配 `segments` 时自动退回旧的单曲写法,老集行为完全不变。
  const bgmCfg = episode.audio?.bgm || {};
  const bgmSegs = Array.isArray(bgmCfg.segments) && bgmCfg.segments.length
    ? bgmCfg.segments
    : (bgmCfg.track ? [{ track: bgmCfg.track, volume: bgmCfg.volume, from: 0, to: null }] : []);
  if (bgmCfg.segments && !bgmSegs.length) log.warn('audio.bgm.segments 是空数组 → 本片没有垫底乐');
  // 片尾纯静音目标(2026-10-09) —— 显式声明「最后 N 秒只有画面、没有声音」。
  // 旧口径下这个时长是**推出来的**:`tail_s − (fade_dur − fade_lead)`,改其中任何一项
  // 都会悄悄挪动它(ep010 = 3.2 + 0.8 − 1.5 = 2.5s,没有任何一处写着你想要 2.5s)。
  // 声明式之后由它**反推淡出的收尾点**,值不再漂。
  // 🔴 缺省取 `EPISODE_DEFAULTS.audio.tail_silence_s`,**框架默认 = 0(不留静音窗)**。
  //    原委校正(2026-10-09):该默认曾是 2.0,来源是**把用户报的问题读成了需求**
  //    (「片尾约 2s 静止无声」是四条反馈之一,与"切太快/音效/字幕早"并列);
  //    用户当场否掉「要这个干嘛?肯定不要啊」→ 默认回到 0,BGM 淡出铺满留白。
  //    仍走 EPISODE_DEFAULTS 取缺省(不是 `?? 0`)的理由同 intro_dissolve_s:
  //    默认值必须活在框架里,不能只写某一集 yaml —— 否则改默认等于没改。
  // ⚠️ 夹紧:留白总长得容得下「纯静音 + 至少 0.3s 淡出尾巴」,否则 silenceAt 会落到
  //    旁白落完**之前**,BGM 在末句中途就收干净了(比"结尾露哼唱"更糟)。
  const tailSilRaw = Math.max(0, Math.min(4,
    Number(episode.audio?.tail_silence_s ?? EPISODE_DEFAULTS.audio.tail_silence_s)));
  const tailSilenceS = Math.min(tailSilRaw, Math.max(0, tailS - 0.3));
  if (tailSilRaw > tailSilenceS + 0.01) {
    log.warn(`audio.tail_silence_s ${tailSilRaw}s 超出留白 tail_s ${tailS}s 容得下的量 → 按 ${tailSilenceS.toFixed(1)}s 执行`
      + '(留白至少 = 纯静音 + 0.3s 淡出尾巴;要更长就把 tail_s 一起加大)');
  }
  bgmSegs.forEach((seg, i) => {
    const bgmFile = resolveBgm(root, seg.track, log, episode);
    if (!bgmFile) return;
    // end_card 口径:对标 49.4s 起声音整段抽掉 —— BGM 截到旁白落完 +0.3s,尾段全静音,不做长淡出
    const full = total + tailS;
    const start = Math.max(0, Number(seg.from ?? 0));
    const stop = seg.to == null
      ? (endCard ? total + 0.3 : full)
      : Math.min(Number(seg.to), endCard ? total + 0.3 : full);
    const dur = Math.max(0.2, stop - start);
    // 缺省比例与 bgm check 共用同一个常量 —— 两处各写一个数就会"check 说对、成片不对"
    const bgmVol = Math.max(0.01, Math.min(1, Number(seg.volume ?? bgmCfg.volume ?? BGM_VOL_FALLBACK)));
    // 素材级预增益(dB) —— 曲库里的曲子电平差最大 18dB(实测 rms120 从 -28.9 到 -10.7),
    // 而 volume 被夹在 1.0 以内,靠它补不回来:轻的曲子永远垫不住,重的一进来就压旁白。
    // 所以把「电平修正」和「比例」拆成两个旋钮:
    //   gain_db = 素材修正,把每首曲子的电平拉齐到同一基准(由 `glm bgm use` 从曲库清单带入)
    //   volume  = 创作比例,BGM 相对人声要多响(由 manifest 定标；基准曲 old-old-love 当前 0.84，1.0 只是上限)
    // gain 在 volume 之前生效,两者相乘;老集没有 gain_db,缺省 0 → 行为完全不变。
    const rawGainDb = Number(seg.gain_db ?? bgmCfg.gain_db ?? 0);
    // 值域夹紧:gain_db=999 会生成 volume=8.9e49、-100 会生成 0.0000,而 ffmpeg 两种都
    // exit 0 —— 错误静默进成片。±20dB 已是 10 倍/0.1 倍,远超素材拉齐所需(实测最大 11dB)。
    let bgmGainDb = Number.isFinite(rawGainDb) ? rawGainDb : 0;
    if (bgmGainDb !== 0 && Math.abs(bgmGainDb) > 20) {
      const clamped = Math.max(-20, Math.min(20, bgmGainDb));
      log.warn(`audio.bgm.gain_db ${bgmGainDb}dB 超出 ±20dB 合理区间 → 按 ${clamped}dB 执行`);
      bgmGainDb = clamped;
    }
    const bgmGain = bgmGainDb === 0 ? 1 : Math.pow(10, bgmGainDb / 20);
    const bgmVolChain = `${bgmGain !== 1 ? `volume=${bgmGain.toFixed(4)},` : ''}volume=${bgmVol}`;
    const fin = Math.min(0.8, dur * 0.25);
    let fout = endCard ? 0.25 : Math.min(2.5, dur * 0.35);
    // 留白段淡出提前量:默认淡出起点是「段尾 - fout」,对单曲铺满而言 = 片尾往前 2.5s,
    // 比旁白落完**晚**约 0.8s —— 那 0.8s 正是垫底乐独奏、最容易被听出问题的窗口。
    // `tail_fade_lead` 把淡出起点挪到「旁白落完 - lead」;只对覆盖到片尾的那一段生效。
    const isTailSeg = stop >= full - 0.05;
    const fadeLead = Number(seg.tail_fade_lead ?? bgmCfg.tail_fade_lead ?? 0);
    const fadeDur = Number(seg.tail_fade_dur ?? bgmCfg.tail_fade_dur ?? 0);
    if (isTailSeg && fadeDur > 0 && !endCard) {
      fout = fadeDur;
    }
    let foutSt = Math.max(0, dur - fout);
    if (isTailSeg && fadeLead > 0 && !endCard) {
      foutSt = Math.max(0, Math.min(dur - 0.05, total - fadeLead - start));
    }
    // 片尾纯静音:声明优先 —— 淡出**必须收在** silenceAt 之前,由目标值反推收尾点。
    // 段内可用时长 = silenceAt − start;淡出不能长过它,否则会拖进静音窗。
    let silenceAt = null;
    if (isTailSeg && tailSilenceS > 0 && !endCard) {
      silenceAt = total + tailS - tailSilenceS;
      const avail = Math.max(0.3, silenceAt - start);
      fout = Math.max(0.3, Math.min(fout, avail));
      foutSt = Math.max(0, avail - fout);
    }
    const srcDur = probe(bgmFile).duration || 0;
    const repeatBgm = srcDur > 0 && srcDur < dur - 0.2;
    if (repeatBgm) {
      log.info(`BGM「${path.basename(bgmFile)}」原长 ${srcDur.toFixed(1)}s，循环填满第 ${i + 1} 段 ${dur.toFixed(1)}s`);
    }
    // 「结尾去人声」2026-10-08:垫底乐如果**自带人声哼唱**,旁白一停它就独奏露出来(用户听到的
    // 结尾"呵呵")。换曲是下策 —— 用户在听的是这首曲子。正解是**只切掉人声所在频段**
    // (默认 300~3000Hz),保留低频厚度 + 高频空气:音乐还在,哼唱没了。
    // 实测(old-old-love-1038 结尾留白段):哼唱 -24.9dB → 切净,低频 -25.8dB / 高频 -36.6dB 原样,
    // 总能量只掉 3.2dB。交叉点在**旁白落完**处,末句期间一个音符都不动。
    const dvRaw = seg.devoice ?? bgmCfg.tail_devoice ?? null;
    const dvBand = Array.isArray(dvRaw) ? dvRaw : (dvRaw ? [300, 3000] : null);
    const dvXf = Math.max(0.08, Number(seg.devoice_xf ?? bgmCfg.tail_devoice_xf ?? 0.5));
    const dvAt = total - start;              // 段内相对时间:旁白落完 = 留白段起点
    const dvOn = !!dvBand && dvAt > 0.3 && dvAt < dur - 0.15;
    const dvLo = dvBand ? (Number(dvBand[0]) || 300) : 0;
    const dvHi = dvBand ? (Number(dvBand[1]) || 3000) : 0;
    // 2026-10-26 用户裁决：BGM 全程平稳，默认不再抬快闪/书名段（0/0）。
    // 旧集若显式保留非零值，仍按旧配置生成包络（兼容）；新集默认无包络。
    const FA = Number(opening.flashStart) || 0;
    const FE = Number(opening.flashEnd) || (FA + (opening.layout.flashRaw || 0));
    const flashBoostDb = Number(seg.ritual_flash_boost_db ?? bgmCfg.ritual_flash_boost_db ?? 0);
    const swellDb = Number(seg.ritual_swell_db ?? bgmCfg.ritual_swell_db ?? 0);
    const B1 = Math.pow(10, Math.min(12, flashBoostDb) / 20);
    const B2 = Math.pow(10, Math.min(8, swellDb) / 20);
    const hasRitualEnv = Math.abs(B1 - 1) > 1e-6 || Math.abs(B2 - 1) > 1e-6;
    const bgmEnv = (hasRitualEnv && FE > FA + 0.3 && bgmSwellEnd > FE + 0.2)
      ? `,volume='if(lt(t,${FA.toFixed(3)}),1, if(lt(t,${FE.toFixed(3)}), ${B1.toFixed(3)}, if(lt(t,${bgmSwellEnd.toFixed(3)}), ${B2.toFixed(3)}, 1)))':eval=frame`
      : '';

    if (dvOn) {
      const T = dvAt.toFixed(3); const X = dvXf.toFixed(3);
      sfxParts.push(
        // 头部静音切除(2026-10-24 对齐对标账号A):曲库轨可能自带 2~3s 静音头(07-qifengle 实测 2.84s),
        // 仪式段会整段数字零 → 「静音推进」。silenceremove 先切轨内头静音再 atrim,"from 0" 才等于音乐从 0s 起。
        `[${inputCount()}:a]${fmt},silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05,`
        + `atrim=0:${dur.toFixed(3)},${bgmVolChain}${bgmEnv},`
        + `afade=t=in:st=0:d=${fin.toFixed(3)},asplit=2[dvflat${i}][dvsrc${i}];`
        + `[dvsrc${i}]asplit=2[dvhIn${i}][dvlIn${i}];`
        + `[dvhIn${i}]highpass=f=${dvHi}[dvhi${i}];`
        + `[dvlIn${i}]lowpass=f=${dvLo}[dvlo${i}];`
        + `[dvhi${i}][dvlo${i}]amix=inputs=2:normalize=0[dvnotch${i}];`
        + `[dvflat${i}]volume='if(lt(t,${T}),1,max(0,1-(t-${T})/${X}))':eval=frame[dva${i}];`
        + `[dvnotch${i}]volume='if(lt(t,${T}),0,min(1,(t-${T})/${X}))':eval=frame[dvb${i}];`
        + `[dva${i}][dvb${i}]amix=inputs=2:normalize=0[dvpre${i}];`
        + `[dvpre${i}]afade=t=out:st=${foutSt.toFixed(3)}:d=${fout.toFixed(3)},`
        + `adelay=${Math.round(start * 1000)}:all=1[bgm${i}]`);
    } else {
      sfxParts.push(`[${inputCount()}:a]${fmt},silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05,`
        + `atrim=0:${dur.toFixed(3)},${bgmVolChain}${bgmEnv},`
        + `afade=t=in:st=0:d=${fin.toFixed(3)},`
        + `afade=t=out:st=${foutSt.toFixed(3)}:d=${fout.toFixed(3)},`
        + `adelay=${Math.round(start * 1000)}:all=1[bgm${i}]`);
    }
    sfxLabels.push(`[bgm${i}]`);
    // 输入重复只补足曲目长度，段内裁剪与片尾去人声、淡出仍使用完整成片时间轴。
    inputs.push(...(repeatBgm ? ['-stream_loop', '-1'] : []), '-i', bgmFile);
    log.info(`BGM 第 ${i + 1} 段:${path.basename(bgmFile)} @${start.toFixed(1)}s→${stop.toFixed(1)}s`
      + ` (${dur.toFixed(1)}s,vol ${bgmVol}`
      + (bgmGain !== 1 ? ` · 素材增益 ${bgmGainDb > 0 ? '+' : ''}${bgmGainDb}dB` : '') + ')'
      + (dvOn ? ` · 留白段去人声 ${dvLo}~${dvHi}Hz(交叉 ${dvXf}s @${total.toFixed(1)}s)` : '')
      + (silenceAt !== null
        ? ` · 末段纯静音 ${tailSilenceS.toFixed(1)}s(@${silenceAt.toFixed(1)}s 起,BGM 收于 ${(start + foutSt + fout).toFixed(1)}s)`
        : ''));
  });
  // 音色整形(voice.tone,默认 film):对标是低沉厚男声 —— 压缩贴脸 + 压高频。
  // 实测:YunjianNeural 原始谱心 1392 Hz,对标 931~1002;-5dB@2.5k 把亮度压向对标区。
  // radio(电台播音感,2026-10-01):锚点 =「对标账号E」书评实测(语音峰 -6.6dB 贴脸、谱心 1239、
  // 低频胸腔感)。比 film 压得更狠、更暗、更低频加厚;不加混响 —— 贴脸的"近"就是电台感。
  // 注意:这条链自带 ~+8dB 增益,衡量人声电平必须看链后,别拿原始 TTS 文件比 —— 踩过(误判"轻7dB")。
  const toneChain = toneChainOf(episode.voice);
  let audioHead = `[${audioIdx}:a]`;
  // 2026-10-25 两遍式响度(单遍 loudnorm 动态模式实测失控:目标 −15 实测 −9.4,仪式包络被动态增益吃掉):
  // 第一遍先把「人声+音效+BGM」混音渲染成 wav 并测响度,第二遍在最终命令里用 measured_*+linear=true
  // 静态增益 —— 确定性,仪式包络不再被吃。narrChain/amixLine 两条文本在这里成型,混音趟与最终趟共用。
  const narrChain = `[${audioIdx}:a]${fmt},${toneChain}anull${voiceShift > 0
    ? `,adelay=${Math.round(voiceShift * 1000)}:all=1` : ''}[narr]`;
  const amixLine = sfxLabels.length
    ? `[narr]${sfxLabels.join('')}amix=inputs=${1 + sfxLabels.length}:normalize=0:duration=longest[narrmix]`
    : '';
  if (sfxLabels.length || toneChain) {
    filters.push(narrChain);
    filters.push(...sfxParts);
    if (sfxLabels.length) {
      filters.push(amixLine);
      audioHead = '[narrmix]';
    } else {
      audioHead = '[narr]';
    }
  }
  // loudnorm 单遍的 TP 目标会实际过冲 ~0.5dB(踩过:-0.36dBTP;alimiter 在 192k 流上不可靠),
  // 把 TP 目标压到 -2,给真峰值留余量
  // 仪式包络抬升后真峰值会过冲(踩过:+1.62dBTP) —— 包络后挂 192k 域限幅器钉回安全值。
  // loudnorm 本体在下方「两遍式」段落里推入(linear=true,静态增益)。

  // ---- 对标级顶栏包装与微动效层(3D微缩实体书封胶囊卡 + 氛围浮尘微粒) ----
  // 微粒与书名卡输入都无限循环；blend/overlay 必须 shortest=1 跟随正片结束，否则片尾卡永远接不上。
  let videoHead = '[vpre]';
  const particlesOn = episode.visual?.particles !== false;
  const particleFile = path.join(SKILL_DIR, 'assets', 'particles', 'dust_particles.mp4');
  if (particlesOn && fs.existsSync(particleFile)) {
    inputs.push('-stream_loop', '-1', '-i', particleFile);
    const pIdx = inputCount() - 1;
    const pOpacity = Number(episode.visual?.particles_opacity ?? EPISODE_DEFAULTS.visual.particles_opacity ?? 0.38);
    filters.push(`[${pIdx}:v]scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},`
      + `pad=${canvas[0]}:${canvas[1]}:0:${bar}:color=black,fps=${fps},settb=AVTB,format=gbrp[part_padded]`);
    filters.push(`${videoHead}format=gbrp[v_base_rgb]`);
    filters.push(`[v_base_rgb][part_padded]blend=all_mode='screen':all_opacity=${pOpacity.toFixed(2)}:shortest=1,format=yuv420p[v_with_part]`);
    videoHead = '[v_with_part]';
    log.ok(`氛围浮尘微粒已加载 (screen blend · 不透明度 ${pOpacity})`);
  }

  const bookplateOn = episode.visual?.bookplate !== false;
  if (bookplateOn) {
    const bpFile = ensureBookplate(root, tmpDir, episode, canvas[0], canvas[1], log);
    if (bpFile && fs.existsSync(bpFile)) {
      const isVideo = bpFile.endsWith('.mov') || bpFile.endsWith('.mp4');
      if (isVideo) {
        inputs.push('-stream_loop', '-1', '-i', bpFile);
      } else {
        inputs.push('-loop', '1', '-i', bpFile);
      }
      const bpIdx = inputCount() - 1;
      const plateStart = opening.bookplateStart;
      // drop 落版:标题卡与落点(停住音)同一拍 —— 0.4s 慢淡入会让"听到落点"时标题还没亮,
      // 2026-11-03 用户反馈"不够同步";drop 缩到 0.16s(30fps 约 5 帧),仍在落点起淡入但一瞬到位。
      const fadeDur = layout.dropMode ? 0.16 : BOOKPLATE_FADE_S;
      // 2026-10-24 对标复测:对标账号A胶囊是「深色 ~33% 透底玻璃」,背景轮廓清晰可辨、无毛玻璃模糊;
      // 旧的 gblur 毛玻璃层是抖音「示例账号」的浅磨砂口径,已移除 —— 胶囊 PNG/MOV 自带 alpha 圆角,直接叠。
      filters.push(`[${bpIdx}:v]fps=${fps},settb=AVTB,fade=t=in:st=${plateStart.toFixed(3)}:d=${fadeDur}:alpha=1[bp_fade]`);
      filters.push(`${videoHead}[bp_fade]overlay=0:0:enable='gte(t,${plateStart.toFixed(3)})':shortest=1[v_with_bp]`);
      videoHead = '[v_with_bp]';
      log.ok(`顶栏胶囊书名卡已加载 (${isVideo ? '黑胶唱机自转动效' : '3D立体微缩书封'} · 深色透底玻璃 · 淡入 @${plateStart.toFixed(2)}s)`);
    }
  }

  // 母带统一落到 bt709 / tv(2026-11-02):上面各输入已归一,这里再兜一次。
  // 之前 output 是 yuvj420p / pc / bt470bg —— 1080p 标 BT.601 + 全范围,
  // 播放器和平台二次转码按错矩阵解释,是「发闷、发灰、偏暗」的第二来源。
  // 同日用户拍板:归一之后再统一提亮一档(口径与理由见 media.mjs::MASTER_LIFT)。
  if (endCard) {
    filters.push(`${videoHead}[cardv]concat=n=2:v=1:a=0,${colorNorm},${MASTER_LIFT}[vout]`);
  } else {
    filters.push(`${videoHead}${colorNorm},${MASTER_LIFT}[vout]`);
  }

  const preview = ensure(path.join(root, 'renders', 'preview.mp4'));
  // 清理工具可能把预览链接到母片；先解除链接，避免重合成覆盖已交付版本。
  // 2026-10-26：硬链接同样必须解除 —— lstatSync().isSymbolicLink() 对硬链接返回 false，
  // 而 ffmpeg 写 preview.mp4 与母带走的是同一 inode，会把已交付母带就地改掉（已实测复现）。
  if (fs.existsSync(preview) && isLinkedFile(preview)) fs.unlinkSync(preview);
  const pendingPreview = path.join(root, 'renders', 'preview.pending.mp4');
  // 调试口:滤镜图落盘,排查尾段/黑屏类问题直接看这里(正常跑也无害)
  fs.writeFileSync(path.join(root, 'renders', 'filtergraph.txt'),
    inputs.join(' ') + '\n----\n' + filters.join(';\n'));
  // 2026-10-24 medium→veryfast:预览是迭代产物,medium 一遍把全部核心打满 ~81s(ep033 实测),
  // veryfast 同 crf 画质目标不变、编码时间约减半、码率更高(预览文件变大,可接受)。
  // ⚠️ 母片 = 预览字节(cmdRender 只复制不重编),交付档位随此变更;
  //    要压交付体积时手工 `ffmpeg -i preview -c:v libx264 -preset medium -crf 19` 重编一遍。
  // 2026-10-25 两遍式响度·第 1 遍:混音(人声+音效+BGM,不含 loudnorm)先落成 wav 并测响度;
  // 第 2 遍(下方最终命令)用 measured_* + linear=true 静态增益 —— 单遍动态模式实测失控
  // (目标 −15 实测 −9.4,仪式包络被动态增益吃掉 +4.5dB)。
  const mixRaw = path.join(tmpDir, 'mix-raw.wav');
  const mixLabel = sfxLabels.length ? '[narrmix]' : '[narr]';
  const mixChainText = sfxLabels.length
    ? [narrChain, ...sfxParts, amixLine].join(';')
    : narrChain;
  ffmpeg([
    ...inputs,
    '-filter_complex', mixChainText,
    '-map', mixLabel, '-vn',
    mixRaw,
  ]);
  const mixLoud = measureLoudness(mixRaw);
  const measuredPart = (mixLoud && mixLoud.input_i != null && String(mixLoud.input_i) !== '-inf')
    ? `:measured_I=${mixLoud.input_i}:measured_TP=${mixLoud.input_tp}:measured_LRA=${mixLoud.input_lra}:measured_thresh=${mixLoud.input_thresh}:linear=true`
    : '';
  log.info(`BGM 两遍式:混音实测 ${mixLoud?.input_i ?? '?'} LUFS → 线性增益到 ${targetLufs}`);
  // 末级确定性峰值压限:阈值 −2.5dB、20:1、无 makeup —— 一切瞬态钉在 ≈−2.4,TP 恒过闸。
  // 峰值压限阈值可配(audio.peak_tamer_threshold_db,默认 −4):BGM 增益大的集(如 ep034 +11dB)收到 −5.5。
  const peakCeil = Math.max(-8, Math.min(-2, Number(episode.audio?.peak_tamer_threshold_db
    ?? EPISODE_DEFAULTS.audio.peak_tamer_threshold_db ?? -4)));
  filters.push(`${audioHead}loudnorm=I=${targetLufs}:TP=-2.5:LRA=11${measuredPart}`
    + `,acompressor=threshold=${peakCeil}dB:ratio=20:attack=0.3:release=40`
    + (endCard ? `,apad=whole_dur=${(total + tailS).toFixed(3)}` : '') + '[aout]');
  ffmpeg([
    ...inputs,
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p',
    '-color_range', 'tv', '-colorspace', 'bt709',
    // primaries/transfer 必须走 x264 VUI:这台 ffmpeg 的 -color_primaries/-color_trc
    // 不会落进 SPS(实测 ffprobe 仍是 unknown),只有 x264-params 能写实。
    '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv',
    '-c:a', 'aac', '-b:a', '192k',
    '-t', String(total + tailS + 0.5),
    pendingPreview,
  ]);
  fs.renameSync(pendingPreview, preview);
  const info = probe(preview);
  recordPreviewBuild(root, buildInputs);
  // 2026-10-26：重合成必然把「预览 = 母片软链」的形态改回实体副本（上面必须先解除链接才写），
  // 于是每重出一次片就白占一个完整视频（ep033/034/035 已回退累积 117.7M）。
  // 在这里补回链接态：只在已有母片与预览逐字节相同时换，避免误伤刚改过的版本。
  relinkPreviewIfDuplicated(root, stem, preview);
  log.ok(`预览已生成:${path.relative(root, preview)}(${info.duration.toFixed(1)}s · ${info.width}×${info.height})`);
  // 交付审核页(2026-10-24):预览出来即审核时点,每版预览都带一份;render 后会再生成一次并补实测。
  const deliveryPage = writeDeliveryPage(root, { duration: info.duration });
  log.ok(`交付审核页:${path.relative(root, deliveryPage)}`);
  log.info('下一步:`glm check` 机检,通过后请人完整看一遍再 `glm render`。');
  return 0;
}


// ================================================================ check

/**
 * 字幕同步判据(2026-10-12 ep020 立)——重跑 `glm voice` 之后**必须**重跑 `glm subtitle`。
 *
 * 实案:把书目留白 `[+2.0]` 改成 `[+1.7]`,人声整体提前 0.353s;而 `glm assemble` **不校验这层依赖**,
 * 直接复用旧的 `subtitles/<stem>.ass` ⇒ 成片字幕比人声晚 1.19s(旧产物的偏移),用户看片当场听出来。
 * 后续更早那版还差到 +1.19s —— 同一个坑连踩两次才补上判据。
 *
 * 两级判据:
 *   ① **mtime** —— 字幕时间轴必须新于配音时间轴(零假阳,直接命中"重配音忘重建字幕");
 *   ② **内容** —— `audio/timing.json` 每句起声都要能在字幕里找到同刻起步的 cue(防 `touch` 绕过)。
 *
 * 🔴 内容判据留 >3 句容差:钩子白字/栏目语大字/书名开窗三处的底边字幕是**故意让位**的
 *    (见 `subtitleSuppressWindows`),那些句子本来就没有底部 cue(ep020 实测命中 3 句),
 *    按 0 判必然误报。
 *
 * 抽成纯函数是为了 `tests/` 能直接喂数据(见 tests/test_subtitle_sync.mjs)。
 */
/**
 * 人声起声对齐判据(2026-10-12 ep020 立)—— 字幕错位的**两条独立路径**,过去都只有文档、没有判据。
 * 抽成纯函数:`lateOf` 由调用方给(check 里用 `scanSilences` 造),tests/ 能直接喂数据。
 *
 * A. **字幕早到人声**:cue 边界坐在句间静音的**中点**(见 media.mjs::scanSilences 注释),
 *    所以「句首静音段全长」恒等于句间停顿长度,**不能拿来判**(那样每句都会被误报 ——
 *    实测 ep020 会有 16 句"命中");要取的是「start → 该静音段结束」= 人声比字幕晚到几秒。
 *    实测:ep011~ep020 这个量 ≤0.30s(听不出);ep007/008/009 是 0.60~1.21s ——
 *    runbook §5 记的 ep010「字幕比人声早 0.814s」就是这一族,老 bug 在 ep011 修掉了,判据防它复发。
 *
 * B. **幻觉音节**(铁律 13f):引擎在孤立成组的短书名里**自补语气音节** ⇒ 句时长虚高。
 *    判据 = 扣掉 A 的晚到量后,每字时长 > 全片中位 ×1.45 且 > 0.26s/字。
 *    🔴 **只有含《》的书名句判 error**(证据充分:ep020 同名 A/B 实测 —— 单独成组 0.301/字 vs
 *    并组 0.176/字);其余句子只 warning —— 引号收尾句(ep011/016 实测 0.31~0.36s/字)
 *    可能是收尾拖长,归人耳,不能一棍子打死。
 */
export function voiceOnsetErrors({ timing, lateOf, silences }) {
  const errors = [];
  const warnings = [];
  const spans = Array.isArray(silences) ? [...silences] : [];
  const voiceStart = spans[0]?.[0] <= 0.03 ? spans.shift()[1] : 0;
  const [gapStart, gapEnd] = spans[0] || [];
  const followingEnd = spans[1]?.[0] ?? Number(timing?.[0]?.end);
  // 成品缓存也要检查孤立短声，防止起声已包含异常时误判为对齐正常。
  if (gapStart - voiceStart >= 0.02 && gapStart - voiceStart <= 0.15
      && gapEnd - gapStart >= 0.20 && gapEnd <= 1.5 && followingEnd - gapEnd >= 0.20) {
    errors.push(`配音开头存在疑似前导短声(${voiceStart.toFixed(3)}~${gapStart.toFixed(3)}s，`
      + `随后静音 ${(gapEnd - gapStart).toFixed(3)}s)；听审原始组配音并换 seed 重配，`
      + '再重建配音时间轴、字幕和预览');
  }
  if (!Array.isArray(timing) || timing.length <= 3 || typeof lateOf !== 'function') {
    return { errors, warnings };
  }
  const lateHits = timing
    .map((s) => ({ t: Number(s.start) || 0, text: String(s.text ?? '') }))
    .map((x) => ({ ...x, late: lateOf(x.t) }))
    .filter((x) => x.late > 0.45);
  const worst = lateHits.reduce((m, x) => Math.max(m, x.late), 0);
  const severe = lateHits.filter((x) => x.late > 0.9);
  if (severe.length) {
    errors.push(`${severe.length} 句人声比字幕晚到 >0.9s(最晚 ${worst.toFixed(2)}s@${severe[0].t.toFixed(2)}s`
      + `「${severe[0].text.slice(0, 12)}」) —— cue 边界吸到了句间静音的中点,字幕先亮、人声后到。`
      + '查 `voicestudio_tts` 的边界吸附与 trim_tail(runbook §5「人声对齐」)');
  } else if (lateHits.length) {
    warnings.push(`${lateHits.length} 句人声比字幕晚到 0.45~0.9s(最长 ${worst.toFixed(2)}s)`
      + ' —— 听感"字幕先出来",确认是否可接受');
  }
  const perChar = timing
    .map((s) => {
      const text = String(s.text ?? '');
      // 〇（U+3007）不在统一汉字区，但合成时按「零」读。不计入会把年份句误报成拖长。
      const n = (text.match(/[\u4e00-\u9fff\u3007]/g) || []).length;
      const dur = (Number(s.end) || 0) - (Number(s.start) || 0) - lateOf(Number(s.start) || 0);
      return { v: n >= 2 ? dur / n : 0, n, text };
    })
    .filter((x) => x.n >= 2);
  if (perChar.length > 3) {
    const sorted = perChar.map((x) => x.v).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const odd = perChar.filter((x) => x.v > med * 1.45 && x.v > 0.26);
    const bookOdd = odd.filter((x) => x.text.includes('《'));
    if (bookOdd.length) {
      errors.push(`书名句「${bookOdd[0].text.slice(0, 14)}」每字 ${bookOdd[0].v.toFixed(3)}s(全片中位 ${med.toFixed(3)})`
        + ' —— 引擎在书名里**自补了语气音节**(铁律 13f)。修法 = 让它跟下一句并组'
        + '(删掉书名句后的 `[+X]`);**不许在书名前面加字**(会把报书名的时刻推后)');
    } else if (odd.length) {
      warnings.push(`${odd.length} 句每字时长偏长(如「${odd[0].text.slice(0, 12)}」${odd[0].v.toFixed(3)}s/字,`
        + `中位 ${med.toFixed(3)}) —— 收尾拖长或幻觉音节,人耳确认`);
    }
  }
  return { errors, warnings };
}

/**
 * 「声明了双语，成片却是纯中文」—— 双语字幕的落地判据(2026-10-12 立)。
 *
 * 实案:ep017 / ep019 的 `en.json` 各 48 / 49 条躺着，ASS 里 EN 轨却是 **0 行**，
 * 母片照出、照发。根因是 `glm subtitle` 在句数不等时静默退回纯中文(见 alignEnglishByZh)，
 * 而 `glm check` 当时**只有一条"英文没翻译就提醒"**，看不见"翻译存在却没并进成片"。
 * 6 集里 3 集中招(ep016/018 双语、ep017/019/020 只中文)，且不是"忘了做"，是做了没落地。
 *
 * 🔴 **ASS 优先于 timing.json**：`subtitles/<stem>.timing.json` 是中间产物，
 *   会被一次失败的 `glm subtitle` 写脏（实测：报 error 之前它已经落盘带英文的版本，
 *   而 ASS 还是纯中文）。判"成片里到底有什么"只能看真正烧进画面的 ASS。
 *
 * @param {{bilingual:boolean, assText?:string, subTiming?:Array}} o 字幕 ASS 正文，退化用 timing.json
 * @returns {string[]} errors
 */
export function bilingualSubtitleErrors({ bilingual, assText, subTiming }) {
  if (bilingual === false) return [];
  let zh = 0;
  let en = 0;
  if (typeof assText === 'string' && assText.trim()) {
    const row = (style) => (assText.match(new RegExp(`^Dialogue: [0-9]*,[^,]*,[^,]*,${style},`, 'gm')) || []).length;
    zh = row('ZH');
    en = row('EN');
  } else if (Array.isArray(subTiming) && subTiming.length) {
    zh = subTiming.filter((c) => String(c?.zh ?? '').trim()).length;
    en = subTiming.filter((c) => String(c?.en ?? '').trim()).length;
  } else {
    return [];   // 两个来源都没有 = 字幕还没生成，交给「字幕是否存在」那条判据报
  }
  if (!zh) return [];
  if (!en) {
    return [`subtitle.bilingual 是 true，但成片字幕 ${zh} 句**一句英文都没有**`
      + ' —— 双语在这集等于没生效。重跑 `glm subtitle`(它会按 at/zh 锚配英文，配不上直接报错)，'
      + '或明确关掉 subtitle.bilingual'];
  }
  if (en !== zh) {
    return [`双语只并进去 ${en}/${zh} 句 —— 有 ${zh - en} 句字幕是单语的，画面会一集里两种排版`];
  }
  return [];
}

export function subtitleSyncErrors({ voiceTimingFile, subTimingFile, voiceTiming, subTiming }) {
  const out = [];
  if (!Array.isArray(voiceTiming) || !voiceTiming.length) return out;
  const semantic = voiceTiming.some((cue) => cue.timing_source === 'samples');
  if (!Array.isArray(subTiming) || !subTiming.length) {
    return semantic ? ['语义配音缺少对应字幕时间轴，请重跑 glm subtitle'] : out;
  }
  try {
    if (fs.statSync(subTimingFile).mtimeMs < fs.statSync(voiceTimingFile).mtimeMs - 1000) {
      out.push('字幕比配音旧(subtitles/timing.json 早于 audio/timing.json)'
        + ' —— 重跑 `glm voice` 后必须重跑 `glm subtitle`,否则全片字幕与人声错位'
        + '(改 `[+X]` 留白后最容易踩:人声整体平移,字幕不跟)');
    }
  } catch {
    // 文件缺失交给别的判据报,这里不重复
  }
  if (semantic) {
    // 一个语义单元可以拆成多条 cue(长句拆行);按 unit_id 分组校验:
    // 拼接文本必须等于原文,首条 start 与末条 end 必须等于单元时间窗。
    const groups = new Map();
    for (const sub of subTiming) {
      if (!groups.has(sub.unit_id)) groups.set(sub.unit_id, []);
      groups.get(sub.unit_id).push(sub);
    }
    let mismatch = groups.size !== voiceTiming.length;
    for (const voice of voiceTiming) {
      const parts = (groups.get(voice.unit_id) || []).slice().sort((a, b) => (Number(a.part) || 0) - (Number(b.part) || 0) || Number(a.start) - Number(b.start));
      if (!parts.length) { mismatch = true; break; }
      const joined = parts.map((p) => String(p.text ?? '')).join('');
      const last = parts[parts.length - 1];
      if (joined !== voice.text
        || parts.some((p) => p.speech_plan_hash !== voice.speech_plan_hash || !Number.isFinite(Number(p.start)) || !Number.isFinite(Number(p.end)))
        || Math.abs(Number(parts[0].start) - Number(voice.start)) > 0.01
        || Math.abs(Number(last.end) - Number(voice.end)) > 0.01) { mismatch = true; break; }
    }
    if (mismatch) out.push('字幕与语义配音的单元或时间窗不一致，请重跑 glm subtitle');
    return out;
  }
  const subStarts = subTiming.map((c) => Number(c.start) || 0);
  const orphans = voiceTiming.filter((s) => {
    const t = Number(s.start) || 0;
    return !subStarts.some((x) => Math.abs(x - t) < 0.05);
  });
  if (orphans.length > 3) {
    out.push(`${orphans.length}/${voiceTiming.length} 句配音起声在字幕里找不到同刻 cue(如 `
      + `${Number(orphans[0].start).toFixed(2)}s「${String(orphans[0].text ?? '').slice(0, 10)}」)`
      + ' —— 字幕是上一版配音的产物,重跑 `glm subtitle`');
  }
  return out;
}

/**
 * C5 包装参数比对（2026-10-26 对标账号A对照收尾,对照方案 §5-C）。
 *
 * 与**前一条对标账号A对齐集**（episode.yaml 声明 color_window 的近邻集）逐键比对 PACKAGING_KEYS;
 * 前一条集不存在 / 是旧范式（无 color_window）则跳过 —— 范式切换边界（如 ep032 旧开场 →
 * ep033 仪式开场）两侧参数本来就不同,跨范式比对只会误报。分叉列出差异键,ep ≥ 33 阻塞。
 */
function packagingDiffWithPrevious(root, episode, stem, log) {
  const n = epNum(stem);
  if (!Number.isFinite(n)) return { skipped: `C5 跳过:集号 ${stem} 无法解析` };
  // 范式切换点(2026-10-29:顶栏卡从 vinyl 唱片改成书封卡)。切换那一集建立新基线,
  // 不跟前一条比 —— 否则每次换范式都要伪造一次"分叉"。之后各集照常锁死。
  const PACKAGING_EPOCH_EP = 43;
  if (n === PACKAGING_EPOCH_EP) {
    return { skipped: `C5 跳过:ep${String(n).padStart(3, '0')} 是包装范式切换点(vinyl→书封卡),本集建立新基线` };
  }
  const baseDir = path.dirname(root);
  for (let prev = n - 1; prev >= 1; prev -= 1) {
    const prevDir = path.join(baseDir, `ep${String(prev).padStart(3, '0')}`);
    if (!fs.existsSync(path.join(prevDir, 'episode.yaml'))) continue;
    const prevEpisode = loadEpisode(prevDir);
    const prevStyle = String(prevEpisode.visual?.intro_style || EPISODE_DEFAULTS.visual.intro_style || 'classic');
    const curStyle = String(episode.visual?.intro_style || EPISODE_DEFAULTS.visual.intro_style || 'classic');
    if (prevStyle !== curStyle) {
      return { skipped: `C5 跳过:开场范式 ${prevStyle}→${curStyle} 切换,本集建立新基线` };
    }
    if (!prevEpisode.visual?.color_window) {
      return { skipped: `C5 跳过:前一条集 ep${String(prev).padStart(3, '0')} 为旧范式(无 color_window),跨范式不比对` };
    }
    const diff = packagingDiff(packagingParams(prevEpisode), packagingParams(episode));
    if (diff.length) {
      return { errors: [`C5 包装参数与 ep${String(prev).padStart(3, '0')} 分叉(${diff.length} 处): ${diff.slice(0, 5).join('; ')}`
        + ' —— 对标账号A护城河 = 100% 恒定包装,同账号连续两条参数必须一致(键表 PACKAGING_KEYS)'] };
    }
    log.info(`C5 包装参数与 ep${String(prev).padStart(3, '0')} 完全一致(${Object.keys(packagingParams(episode)).length} 键)`);
    return {};
  }
  return { skipped: 'C5 跳过:没有更早的对齐集可比' };
}

/** check 也对成片做整片解码(`analyzeAv` 的 loudnorm + freezedetect),同样算重活。 */
export function cmdCheck(root, args, log) {
  return withRenderLock({ label: 'check', root, log }, () => checkImpl(root, args, log));
}

function checkImpl(root, args, log) {
  const episode = ctx(root);
  const budget = log.budget;
  const stem = epStem(episode);
  const target = args.flags.file ? path.resolve(root, String(args.flags.file)) : path.join(root, 'renders', 'preview.mp4');
  if (!fs.existsSync(target)) throw new CommandError(`找不到待检文件:${target}(先跑 glm assemble)`);

  const errors = [];
  const warnings = [];
  const isPreview = target === path.join(root, 'renders', 'preview.mp4');
  let buildVersion = null;
  if (isPreview) {
    fs.rmSync(previewRecordPath(root, 'check'), { force: true });
    try { buildVersion = previewBuildVersion(root); }
    catch (error) { errors.push(error.message); }
    // 输入漂移只提示、不阻塞：成片字节没变，机检与验收就还算数。
    // 2026-10-27 之前这里是硬门控，一次线程默认值改动就判 5 集过期，实测通过率 0。
    if (buildVersion) {
      const drift = previewInputDrift(root);
      if (drift.content.length) {
        const names = drift.content.slice(0, 5).map((key) => path.relative(root, key));
        warnings.push(`本集内容在本次合成后改动过 ${drift.content.length} 项（${names.join('、')}`
          + `${drift.content.length > 5 ? ' 等' : ''}）—— 成片仍是已验收的那一版，要发布新内容请重新 assemble`);
      }
      // 技能目录下的实现文件变化只作说明，不提醒重出片：改工具不等于改片子。
      if (drift.code.length) log.info(`构建输入里的实现文件变了 ${drift.code.length} 个（工具升级，不影响本片字节）`);
    }
  }
  const info = probe(target);
  const [w, h] = (episode.visual?.canvas || episode.visual?.size || EPISODE_DEFAULTS.visual?.canvas || '1080x1920').split('x').map(Number);
  const planDuration = Number(episode.duration_s ?? EPISODE_DEFAULTS.duration_s);
  const audioFile = path.join(root, 'audio', `${stem}.mp3`);
  const audioDur = fs.existsSync(audioFile) ? probe(audioFile).duration : 0;
  // 成片 = 旁白音频 + 结尾留白(tail_s)—— 别把留白当成"时长对不上"
  const tailCfg = Math.max(0, Math.min(4, Number(episode.audio?.tail_s ?? EPISODE_DEFAULTS.audio.tail_s)));
  // 2026-10-24 晚对齐对标账号A:开场仪式(栏目卡+快闪+识别段)先于配音,成片比旁白长 headS —— 期望值同步计入。
  const checkLayout = introLayout(root, episode, stem, {});
  const checkShift = checkLayout.sloganOn ? 0 : checkLayout.headS;
  const want = (audioDur > 0 ? audioDur + tailCfg : planDuration) + checkShift;

  log.info(`文件 ${path.relative(root, target)} · ${info.duration.toFixed(2)}s · ${info.width}×${info.height} · ${info.videoCodec}/${info.audioCodec}`);

  if (Math.abs(info.duration - want) > 1.0) {
    const label = audioDur > 0 ? '音频长度' : '计划时长';
    (Math.abs(info.duration - want) > 3 ? errors : warnings)
      .push(`总时长 ${info.duration.toFixed(2)}s 与${label} ${want.toFixed(2)}s 相差超过 1s`);
  }
  if (audioDur > 0 && planDuration > 0 && Math.abs(audioDur - planDuration) / planDuration > 0.08) {
    warnings.push(`音频 ${audioDur.toFixed(1)}s 与计划 ${planDuration}s 相差超过 8%(计划值只用于算字数,成片以音频为准)`);
  }
  if (info.width !== w || info.height !== h) {
    errors.push(`分辨率 ${info.width}×${info.height} 与 episode.visual.size ${w}x${h} 不一致`);
  }
  if (!info.hasAudio) errors.push('没有音轨');

  // 账号底座规格检查 (2026-10-18 立,生效自 ep028,见 style-pack.md)
  const epN = epNum(stem);
  if (Number.isFinite(epN) && epN >= 28) {
    const rawCanvas = episode.visual?.canvas || episode.visual?.size;
    if (rawCanvas && rawCanvas !== '1080x1920') {
      warnings.push(`成片规格 ${rawCanvas} 偏离账号底座标准 1080x1920 —— 见 style-pack.md`);
    }
    if (episode.visual?.content_ratio === '9:16') {
      warnings.push('画面比例 content_ratio 为 9:16 (全屏满铺无黑边) —— 偏离账号对标「对标账号A」底座规范 (应设为 3:4 居中留上下黑边)');
    }
    const zoomEnd = Array.isArray(episode.visual?.zoom) ? Number(episode.visual.zoom[1]) : 1.04;
    if (zoomEnd > 1.05) {
      warnings.push(`镜头推拉幅度 zoom[1]=${zoomEnd} (>1.05) 偏离账号呼吸感基线 [1.00, 1.04] —— 镜头晃动幅度过大，见 style-pack.md`);
    }
    if (episode.visual?.watermark === false) {
      warnings.push('未开启账号底座品牌水印 (visual.watermark: true) —— 见 style-pack.md');
    }
  }

  // C5 包装参数一致性 —— 见 packagingDiffWithPrevious 头注(对标账号A对照收尾,§5-C)。
  {
    const c5 = packagingDiffWithPrevious(root, episode, stem, log);
    for (const e of c5.errors || []) (Number.isFinite(epNum(stem)) && epNum(stem) >= 33 ? errors : warnings).push(e);
    if (c5.skipped) log.info(c5.skipped);
  }

  // 发布面单一「文案」工件(2026-10-24 立;2026-10-26 标题再翻回《书名》):
  // 10-24 曾按「61 条 item_title 全空」把标题框改成默认留空;10-26 用户裁决改回标题=《书名》
  // (autopublish/copy.cjs::bookTitle 实现),书名搜索入口由标题+标签+封面共担。
  // 这里拦的是发布工件:文案行在场(缺失/占位 = error)且逐句来自旁白(防"发布时另写一稿")。
  // 判据与 glm script --check 共用 validateCaptionArtifact,别各写一份。
  const scriptMd = path.join(root, 'SCRIPT.md');
  const bookName = episode.book?.name || episode.title;
  if (!fs.existsSync(scriptMd)) {
    warnings.push('找不到 SCRIPT.md —— 发布文案判据无从执行');
  } else {
    const parsedScript = parseScript(fs.readFileSync(scriptMd, 'utf8'));
    const captionVerdict = validateCaptionArtifact(parsedScript, episode, { strict: true });
    for (const e of captionVerdict.errors) errors.push(e);
    for (const w of captionVerdict.warnings) warnings.push(w);
    if (captionVerdict.caption && !captionVerdict.errors.length) {
      log.info(`发布文案:${captionVerdict.caption.slice(0, 40)}…(${cjkCount(captionVerdict.caption)} 字,旁白摘录核验通过)`);
    }
  }

  // 标签三槽判据(2026-10-10;标题判据 2026-10-24 废止后,这里是书名搜索入口的唯一 error 守卫):
  // 最终标签必须含书名。
  // 框架下书名由 buildTags() 从 episode.book 自动带出(2026-10-24 对齐:作者名撤出话题);这里拦的是「手写整串漏了书名」。
  const finalTags = buildTags(episode);
  log.info(`发布标签:${finalTags.join(' ')}`);
  if (bookName && !finalTags.includes(bookName)) {
    errors.push(`发布标签缺《${bookName}》 —— 书名是搜索入口(标题、标签与封面共同承担)。`
      + '新框架:别手写整串 publish.tags,槽A/B 用 tags_classify/tags_exp,书名由 book 自动带出');
  }
  // 2026-10-24 晚对齐对标账号A:作者名撤出话题(对标 61 条作者名 0 次),不再提示"缺作者";
  // buildTags 也不再从 book.author 带出。若日后要重开作者话题槽,先拿搜索流量的实测证据。

  const targetLufs = Number(episode.audio?.target_lufs ?? EPISODE_DEFAULTS.audio.target_lufs);
  // 响度与冻帧合并成一次全片解码(2026-10-24):原来两遍各扫一遍成片,现在一遍出两个数;
  // `frozen` 给下方「运动检查」判据用,那里不再单独扫。
  const { loudness, freeze: frozen } = analyzeAv(target);
  if (loudness) {
    log.info(`响度实测 ${loudness.input_i} LUFS(峰值 ${loudness.input_tp} dBTP,目标 ${targetLufs})`);
    if (Math.abs(loudness.input_i - targetLufs) > 3) {
      warnings.push(`响度 ${loudness.input_i} 偏离目标 ${targetLufs} 超过 3 LU`);
    }
    if (loudness.input_tp > -1.0) errors.push(`真峰值 ${loudness.input_tp} dBTP 过高,平台转码会削波`);
  } else {
    warnings.push('响度未能实测(loudnorm 解析失败)');
  }

  // 人声贴脸度:对旁白跑同一条 tone 链再测响度 —— 衡量人声必须看链后,
  // radio 链自带 ~+8dB 增益,拿原始 TTS 文件比会误判(踩过:误报"配音轻 7dB")。
  // 锚点:radio 链后 ≈ -16 LUFS(对标「对标账号E」语音段贴脸感)。
  const checkChain = toneChainOf(episode.voice);
  if (checkChain && fs.existsSync(audioFile)) {
    const voiceLoud = measureLoudness(audioFile, checkChain);
    if (voiceLoud) {
      log.info(`人声链后响度 ${voiceLoud.input_i} LUFS(贴脸锚点 ≈ -16)`);
      if (Math.abs(voiceLoud.input_i - -16) > 3) {
        warnings.push(`人声链后 ${voiceLoud.input_i} LUFS 偏离贴脸锚点 -16 超过 3 LU(tone 链被改过或音源异常)`);
      }
    }
  }

  // 语速判据(2026-10-10 立,voice.pace 沉淀进框架的配套机检):
  // 账号基线墙钟语速 242~281 字/分(ep003~009),ep011/012 爬到 309~310,用户裁决「语速过快」
  // → voice.pace=0.85 atempo 放慢(回 ~263)。这里拦一种失败模式:「明显快了但没套 pace」——
  // 最常见于老集音频(atempo 前的产物)直接出片。报警线 300 = 基线上缘 281 与快集 309 之间。
  // 口径 = 纯汉字 / 旁白总时长(墙钟,含句间 gap);人判据仍走 PREVIEW 听审,这里只是提醒。
  if (audioDur > 0) {
    const paceTimingFile = path.join(root, 'audio', `${stem}.timing.json`);
    const paceCues = fs.existsSync(paceTimingFile) ? readJson(paceTimingFile, []) : [];
    if (paceCues.length) {
      const hanzi = paceCues.reduce(
        (n, c) => n + (String(c.text || '').match(/[\u4e00-\u9fff]/g) || []).length, 0);
      const wallRate = (hanzi / audioDur) * 60;
      log.info(`语速实测 ${wallRate.toFixed(0)} 字/分(墙钟 ${hanzi} 字 / ${audioDur.toFixed(1)}s;基线 ≤281,报警线 300)`);
      if (wallRate > 300) {
        warnings.push(`语速 ${wallRate.toFixed(0)} 字/分 超基线(>300)—— 查 voice.pace 是否生效`
          + `(框架默认 0.85;老集音频是放慢前的产物,重跑 glm voice 才会套上)`);
      }
      // 慢侧判据(2026-10-11 立,ep017 踩坑配套):账号基线 242~281 × pace 0.85 后 ~200~240。
      // ep017 曾静默退回 edge-tts(episode.yaml 缺 voice.engine),实测 200 字/分、
      // 时长比同期长 30%+ —— 只有这一条慢侧判据能机检出来(音色差异机器听不出)。
      // 报警线 220 = 放慢后正常下缘 ~240 与 edge 实测 200 之间;压慢到 0.80 会到 ~226,别把线再抬高。
      if (wallRate < 220) {
        warnings.push(`语速 ${wallRate.toFixed(0)} 字/分 异常偏慢(<220)—— 十有八九是配音引擎回退了`
          + ` edge-tts(episode.yaml 缺 voice.engine)或 pace 被双重叠加。`
          + `对照:同期 VoiceStudio 版 77~86s / 250+ 字每分`);
      }
    }
  }

  // 句内停顿(2026-10-09 立 · 2026-10-10 定值):VoiceStudio 会在**句内无标点处**自行停顿 ——
  // ep008~011 逐集实测句内停顿 >0.5s = 3/17/17/10 处,最长 0.54/0.76/0.99/0.86s,
  // 听感 =「这句话被截断了」。配音阶段由
  // scripts/regulate_pauses.py 规整(阈值 = voice.pause_threshold)。
  // 这条判据验的是**规整是否真的生效** —— 没有它,阈值改了、脚本没跑到都不会被发现
  // (铁律:能力落地必须补判据,别留给人耳)。判据线 = 阈值本身(+20% 容差)。
  // 扫的是 audio/<stem>.mp3(纯配音)而不是成片 —— 成片有 BGM 垫底,静音检不出来。
  // 🔴 2026-10-31(ep041)两处收紧:① 规整已挪到变速之后,与判据同轴(成片可听秒),
  //   正常路径 hits=0;② 判据升级为**阻塞项**,且阈值<=0 时用框架默认值守门 ——
  //   规整可以关,门不能关,否则断音没人拦。
  const pauseThRaw = Number(episode.voice?.pause_threshold ?? 0);
  const pauseTh = pauseThRaw > 0 ? pauseThRaw : EPISODE_DEFAULTS.voice.pause_threshold;
  const audioTiming = path.join(root, 'audio', `${stem}.timing.json`);
  if (pauseTh > 0) {
    if (!fs.existsSync(audioTiming)) {
      warnings.push('开了句内静音规整(voice.pause_threshold>0)但找不到 audio timing —— 判据无从执行');
    } else {
      // 借用 ttsPython() 的解释器:regulate_pauses.py 要 numpy,而隔离 venv(envs/default)
      // 是唯一两者都装了的(仓库纪律:PATH 上的 python3 是基础解释器,什么包都没有)。
      let r;
      try {
        r = run(ttsPython(), [path.join(SKILL_DIR, 'scripts', 'regulate_pauses.py'),
          audioFile, '--timing', audioTiming, '--threshold', String(pauseTh), '--json']);
      } catch (e) {
        r = { ok: false, stdout: '', stderr: String(e.message || e), error: String(e.message || e) };
      }      let d = null;
      try {
        d = JSON.parse(r.stdout.trim().split('\n').pop());
      } catch { /* 交给下面兜底 */ }
      if (!d) {
        warnings.push(`句内停顿判据未能执行:${(r.stderr || r.error || '').slice(0, 160)}`);
      } else {
        const tol = pauseTh * 1.2;
        const preserveTexts = new Set((episode.voice?.sentence_overrides || [])
          .filter((rule) => rule.preserve_pauses === true)
          .map((rule) => rule.text.replace(/\s+/g, '')));
        const pauseCues = readJson(audioTiming, []);
        const isPreserved = (h) => pauseCues[h.sent]?.preserve_pauses === true
          || preserveTexts.has(String(pauseCues[h.sent]?.text || '').replace(/\s+/g, ''));
        const checked = (d.hits || []).filter((h) => !isPreserved(h));
        const bad = checked.filter((h) => h.dur_s > tol);
        if (preserveTexts.size) {
          log.info(`局部停顿保留:${(d.hits || []).filter(isPreserved).length} 处按句子配置豁免规整检查`);
        }
        log.info(`句内停顿 >${pauseTh}s:${bad.length} 处(最长 ${(d.max_s || 0).toFixed(2)}s,`
          + `阈值 ${pauseTh}s / 容差 ${tol.toFixed(2)}s)`);
        if (bad.length) {
          errors.push(
            `${bad.length} 处句内停顿超过 ${tol.toFixed(2)}s(最长 ${Math.max(...bad.map((h) => h.dur_s)).toFixed(2)}s)`
            + ' —— 句内静音规整没生效?查 voice.pause_threshold 与 scripts/regulate_pauses.py',
          );
        }
        // 词组内硬断(2026-10-31 ep041 立):深(≤-45dB)×短(0.05~0.25s)×离标点远的停顿,
        // 听感 =「词被拦腰斩断」(「允许|一切」「我们|好像」实测)。规整压不了这类
        // (时长窗与正常音素过渡重叠),配音侧已按「内容通过且无硬断」优先挑候选;
        // 这里兜底扫成片 —— 先以 warning 跑若干集验证误报率,再考虑升阻塞。
        try {
          const hbRun = run(ttsPython(), [path.join(SKILL_DIR, 'scripts', 'regulate_pauses.py'),
            audioFile, '--timing', audioTiming, '--hard-breaks', '--json']);
          const hb = JSON.parse(hbRun.stdout.trim().split('\n').pop());
          if (hb && hb.count) {
            const worst = hb.hits.reduce((a, b) => (b.dur_s > a.dur_s ? b : a), hb.hits[0]);
            const hbText = String(pauseCues[worst.sent]?.text || '').replace(/\s+/g, '').slice(0, 14);
            warnings.push(
              `${hb.count} 处疑似词组内硬断(最深 ${worst.min_db}dB@${worst.at_s}s,「${hbText}」)`
              + ' —— 与自然爆破音闭合机检不可分,列为听审重点;'
              + '书名等无标点单元的断已在配音侧自动换 take',
            );
          }
        } catch (e) {
          log.info(`词组内硬断判据未能执行:${String(e.message || e).slice(0, 120)}`);
        }
      }
    }
  }

  // 组接缝塌陷(2026-10-10 立,用户反馈「配音在停顿上听起来不舒服」立)。
  // 病根:`group` 模式下组音频首尾的模型呼吸被 `trim_edges` 裁平,组间接缝只剩 gap ——
  //   ep014 成片实测:组内句间 0.612s / **裸组接缝 0.239s(只有 39%)** / 节拍末 [+0.5] 0.620s,
  //   6 处接缝极差仅 0.013s ⇒ 结构性。修法 = `voice.group_gap_pad`(组间 = gap + 该值)。
  // 判据 = **有边界的停顿只剩 `gap` 那么长** —— 这才是"呼吸被裁掉"的签名。
  // ⚠️ 别用「最短 < 中位 × 0.6」:模型自发的组内呼吸本来就散布(ep014 实测 0.361~0.788s),
  //    会误报 —— 2026-10-10 当天就踩到一次(最短 0.361s 是**组内**句间,不是接缝)。
  //    只有「≈ gap 本身」是结构性的:修复前 6 处接缝 = 0.230~0.243s,而 gap/pace = 0.212s。
  // 口径 = 跨 cue 边界的**静音段全长**(不是 `next.start − prev.end`:边界坐在静音中点上,
  //   那个差值恒等于插入的 gap,会把塌陷整个掩盖掉)。扫 audio/<stem>.mp3(纯配音) ——
  //   成片有 BGM 垫底,静音检不出来。
  // ⚠️ 只判 group 模式(其余模式本就逐组裁首尾,没有"组接缝"这回事),且只判 warning。
  const seamTiming = readJson(path.join(root, 'audio', `${stem}.timing.json`), []);
  const seamMode = seamTiming.some((cue) => cue.timing_source === 'samples')
    ? 'semantic' : String(episode.voice?.mode || 'group');
  if (seamMode === 'group' && fs.existsSync(audioFile)) {
    const seamCues = readJson(path.join(root, 'audio', `${stem}.timing.json`), []);
    if (seamCues.length >= 4) {
      const paceN = Number(episode.voice?.pace ?? EPISODE_DEFAULTS.voice.pace);
      const gapS = Number(episode.voice?.gap ?? 0.24) / (paceN > 0 ? paceN : 1);
      const limit = gapS * 1.3;
      const sil = scanSilences(audioFile);
      const pauses = [];
      for (let i = 0; i < seamCues.length - 1; i++) {
        const b = (seamCues[i].end + seamCues[i + 1].start) / 2;
        const p = audiblePauseAt(sil, b);
        if (p > 0.02) pauses.push(p);
      }
      if (pauses.length >= 4) {
        const sorted = [...pauses].sort((x, y) => x - y);
        const med = sorted[Math.floor(sorted.length / 2)];
        const min = sorted[0];
        log.info(`句间可听停顿 ${pauses.length} 处 · 中位 ${med.toFixed(3)}s · 最短 ${min.toFixed(3)}s`
          + `(gap 折算 ${gapS.toFixed(3)}s;最短 < ${limit.toFixed(3)}s 判接缝塌陷)`);
        if (min < limit) {
          warnings.push(
            `句间可听停顿最短 ${min.toFixed(3)}s 已接近 gap 折算值 ${gapS.toFixed(3)}s(中位 ${med.toFixed(3)}s)`
            + ' —— group 模式的**组间接缝塌陷**(组首尾的模型呼吸被 trim_edges 裁掉)。'
            + '查 voice.group_gap_pad 是否生效(框架默认 0.34);机理与量法见 runbook §3',
          );
        }
        // 2026-10-11 补:组内**句边界下限**(`voice.min_sentence_gap`)是否真的生效。
        // 口径与实现同源(读同一个配置):装配保证每个组内句边界 ≥ 本值,所以可听停顿
        // 低于它的 90% ⇒ 要么补量没生效,要么本集显式把它关了。**warning**:
        // 显式的小 `[+X]`(故意只留 0.2s)也会命中 —— 那是意图不是缺陷。
        const floorS = Number(episode.voice?.min_sentence_gap ?? EPISODE_DEFAULTS.voice.min_sentence_gap);
        if (floorS > 0 && min < floorS * 0.9) {
          warnings.push(
            `句间可听停顿最短 ${min.toFixed(3)}s 低于组内句边界下限 ${floorS.toFixed(2)}s 的 90%(中位 ${med.toFixed(3)}s)`
            + ' —— `voice.min_sentence_gap` 没生效:查 scripts/voicestudio_tts.py 的装配补量'
            + '(MAX(MIN_SENTENCE_GAP_S))与 cmdVoice 有没有把它传下去;本集显式写 0 也会命中',
          );
        }
      }
    }
  }

  // 运动检查:本范式用静图 + Ken Burns 伪造动感,最大的失败模式是退化成静态图直拼
  // (frozen 已在上方与响度同趟测得,不重复解码)
  const frozenRatio = info.duration > 0 ? frozen.frozen_s / info.duration : 0;
  log.info(`静止段 ${frozen.frozen_s}s / ${info.duration.toFixed(1)}s = ${(frozenRatio * 100).toFixed(0)}%(freezedetect)`);
  if (frozen.tail_s > 5) {
    // 🔴 片尾那截冻帧 = **视频流比容器短** ⇒ 画面被截断(容器时长来自音频,播放器冻在最后一帧)。
    //    实测成因:素材比"正文段长"短,`takeClip` 回绕没生效(ffmpeg 不循环)⇒ 那一段只有素材那么长
    //    ⇒ 等步长的 xfade 链后面每一刀都落空 ⇒ 视频流断在第一个短段处。
    //    ep017:934 帧/31.1s vs 容器 97.4s(spike:整片 71% 静止)。修法与判据见 runbook §6。
    errors.push(
      `片尾冻帧 ${frozen.tail_s.toFixed(1)}s(整片 ${(frozenRatio * 100).toFixed(0)}% 静止)`
      + ` —— **视频流被截断**:容器/音频 ≈${info.duration.toFixed(1)}s,但画面到 ${(info.duration - frozen.tail_s).toFixed(1)}s 就没了。`
      + '查素材是不是比"正文段长"短(报"只能回绕到 0 秒"那条 warning)—— 回绕没生效时那一段会短,'
      + '等步长 xfade 链后面全落空。',
    );
  } else if (frozenRatio > 0.7) {
    errors.push(
      `画面有 ${(frozenRatio * 100).toFixed(0)}% 的时间完全静止 —— Ken Burns 可能没生效,退化成静态图直拼`,
    );
  } else if (frozenRatio > 0.35) {
    warnings.push(`静止段占比 ${(frozenRatio * 100).toFixed(0)}% 偏高(纯色/极平滑画面会被误判,请人眼确认)`);
  }

  const subTiming = readJson(path.join(root, 'subtitles', `${stem}.timing.json`), []);
  if (!subTiming.length) errors.push('没有字幕时间戳 —— 成片可能没有字幕');
  const maxChars = Number(episode.subtitle?.max_chars ?? EPISODE_DEFAULTS.subtitle.max_chars);
  const maxLinesCfg = Number(episode.subtitle?.max_lines ?? EPISODE_DEFAULTS.subtitle.max_lines);
  // 硬线 = (每行字数 + 2) × 行数 —— 与 cmdSubtitle 的 tooLong 同口径:
  // 13~14 字的自然短语允许整句保留(对标实测最长 14 字),不能按 12 字硬线误报。
  const over = subTiming.filter((c) => c.zh
    && c.zh.length > (maxChars + 2) * (c.unit_id ? maxLinesCfg : 1));
  if (over.length) errors.push(`${over.length} 句字幕超过配置的行数与行长容量,可能越出画面`);
  const flicker = subTiming.filter((c) => String(c.zh || '').trim() && c.end - c.start < 0.35);
  if (flicker.length) warnings.push(`${flicker.length} 句短于 0.35s,会闪烁`);
  if (episode.subtitle?.bilingual ?? EPISODE_DEFAULTS.subtitle.bilingual) {
    const missingEn = subTiming.filter((c) => !c.en).length;
    if (missingEn) warnings.push(`${missingEn}/${subTiming.length} 句缺英文对照,成片只有中文`);
  }

  // ── 以下三条是 2026-10-08 ep009 补的机器判据。这三类问题**过去全靠人耳/人眼发现**,
  //    用户听到的"那句有点抖"和结尾"呵呵"都属此类 —— 机器能判就必须判,别留给下一集。
  //    ① 配音时间轴里的空句(纯引号/标点):不发音却占时间 → 紧跟那句人声比字幕晚到(实测 0.77s)。
  const voiceTiming = readJson(path.join(root, 'audio', `${stem}.timing.json`), []);
  if (episode.voice?.engine === 'voicestudio' || voiceTiming.some((cue) => cue.timing_source === 'samples')) {
    errors.push(...currentSpeechErrors(root, episode, stem, voiceTiming));
  }
  const emptyCues = voiceTiming.filter((s) => !/[\u4e00-\u9fffA-Za-z0-9]/.test(String(s?.text ?? '')));
  if (emptyCues.length) {
    const waste = emptyCues.reduce((n, s) => n + (Number(s.end) - Number(s.start)), 0);
    errors.push(`配音时间轴有 ${emptyCues.length} 句空句(纯引号/标点,共白占 ${waste.toFixed(2)}s)`
      + ' → 紧跟的句子人声会比字幕晚到,听感"发飘"。检查 voicestudio_tts.split_sentences');
  }
  // ② 字幕里残留引号:大字字幕里「」是噪音,且说明分句把收尾引号切到了下一句开头。
  const quoted = subTiming.filter((c) => /[「」『』“”]/.test(String(c?.zh ?? '')));
  if (quoted.length) {
    errors.push(`${quoted.length} 句字幕残留引号(如 ${JSON.stringify(quoted[0].zh.slice(0, 12))})`
      + ' —— 书名号《》要留,但「」该在烧字幕时剥掉;出现说明 stripCuePunct 没生效');
  }
  // ②b 字幕里残留破折号(2026-10-11 立,用户反馈「字幕有好几个 -- 这个是什么」):
  //     破折号与逗号同一类噪音,而且更脏 —— 留在行尾是悬挂的半个标点,被字数硬切劈开时
  //     两行各挂半截(ep017 实案:「可这本书替她回去了—」/「—往后你我翻开它」)。
  //     判据分两层:分句层 `splitChineseCue` 把破折号**归一成逗号**(像停顿一样断句),
  //     烧字幕前 `stripCuePunct` 再剥干净。任一失效都会在这里露出来。
  const dashed = subTiming.filter((c) => /[—–―]|-{2,}/.test(`${c?.zh ?? ''}${c?.en ?? ''}`));
  if (dashed.length) {
    errors.push(`${dashed.length} 句字幕残留破折号(如 ${JSON.stringify(dashed[0].zh.slice(0, 12))})`
      + ' —— 破折号要像逗号一样处理:`splitChineseCue` 归一成「，」(断句)+ `stripCuePunct` 剥掉;'
      + '半截破折号(「…了—」/「—往后」)说明分句从破折号中间劈开了');
  }
  // ②c 字幕新鲜度(2026-10-12 ep020 立)—— 重跑 `glm voice` 之后**必须**重跑 `glm subtitle`。
  //     实案:把书目留白 [+2.0] 改成 [+1.7],人声整体提前 0.353s;`glm assemble` 直接复用旧的
  //     `subtitles/<stem>.ass`(它不校验这层依赖),成片字幕比人声晚 1.19s,用户当场听出来。
  //     两级判据:① mtime —— 字幕必须新于配音时间轴(零假阳,直接命中"重配音忘重建字幕");
  //              ② 内容 —— audio/timing.json 每句起声都要能在字幕里找到同刻起步的 cue(防 touch 绕过)。
  //     🔴 留出 >2 句容差:钩子/栏目语/书名开窗三处的底边字幕是**故意让位**的(见 subtitleSuppressWindows),
  //        那些句子本来就没有底部 cue(实测本集会命中 2~3 句),按 0 判必然误报。
  const voiceTimingFile = path.join(root, 'audio', `${stem}.timing.json`);
  const subTimingFile = path.join(root, 'subtitles', `${stem}.timing.json`);
  errors.push(...subtitleSyncErrors({
    voiceTimingFile,
    subTimingFile,
    voiceTiming: readJson(voiceTimingFile, []),
    subTiming,
  }));
  // ②d 双语到底有没有落地(2026-10-12 ep017/ep019 立)—— 那两集 `en.json` 各 48/49 条躺着,
  //     ASS 里 EN 轨却是 0 行,母片照出照发。旧判据只管"英文没翻译",管不了"翻译了没并进去"。
  errors.push(...bilingualSubtitleErrors({
    bilingual: episode.subtitle?.bilingual ?? EPISODE_DEFAULTS.subtitle.bilingual,
    subTiming,
    assText: fs.existsSync(subTimingFile.replace(/timing\.json$/, 'ass'))
      ? fs.readFileSync(subTimingFile.replace(/timing\.json$/, 'ass'), 'utf8') : undefined,
  }));
  // ③ 人声起声对齐(2026-10-12 ep020 立)—— 字幕错位的**两条独立路径**,过去都只有文档、没有判据。
  //    A. **字幕早到人声**:cue 边界坐在句间静音的**中点**(见 media.mjs::scanSilences 的注释),
  //       所以「句首静音段全长」恒等于句间停顿长度,**不能拿来判**(那样每句都会被误报);
  //       要取的是「start → 该静音段结束」= 人声比字幕晚到几秒。
  //       实测:ep011~ep020 这个量 ≤0.30s(听不出);ep007/008/009 是 0.60~1.21s ——
  //       runbook §5 记的 ep010「字幕比人声早 0.814s」就是这一族,老 bug 在 ep011 修掉了,判据防它复发。
  //    B. **幻觉音节**(铁律 13f):引擎在孤立成组的短书名里**自补语气音节** ⇒ 句时长虚高。
  //       判据 = 扣掉 A 的晚到量后,每字时长 > 全片中位 ×1.45 且 > 0.26s/字。
  //       🔴 **只有含《》的书名句判 error**(证据充分:ep020 同名 A/B 实测);其余句子只 warning ——
  //         引号收尾句(ep011/016 实测 0.31~0.36s/字)可能是收尾拖长,归人耳。
  const voiceForAlign = readJson(path.join(root, 'audio', `${stem}.timing.json`), []);
  if (voiceForAlign.length > 3 && fs.existsSync(audioFile)) {
    const silences = scanSilences(audioFile, { noiseDb: -38, minDur: 0.12 });
    const lateOf = (t) => {
      const hit = silences.find(([a, b]) => a - 0.03 <= t && t <= b + 0.03);
      return hit ? Math.max(0, hit[1] - t) : 0;
    };
    const onset = voiceOnsetErrors({ timing: voiceForAlign, lateOf, silences });
    errors.push(...onset.errors);
    warnings.push(...onset.warnings);
  }
  // ④ 素材解码体检(2026-10-12 ep020 立)—— 池子里的**入账 ≠ 可用**。
  //    实案:建池被 kill 中断,留下 3 条半截 mp4(`ffprobe` 读得出时长,全解码才报
  //    `Invalid NAL unit size`),而它们**已经记进台账**、`glm color` 照样判通过(色域只读少量帧)。
  //    ⇒ 一直到抽帧才炸,症状是"某段画面卡住/黑屏",极难往回查。取料后必须体检。
  const clipAuditDir = path.join(root, 'visual', 'clips');
  if (fs.existsSync(clipAuditDir)) {
    const broken = fs.readdirSync(clipAuditDir)
      .filter((n) => /\.mp4$/i.test(n))
      .filter((n) => {
        // 全解码一条素材(不是只读头),批量体检是真实的并发面 —— 贴线程上限。
        const r = run(ffmpegBin(), [...filterThreadArgs(), '-v', 'error',
          '-i', path.join(clipAuditDir, n), '-f', 'null', '-']);
        return `${r.stdout || ''}${r.stderr || ''}`.trim().length > 0;
      });
    if (broken.length) {
      errors.push(`${broken.length} 段素材**解码失败**(半截/损坏):${broken.slice(0, 3).join('、')}`
        + ' —— 台账有账 ≠ 能用(`glm color` 只读少量帧,照样判通过)。删掉重取并重跑 `glm assemble`');
    }
  }
  // ⑤ 画面「机器感」两条判据(2026-10-17 立,对标「对标账号A」逐帧实测后的配套机检)。
  //    根因 A = zoompan 把裁剪窗口取整到整像素 ⇒ 慢速缓推变成"几帧不动 → 咯噔跳 1px";
  //    根因 B = 低帧率素材直接 `fps=30` 是**复制帧** ⇒ 源帧 3:2 抽拉,逐帧差异忽大忽小。
  //    A 由 `visual.zoom_supersample` 前置上采样消除,B 由 fpsNormalize() 自动混合补帧。
  //    这里拦的是**被改回去**:参数退回旧值 = 画面重新变抖,而 assemble 不报错、成片照出。
  //    实测(ep027 开场 1.0~7.5s):帧差变异系数 0.664 → 0.450,周期性 1.2~1.45 尖峰整段消失。
  const zssCfg = Number(episode.visual?.zoom_supersample ?? EPISODE_DEFAULTS.visual.zoom_supersample);
  if (zssCfg < 2) {
    warnings.push(`visual.zoom_supersample=${zssCfg}(<2)—— 缓推运镜退回"几帧不动 → 咯噔跳 1px"的`
      + '台阶抖动(框架默认 3;ep027 实测跳帧 16 次 → 1 次)。机器跑得动就别关');
  }
  if (fs.existsSync(clipAuditDir)) {
    const lowFps = fs.readdirSync(clipAuditDir).filter((n) => /\.mp4$/i.test(n))
      .map((n) => [n, Number(probe(path.join(clipAuditDir, n)).fps || 0)])
      .filter(([, f]) => f > 0 && f < 30 - 0.5);
    if (lowFps.length) {
      log.info(`${lowFps.length} 段素材帧率低于成片 30fps,已**混合补帧**(不是复制帧):`
        + ` ${lowFps.map(([n, f]) => `${n}(${f}fps)`).slice(0, 3).join('、')}`);
    }
  }
  // ⑥ 字幕逐字显形(2026-10-17 立):ASS 里相邻逐字 Dialogue 的**起点间隔** = 实际打字速度。
  //    拦两种静默失败:① 逐字根本没生成 ② 节奏慢回旧口径(按句窗均分,可慢到 0.2s/字)。
  //    ⚠️ 只取 <0.5s 的间隔才是"句内逐字",句与句之间几秒的间隔混进来会把中位数带飞。
  const assProgFile = path.join(root, 'subtitles', `${stem}.ass`);
  if (fs.existsSync(assProgFile) && episode.subtitle?.progressive !== false) {
    const assProgText = fs.readFileSync(assProgFile, 'utf8');
    const wantCharS = Number(episode.subtitle?.progressive_char_s
      ?? EPISODE_DEFAULTS.subtitle.progressive_char_s);
    const wantFadeMs = Number(episode.subtitle?.progressive_fade_ms
      ?? EPISODE_DEFAULTS.subtitle.progressive_fade_ms);
    const starts = [...assProgText.matchAll(/^Dialogue: 0,(\d+):(\d\d):(\d\d)\.(\d\d)/gm)]
      .map((m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 100);
    const gaps = [];
    for (let i = 1; i < starts.length; i += 1) {
      const g = starts[i] - starts[i - 1];
      if (g > 0.001 && g < 0.5) gaps.push(g);
    }
    if (!gaps.length) {
      warnings.push('ASS 里没有逐字 Dialogue —— 字幕逐字显形没生效'
        + '(查 episode.subtitle.progressive 是否被写成 false)');
    } else {
      gaps.sort((a, b) => a - b);
      const median = gaps[Math.floor(gaps.length / 2)];
      log.info(`字幕逐字节奏实测 ${median.toFixed(3)}s/字(配置 ${wantCharS} · 对标 0.08)`);
      if (median > wantCharS + 0.06) {
        warnings.push(`字幕逐字 ${median.toFixed(3)}s/字,比配置 ${wantCharS} 慢 0.06s 以上 ——`
          + ' 观感是"一个字一个字往外蹦"(对标 0.08;旧口径按句窗均分可慢到 0.2)');
      }
      if (wantFadeMs > 0 && !assProgText.includes('\\t(0,')) {
        warnings.push('字幕逐字没有淡入(ASS 里找不到 \\t( 动画标签)—— 每字硬切,机器感重');
      }
    }
  }
  // ⓪ 句间垫乐体检(2026-10-11 立)—— ep017/ep018 事故的直接判据。
  //    两家建集时**整个 `audio:` 段没抄过来** ⇒ 全片没有垫底乐,句间是死寂;
  //    而当时 `glm check` 一条都不报 —— 旧判据全建立在"已经有 BGM"的前提上
  //    (③ 那段还因为 `devoiced` 缺省而直接跳过),只漏出「结尾留白仅 0.50s」这种下游症状。
  //    判据 = 取**所有句间间隙**的全频段绝对电平,看**中位**:BGM 铺着时实测 -22.7~-27.1dB,
  //    没配垫乐时是 -91dB(纯配音文件实测),阈值 -45 落在中间、两侧余量都 >17dB。
  //    取中位而不是"最长那个间隙":开场栏目语→书名那段有书封咔哒音效,
  //    最长间隙被音效占着 → 会漏判"有音效没垫乐"。全频段口径与 ③b 一致(这里要的是"有没有声音")。
  if (subTiming.length > 2) {
    const cueEdges = subTiming
      .map((c) => ({ s: Number(c.start) || 0, e: Number(c.end) || 0 }))
      .sort((a, b) => a.s - b.s);
    const gapList = [];
    for (let i = 1; i < cueEdges.length; i += 1) {
      const g = cueEdges[i].s - cueEdges[i - 1].e;
      if (g > 0.35) gapList.push({ from: cueEdges[i - 1].e, len: g });
    }
    // 每条间隙单跑一次 ffmpeg,限 10 条够统计中位,又不至于拖慢 check
    const picked = gapList.slice(0, 10);
    const lvls = picked
      .map((g) => measureBandLevel(target, g.from + 0.08, Math.max(0.2, g.len - 0.16), 20, 20000))
      .filter((v) => v !== null);
    if (lvls.length >= 3) {
      const sorted = [...lvls].sort((a, b) => a - b);
      const mid = sorted.length % 2
        ? sorted[(sorted.length - 1) / 2]
        : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      log.info(`句间垫乐体检 ${lvls.length} 处间隙 · 全频段中位 ${mid.toFixed(1)}dB(阈值 -45)`);
      if (mid < -45) {
        warnings.push(`句间基本都是死寂(中位 ${mid.toFixed(1)}dBFS,阈值 -45)` +
          ' —— 本片很可能**没配垫底乐**:查 episode.yaml 的 `audio.bgm.track`' +
          '(建集漏抄整个 `audio:` 段时全片只剩人声,旧 check 一条都不报)');
      }
    }
  }

  // ⑤b 句级净语速 / 碎停密度 —— 2026-10-11 立(ep019 18s「不通顺、不够自然」实案)。
  //     现有停顿判据只盯"**单处**停顿 > 0.5s"(太长),对这两类完全盲:
  //       · **单句读得忽快忽慢** —— 句级净语速(去掉静音后的字/分)离群 ⇒ 听感"这句赶/飘";
  //         ep019 实测:那句 554 字/分,紧邻的上下句 349 / 402,中位 448。
  //       · **短而密的碎停** —— 0.05~0.4s 的静音串起来 ⇒ 听感"磕绊";它们全都短于阈值,
  //         规整(regulate_pauses)与判据都够不着。
  //     口径 = 对纯配音 mp3 跑一次静音扫描,逐句算两个数,报 1.6× 中位的离群句(**warning**:
  //     阈值是经验值,替人点出该复听的位置,不替人判"这集不能发")。
  if (voiceTiming.length >= 4 && fs.existsSync(audioFile)) {
    const runs = scanSilences(audioFile, { noiseDb: -38, minDur: 0.05 });
    const stats = voiceTiming.map((c) => {
      const s = Number(c.start) || 0; const e = Number(c.end) || 0;
      const inside = runs.filter(([a, b]) => a >= s && b <= e);
      const sil = inside.reduce((n, [a, b]) => n + (b - a), 0);
      const voiced = Math.max(0.05, (e - s) - sil);
      const chars = String(c.text ?? '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').length;
      return { s, chars, rate: (chars / voiced) * 60, density: inside.length / voiced };
    }).filter((x) => x.chars >= 4);
    const med = (xs) => { const v = [...xs].sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 0; };
    const rMed = med(stats.map((x) => x.rate));
    const dMed = med(stats.map((x) => x.density));
    if (stats.length >= 4 && rMed > 0) {
      const fast = stats.filter((x) => x.rate > rMed * 1.6);
      const choppy = stats.filter((x) => dMed > 0 && x.density > dMed * 1.6);
      log.info(`句级净语速中位 ${rMed.toFixed(0)} 字/分 · 碎停密度中位 ${dMed.toFixed(2)}/s`);
      if (fast.length) {
        warnings.push(`${fast.length} 句净语速离群(>1.6× 中位 ${rMed.toFixed(0)},最快 ${Math.max(...fast.map((x) => x.rate)).toFixed(0)} 字/分`
          + ` @${fast[0].s.toFixed(1)}s)—— 听感"这句赶/不通顺"。多为 group 切句把它的时间窗压窄,`
          + '查该句所在组(split_whole 的切句边界);复听确认后再决定要不要换分组');
      }
      if (choppy.length) {
        warnings.push(`${choppy.length} 句碎停偏密(>1.6× 中位 ${dMed.toFixed(2)}/s)@${choppy[0].s.toFixed(1)}s`
          + ' —— 0.05~0.4s 的短停串起来听感"磕绊";现有规整只压 >0.5s 的长停,够不着这类');
      }
    }
  }

  // ③ 结尾留白段的垫底乐独奏:旁白停了只剩 BGM,带人声的曲子会在这里露出哼唱。
  //    判据 = 人声频段(300~3000Hz)的**绝对电平**,不是占比(占比会被整体能量低骗过去)。
  const devoiced = !!(episode.audio?.bgm?.tail_devoice ?? episode.audio?.bgm?.devoice);
  const lastCueEnd = subTiming.length ? Number(subTiming[subTiming.length - 1].end) : 0;
  const bedS = info.duration - lastCueEnd;
  if (bedS > 0.8 && !devoiced) {
    const bedLv = measureBandLevel(target, lastCueEnd + 0.15, Math.max(0.3, bedS - 0.3));
    if (bedLv !== null) {
      log.info(`结尾留白段垫底乐人声频段 ${bedLv.toFixed(1)}dB(阈值 -38)`);
      if (bedLv > -38) {
        warnings.push(`结尾留白段垫底乐人声频段 ${bedLv.toFixed(1)}dB(>-38dB)`
          + ' —— 旁白停后 BGM 独奏,若听到人声哼唱:配 bgm.tail_devoice: [300,3000]'
          + ' + tail_fade_lead/dur,可只去人声、保留曲子(别换曲)');
      }
    }
  }

  // ③b 片尾纯静音（**可选旋钮**，`tail_silence_s > 0` 才判 —— 框架默认 **0 = 不留静音窗**）：
  //     原委更正 2026-10-09：用户提的是**问题**（"片尾约 2s 静止无声"），不是需求；
  //     默认 2.0 已否掉（「要这个干嘛？肯定不要」）。留这条判据是为了**还愿意开这个窗**的集。
  //     判据用**全频段**电平(不是人声频段):这里要的是"整段没有任何声音"。
  //     ⚠️ 别拿占比判 —— 同 ③ 的理由,占比会被整体能量低骗过去。
  const tailSil = Math.max(0, Math.min(4,
    Number(episode.audio?.tail_silence_s ?? EPISODE_DEFAULTS.audio.tail_silence_s)));
  // 只在「留白容得下」时判 —— 配得过大时 assemble 会夹紧并告警,这里再拿原值判就是误报
  if (tailSil > 0.3 && tailSil <= tailCfg) {
    const from = Math.max(0, info.duration - tailSil);
    const lv = measureBandLevel(target, from, Math.max(0.3, tailSil - 0.05), 20, 20000);
    if (lv !== null) {
      log.info(`片尾纯静音 ${tailSil.toFixed(1)}s · 实测 ${lv.toFixed(1)}dB(阈值 -50)`);
      if (lv > -50) {
        warnings.push(`片尾末 ${tailSil.toFixed(1)}s 实测 ${lv.toFixed(1)}dB(>-50dBFS)`
          + ' —— 声明了纯静音却还有声音:BGM 淡出没收干净,'
          + '查 audio.tail_silence_s 与 bgm.tail_fade_lead/dur 的配合');
      }
    }
  }

  // ④ 正文钩子时间轴 —— 2026-10-08 ep009 实测补。2026-10-24 深夜起开场仪式是
  //    「报名段(栏目语+书名) → 钩子」,钩子不再从 0s 起;2s/5s 线只适用于旧钩子先行范式。
  //    现行以 C4(钩子起声 5.5–7.0s/inkflow;classic 4.5–6.0s)为准,这里只报数,不拿旧线误伤报名段。
  {
    const hookInfo = bookLabelHookCues(episode, voiceTiming, { maxHookCues: 2, maxHookChars: 80 });
    const hookCues = hookInfo.hook || [];
    const signupFirst = hookInfo.announcementEnd > 0;
    const isInkflow = String(episode.visual?.intro_style || EPISODE_DEFAULTS.visual.intro_style || 'classic') === 'inkflow';
    if (hookCues.length) {
      const firstOnset = Number(hookCues[0].start) || 0;
      log.info(`正文钩子 ${hookCues.length} 句 · 起声 ${firstOnset.toFixed(2)}s`
        + (signupFirst ? `(报名段止于 ${hookInfo.announcementEnd.toFixed(2)}s;C4 带 ${isInkflow ? '5.5–7.0' : '4.5–6.0'}s)` : '(旧钩子先行范式)'));
      if (!signupFirst && hookCues.length >= 2) {
        const s2 = Number(hookCues[1].start);
        if (s2 > 2.0) {
          warnings.push(`钩子第 2 句 ${s2.toFixed(2)}s 才起声(旧钩子先行对标 ≤2.0s)`
            + ' —— 第 1 句太长;压短第 1 句或换序让痛点句打头');
        }
        const done5 = hookCues.filter((s) => Number(s.end) <= 5.0).length;
        if (done5 < 2) {
          warnings.push(`5 秒完播线内只说完 ${done5} 句(旧钩子先行对标 4 秒内起两句)`
            + ' —— 最扎人的那句要落在 5s 内,别把痛点句排到第二句之后');
        }
      }
      // 钩子白字只在旧范式(栏目语前还有旁白铺垫)里存在;报名先行的钩子是普通底边字幕。
      if (Number(hookInfo.announcementEnd) === 0 && Number(hookCues[0].start) < 0.2) {
        const hold = hookHoldOf(episode, voiceTiming);
        const firstDur = Number(hookCues[0].end) - Number(hookCues[0].start);
        if (hold > 0.05 && Math.abs(hold - firstDur) > 0.6) {
          warnings.push(`钩子白字挂 ${hold.toFixed(2)}s,第一句实际说 ${firstDur.toFixed(2)}s`
            + `(差 ${Math.abs(hold - firstDur).toFixed(2)}s) —— 把 visual.hook_hold_s 对齐第一句时长,`
            + '否则字比声音早消失');
        }
      }
      const hookChars = hookCues.reduce((n, cue) => n + String(cue.text ?? cue.zh ?? '').length, 0);
      const allChars = voiceTiming.reduce((n, cue) => n + String(cue.text ?? '').length, 0);
      if (allChars > 0) log.info(`钩子占比 ${(hookChars / allChars * 100).toFixed(0)}%(仅统计，按内容推进)`);
    }
  }

  // 开场节奏 —— 2026-10-04 新增,当日重构为**旁白驱动**。
  // 用户两句反馈合起来就是判据:"介绍书的时候太快了" + "别人是先**说**旁白 → 今天分享的是什么 → 再进正题"。
  // 所以这里除了报数,还检查"画面有没有抢跑" —— 铺垫段太短 / 旁白里没有栏目语,都会被点出来。
  const opening = introPresentation(root, episode, stem, info.duration, {
    cues: subTiming,
  });
  const layout = opening.layout;
  // ⑤a 开场「无字窗口」判据 —— 2026-10-11 立(ep017/018/019 实案:开场 0~8s 一个字都没有)。
  //     两个原因叠加:① `visual.hook_text` 丢失 ⇒ 钩子白字整段不画(见 hookTextOf 注释);
  //     ② 底边字幕被**整段开场**屏蔽 ⇒ 钩子旁白也没字幕。两条都不报错,只能靠人眼看片。
  //     判据 = 在 [0, 片头结束] 上把"有字"的区间并起来(钩子白字段 + 栏目语段 + 书名开窗段
  //     + **实际会烧**的底边字幕,即扣掉屏蔽窗口后的 cue),取最长空档。
  const introHeadS = opening.active ? opening.montageS : 0;
  if (introHeadS > 0.2 && layout.inkflowMode) {
    // inkflow：钩子字/书名卡是视频层（drawtext / PNG overlay），ASS 里不重复烧字；
    // “无字窗口”判据只对 classic 的 ASS 文字有效，inkflow 由 C7 核对书名字在墨窗、钩子字在开头。
    log.info('开场文字覆盖：inkflow 钩子字/书名字/书名卡为视频层，ASS 不重复烧字；C7 已核对书名字在墨窗、钩子字在开头');
  } else if (introHeadS > 0.2) {
    const wins = subtitleSuppressWindows(episode, layout, voiceTiming);
    const hookLinesN = hookTextOf(episode, voiceTiming).length;
    // 「有字」= **真正的文字元素**,不是"被屏蔽的窗口" —— 窗口里真正有字的只有旧范式的钩子白字、
    // 栏目语大字、书名开窗大字,以及识别段起常驻的顶栏书名卡/书名 ASS 卡。把整窗当有字会把
    // "整段屏蔽"这一种退化漏掉(窗口越宽越显得"有字",正好把缺陷盖住 —— 2026-10-11 第一版漏过)。
    const spans = [];
    const hookHold = hookHoldOf(episode, voiceTiming);
    // 钩子白字只在**无前置钩子**的旧范式里画(leadS≈0);前置钩子段靠底边字幕(2026-11-03)。
    // 判据必须按**实际渲染**算:leadS>0 时白字被显式关掉(见 assemble 的 `leadS > 0.05 ? []`),
    // 若在这里补一段假"有字",钩子字幕没烧上也会被判成有字 —— 正好漏掉要防的退化。
    if (hookLinesN && Number(layout.leadS) <= 0.05) spans.push([0, hookHold]);
    if (Number(layout.sloganS) > 0) {                                          // 栏目语大字
      spans.push([layout.leadS, layout.leadS + layout.sloganS]);
    }
    if (Number(layout.wordS) > 0) {                                            // 书名开窗大字(intro_word_s=0 时不存在)
      spans.push([layout.leadS + layout.sloganS, layout.leadS + layout.sloganS + layout.wordS]);
    }
    // 识别段起书名卡常驻(bookplate 视频层或 ASS 顶栏卡),它也是开场文字。
    if (opening.bookplateStart > 0) spans.push([opening.bookplateStart, introHeadS]);
    for (const c of subTiming) {
      let s = Number(c.start) || 0; let e = Number(c.end) || 0;
      for (const [ws, we] of wins) {
        if (e <= ws || s >= we) continue;
        if (ws <= s && e <= we) { s = e; break; }
        if (s >= ws && s < we) s = we;
        if (e > ws && e <= we) e = ws;
      }
      if (e - s >= 0.35) spans.push([s, e]);
    }
    // ⚠️ **逐段扫**,不只看最长的那段:钩子白字丢失留下的空档通常很短(~1.5s),
    //    但它落在**开场第一秒**,正是最要命的位置 —— 只看最长空档会把它漏掉(2026-10-11 实踩:
    //    模拟"白字丢失"时最长空档在 9.5s,钩子那 1.3s 根本没被看)。
    const gaps = [];
    let cursor = 0;
    for (const [s, e] of spans.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
      if (s > cursor) gaps.push([cursor, s]);
      cursor = Math.max(cursor, e);
      if (cursor >= introHeadS) break;
    }
    if (introHeadS > cursor) gaps.push([cursor, introHeadS]);
    // ⚠️ 只有**旁白正在说话**的空档才算缺陷:快闪段(书封墙)按设计不叠任何字,而且它就落在
    //    书名留白里 —— 拿"整段开场无字"当判据会把这一段误报(2026-10-11 实踩)。
    //    口径 = 把空档与旁白句的时间轴求交,交集 > 阈值才算。
    const narrated = (a, b) => voiceTiming.reduce((n, c) => {
      const s = Number(c.start) || 0; const e = Number(c.end) || 0;
      return n + Math.max(0, Math.min(b, e) - Math.max(a, s));
    }, 0);
    // 2026-11-03:前置钩子段不再豁免 —— 钩子旁白现在照常有底边字幕(见 subtitleSuppressWindows),
    // 若这段仍是空档,说明字幕没烧上/被误屏蔽,必须报出来。
    const bad = gaps
      .map(([a, b]) => ({ a, b, n: narrated(a, b) }))
      .filter((g) => g.n > 1.2)
      .sort((x, y) => y.n - x.n);
    const worst = gaps.reduce((w, [a, b]) => (b - a > (w.b - w.a) ? { a, b } : w), { a: 0, b: 0 });
    log.info(`开场文字覆盖 最长空档 ${(worst.b - worst.a).toFixed(2)}s(@${worst.a.toFixed(1)}s)`
      + ` · 旁白无字段 ${bad.length} 处(阈值 1.2s;最长 ${bad.length ? bad[0].n.toFixed(2) : '0.00'}s)`
      + ` · 钩子文案 ${hookLinesN} 行 · 屏蔽窗口 ${wins.length} 个`);
    if (bad.length) {
      const g = bad[0];
      errors.push(`开场 ${g.a.toFixed(1)}~${g.b.toFixed(1)}s 一个字都没有`
        + `(旁白正在说 ${g.n.toFixed(1)}s 却没字,共 ${bad.length} 处)—— 查三处:`
        + '① 报名段(栏目语+书名)是否在旁白最前、书名卡是否从识别段进场;'
        + '② 底边字幕屏蔽窗口是否盖过头(只该盖报名段/旧钩子白字);'
        + '③ visual.bookplate 是否被关掉');
    }
  }
  const montageS = opening.active
    ? (layout.inkflowMode
      ? (layout.inkflowBodyCue ? (Number(layout.inkflowBodyCue.start) || 0) : opening.bookplateStart)
      : opening.montageS)
    : 0;
  if (montageS > 0.2) {
    const covers = layout.covers.length;
    const hold = layout.holdTarget;
    if (layout.inkflowMode) {
      const hookEnd = Number(layout.inkflowHookCue?.end) || 0;
      const gapS = Math.max(0, layout.leadS - hookEnd);
      log.info(`开场 ${(layout.landingStart + layout.inkflowLandS + layout.inkflowHookHold).toFixed(1)}s = 钩子 ${hookEnd.toFixed(1)}s`
        + ` + 留白 ${gapS.toFixed(1)}s + 报名 ${layout.sloganS.toFixed(1)}s + 快闪 ${layout.flashRaw.toFixed(1)}s + 墨 ${layout.inkflowLandS.toFixed(1)}s`
        + ` · ${covers} 本 / 每刀 ${layout.slot.toFixed(2)}s / 无黑场 · 落版=正文第一镜`);
    } else {
      log.info(`开场 ${montageS.toFixed(1)}s = 铺垫 ${layout.leadS.toFixed(1)} + 栏目语 ${layout.sloganS.toFixed(1)}`
        + ` + 书名开窗 ${layout.wordS.toFixed(1)} + 书封快闪 ${layout.flashS.toFixed(1)}s`
        + (covers ? ` · ${covers} 本 / 每刀 ${layout.slot.toFixed(2)}s / 黑场 ${layout.black}s / 识别段 ${hold.toFixed(2)}s` : ''));
    }
    if (!layout.sloganOn) {
      warnings.push(`旁白里找不到栏目语「${layout.slogan || '今天分享的是'}」—— 开场会从情绪句直接跳到书名,`
        + '缺"先说是哪本书"那一口气(改 visual.intro_slogan 或把栏目语写进文稿)');
    }
    // 报名段声画对齐判据(2026-10-24 深夜,对标账号A实测:书名念白压在本集书封识别段上,2.9-4.4s 同构):
    // 书名 cue 要落在「快闪黑场之后 ~ 识别段结束」的窗口里,否则书名念白压在快闪或正文上。
    if (layout.sloganOn && opening.active) {
      const bn = String(episode.book?.name || '').replace(/[《》]/g, '').trim();
      const bookCue = bn ? subTiming.find((c) => String(c.zh || c.text || '').includes(bn)) : null;
      if (bookCue) {
        const segStart = opening.flashStart + layout.flashRaw;
        const segEnd = segStart + layout.holdTarget;
        const bs = Number(bookCue.start) || 0;
        const be = Number(bookCue.end) || 0;
        if (layout.inkflowMode) {
          // inkflow：书名念白在书名卡落下时念（卡从 bookplateStart 常驻），不在“快闪后~卡前”的旧识别段。
          const cardStart = opening.bookplateStart;
          const bodyStart = layout.inkflowBodyCue ? (Number(layout.inkflowBodyCue.start) || 0) : cardStart + 2;
          if (bs < cardStart - 0.35 || be > bodyStart + 0.2) {
            warnings.push(`书名念白 ${bs.toFixed(1)}-${be.toFixed(1)}s 没落在书名卡窗 ${cardStart.toFixed(1)}-${bodyStart.toFixed(1)}s 上`
              + ' —— 书名应在卡落下时念，调 hook_hold_s/报名留白');
          }
        } else if (bs < segStart - 0.3 || be > segEnd + 0.4) {
          warnings.push(`书名念白 ${bs.toFixed(1)}-${be.toFixed(1)}s 没压在识别段 ${segStart.toFixed(1)}-${segEnd.toFixed(1)}s 上`
            + ' —— 调节拍 1 报名段里的 [+秒] 留白(栏目语说完的留白 ≈ 快闪时长)');
        }
      }
    }
    if (layout.wordS < 0.2 && !layout.sloganOn) {
      warnings.push('开场既无栏目语也无「书名大字开窗」(visual.intro_word_s)—— 快闪之前观众不知道是哪本书');
    }
    // 🔴 快闪**末张必须 = 本集书**(2026-10-10 ep014 立)。识别段取的正是快闪最后一张
    //    (开场构建处 `realCovers[k-1]`,注释里写着"本集书 = 快闪最后一本")。放错就把
    //    **别的书的封面**停在本集书名下方 —— ep014 用户看片肉眼发现:顶部大书名《穆斯林的葬礼》,
    //    中间卡片却是上一集的《被讨厌的勇气》。成因固定:开新集 `cp` 上一集 covers 目录时
    //    **忘了换最后一格**;intro-template.md 早写了"书封 1..k-1 → 黑场 → 本集书"的规矩,
    //    却一直没有判据 —— 所以一漏就直接漏到用户眼前。文件名约定 `01_书名.jpg`(listImages 按字典序取前 9)。
    if (layout.inkflowMode) {
      // inkflow：末张必须是本集书（对标账号A同构）；墨当蒙板吃的就是这张。
      if (!lastCoverMatchesBook(layout.covers, bookName)) {
        const coverName = coverBookName(layout.covers[layout.covers.length - 1]);
        errors.push(`inkflow 快闪末张不是本集书 —— 末张「${coverName}」≠ 本集书「${bookName}」。`
          + '末张必须是主题书封；前 N-1 本才是别人的书。');
      } else {
        log.info(`inkflow 快闪末张 = 本集书「${coverBookName(layout.covers[layout.covers.length - 1])}」`);
      }
    } else if (!layout.dropMode && covers > 1 && !lastCoverMatchesBook(layout.covers, bookName)) {
      const coverName = coverBookName(layout.covers[layout.covers.length - 1]);
      errors.push(`开场书封末张不是本集书 —— 末张「${coverName}」≠ 本集书「${bookName}」。`
        + '识别段(= 快闪最后一张真书封停住 + 顶部书名角标)会把别的书的封面停在书名下方。'
        + '修:把本集书封放成**编号最大的一张**(「cp 上一集 covers 目录」之后必换最后一格),'
        + '见 references/intro-template.md');
    }
    // 2026-10-25 对齐对标账号A重定标:对标账号A 12-16 切点/前 5s、一刀 0.07–0.17s 硬切(逐帧实测),
    // 「0.15s 以下+硬切=闪屏」的 ep005 口径作废;0.10s 下限 = 对标账号A实测最快刀距的兜底。
    if (covers > 1 && layout.slot < 0.10) {
      warnings.push(`书封每刀仅 ${layout.slot.toFixed(2)}s,低于对标账号A实测刀距区间 0.07–0.17s 的可读下限`);
    }
    // 识别段剩余时长 = flashS 扣掉快闪实占(slot×k - xf×(k-1))与黑场
    // (layout.slot / layout.xf 已帧对齐,这里的秒算与实现拼出的帧长一致)
    const flashReal = layout.flashRaw;
    if (covers > 1 && layout.flashS - flashReal < 0.7) {
      warnings.push(`本集书识别段只剩 ${(layout.flashS - flashReal).toFixed(2)}s`
        + ' —— 快闪之后"这是哪本书"全靠这一段(真书封停住 + 书名角标),别压到 1s 以下');
    }
    if (montageS < 4.0) {
      warnings.push(`开场总长 ${montageS.toFixed(1)}s 短于标定基线 4.9s(对标约 5s 进正文),开场会显得赶`);
    }
    // 🔴 开场→正文的过渡(2026-10-09)。框架默认 1.0(EPISODE_DEFAULTS.visual.intro_dissolve_s),
    //    所以这里只在**显式写 0** 时才报 —— 那是有意硬切,不是缺陷,但得知道它是全片唯一没过渡的接缝。
    //    这条判据的作用 = 把"新集忘了写这个键"从"要靠人眼看出来"降级成"机器报一行"。
    const xfIntro = Math.max(0, Math.min(1.5,
      Number(episode.visual?.intro_dissolve_s ?? EPISODE_DEFAULTS.visual.intro_dissolve_s)));
    if (xfIntro <= 0) {
      warnings.push('开场→正文是**硬切**(visual.intro_dissolve_s=0)—— 全片其余接缝都是 dissolve_s 溶解,'
        + '只有这一处没过渡,成片里看着就属它最"跳";要平滑改成 1.0(总长不变)');
    } else {
      log.info(`开场→正文溶解 ${xfIntro.toFixed(2)}s`);
    }
    // 只要求轮播区间无人声；书封停住后的识别段可以读本集书名。
    if (opening.hasFlash) {
      const { flashStart, flashEnd } = opening;
      const clash = (layout.cues || []).filter((cue) =>
        Number(cue.start) < flashEnd - 0.05 && Number(cue.end) > flashStart + 0.05);
      if (clash.length && !layout.dropMode) {
        const brief = (cue) => String(cue.text ?? cue.zh ?? cue.en ?? '').slice(0, 10);
        warnings.push(`快闪段 ${flashStart.toFixed(2)}~${flashEnd.toFixed(2)}s 与旁白撞车(${clash.length} 句:`
          + `${clash.slice(0, 2).map(brief).join(' / ')})`
          + ' —— 在栏目语结束后为快闪留白，书封停住后的识别段可读书名');
      } else if (clash.length) {
        log.info(`快闪段 ${flashStart.toFixed(2)}~${flashEnd.toFixed(2)}s 与栏目语重叠 ${clash.length} 句(drop 模式按设计:栏目语压在轮盘上)`);
      } else {
        log.info(`快闪段 ${flashStart.toFixed(2)}~${flashEnd.toFixed(2)}s 落在旁白留白里；识别段可读书名`);
      }
    }
  }

  // ⑥ 开场四段仪式时序(C1/C3/C4) —— 2026-10-26 对标账号A对照收尾(对照方案 §5-C),生效 ep ≥ 33。
  //    对标账号A逐帧+ASR 双实测同构:栏目卡(0–2s) → 书封快闪(2–4s) → 书名卡 ≈3–4s 常驻 → 钩子 4.9s。
  //    两条实现路径都判:legacy(旁白含报名段,栏目语/书名在轴上,sloganOn)与
  //    ritual(旁白无报名段,整条平移 headS)。C1 段缺=error;C3 书名卡 ≤4.5s=error;C4 钩子起声带内=warning。
  if (Number.isFinite(epN) && epN >= 33 && opening.active) {
    const inkflow = Boolean(layout.inkflowMode);
    const bookBase = String(episode.book?.name || '').replace(/[《》]/g, '').trim();
    const cardEnd = inkflow ? layout.inkflowBookplateStart
      : layout.dropMode ? layout.leadS : layout.leadS + layout.sloganS + layout.cardLingerS;
    const wantFlash = Math.max(2, Math.min(16, Number(episode.visual?.flash_covers ?? EPISODE_DEFAULTS.visual.flash_covers)));
    const missing = [];
    if (!opening.hasFlash) missing.push('书封快闪段(assets/covers 真书封 ≥2 张才会进快闪)');
    else if (layout.covers.length < wantFlash) missing.push(`快闪书封只有 ${layout.covers.length}/${wantFlash} 本`);
    if (inkflow) {
      if (!layout.inkflowHookCue) missing.push('钩子锚点(报名语之前的钩子句)');
      if (!layout.inkflowBookCue) missing.push('书名锚点(旁白里的书名)');
      if (!(layout.inkflowLandS >= 0.8)) missing.push(`墨段 ${layout.inkflowLandS}s < 0.8s`);
      if (!(layout.inkflowBookplateStart >= layout.landingStart + layout.inkflowLandS - 1e-6)) missing.push('书名卡不在墨散之后');
    } else if (layout.holdTarget < 0.7) {
      missing.push('识别段(本集书封停住,visual.flash_hold_s < 0.7s)');
    }
    if (!layout.sloganOn && !layout.ritual) missing.push('报名段(旁白无栏目语且非 ritual 平移,开场结构锚不住)');
    if (missing.length) {
      errors.push(`C1 开场${inkflow ? '五段' : '四段'}仪式缺段: ${missing.join(';')} —— `
        + `${inkflow ? '钩子→报名语→快闪→墨+书名字→书名卡' : '栏目卡→书封快闪→识别段→钩子'}是开场标准结构,段缺即 fail`);
    } else if (inkflow) {
      log.info(`C1 开场 inkflow 钩子 0~${(Number(layout.inkflowHookCue.end) || 0).toFixed(2)}s`
        + ` · 报名 ${layout.leadS.toFixed(2)}~${(layout.leadS + layout.sloganS).toFixed(2)}s`
        + ` · 快闪 ${opening.flashStart.toFixed(2)}~${opening.flashEnd.toFixed(2)}s`
        + ` · 墨+书名字 ${layout.landingStart.toFixed(2)}~${(layout.landingStart + layout.inkflowLandS).toFixed(2)}s`
        + ` · 书名卡 ${opening.bookplateStart.toFixed(2)}s`);
    } else if (layout.dropMode) {
      log.info(`C1 开场 drop 范式 钩子 0~${cardEnd.toFixed(2)}s · 快闪 ${opening.flashStart.toFixed(2)}~${opening.flashEnd.toFixed(2)}s`
        + `(栏目语压在轮盘上) · 书名卡进场 ${opening.bookplateStart.toFixed(2)}s`);
    } else {
      log.info(`C1 开场四段 栏目卡 0~${cardEnd.toFixed(2)}s · 快闪 ${opening.flashStart.toFixed(2)}~${opening.flashEnd.toFixed(2)}s · 书名卡进场 ${opening.bookplateStart.toFixed(2)}s`);
    }
    // 2026-10-30 用户裁决 B「钩子前置」:报名段不再固定在 0s,所有带子改**相对报名起点**(leadS)。
    // 2026-11-04 inkflow 维持钩子先行、但把钩子锚到**旁白第一句**:报名仍从 leadS 起,
    // 钩子字/墨落点跟着报名段走;reporting 相对 leadS 计算,不再假设报名在 0s。
    const anchor = Math.max(0, Number(layout.leadS) || 0);
    if (inkflow) {
      const coldCues = (voiceTiming || []).filter((c) => (Number(c?.start) || 0) < anchor - 1e-6);
      if (anchor > 0.5) {
        if (!coldCues.length) {
          warnings.push(`A2 报名段之前没有钩子人声(${anchor.toFixed(2)}s 静默) —— 钩子句应放在报名语之前(对标账号D范式)`);
        } else {
          log.info(`A1 前置钩子 ${anchor.toFixed(2)}s(${coldCues.length} 句,起声 ${(Number(coldCues[0].start) || 0).toFixed(2)}s)`);
          if (anchor > 5.0) warnings.push(`A1 前置钩子 ${anchor.toFixed(2)}s > 5.0s —— 冷开太长`);
        }
      }
    } else if (anchor > 0.5) {
      const coldCues = (voiceTiming || []).filter((c) => (Number(c?.start) || 0) < anchor - 1e-6);
      if (!coldCues.length) {
        warnings.push(`A2 报名段之前有 ${anchor.toFixed(2)}s 静默铺垫(没有人声) —— 要么给前置钩子写台词,要么把报名段拉回 0s`);
      } else {
        log.info(`A1 前置钩子 ${anchor.toFixed(2)}s(${coldCues.length} 句,起声 ${(Number(coldCues[0].start) || 0).toFixed(2)}s)`);
      }
      if (anchor > 5.0) {
        warnings.push(`A1 前置钩子 ${anchor.toFixed(2)}s 超过 5.0s 上限 —— 65s 语录稿里冷开太长,正文就只剩一半`);
      }
    }
    if (!inkflow && cardEnd - anchor > 2.5) {
      warnings.push(`C1 栏目卡段长 ${(cardEnd - anchor).toFixed(2)}s(相对报名起点;对标账号A 0–2s 就切快闪) —— 卡太久开场就迟了`);
    }
    // C3:书名卡进场 ≤4.5s(对标账号A ≈4s 淡入常驻)。bookplateStart = 快闪轮播结束 = 识别段起点。
    const bookplateRel = Math.max(0, opening.bookplateStart - anchor);
    if (bookplateRel > 4.5) {
      errors.push(`C3 书名卡在报名起点后 ${bookplateRel.toFixed(2)}s 才进场(> 4.5s,绝对 ${opening.bookplateStart.toFixed(2)}s;对标账号A ≈4s 常驻)`
        + ` —— ${inkflow ? '压墨段 flash_land_s / 钩子停留 hook_hold_s / 快闪刀距' : '压识别段 flash_hold_s / 快闪 flash_slot_s / flash_covers'},别靠删前置钩子凑`);
    }
    // C4:钩子(正文首句)起声,带 4.5~6.0s(对标账号A钩子 4.9s)。
    //    legacy:报名段(栏目语+书名)在轴上,钩子 = 报名段之后第一句;ritual:旁白整体平移 headS,钩子 = headS + 首句。
    const sloganTexts = [String(episode.visual?.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim(), EPISODE_DEFAULTS.visual.intro_slogan].filter(Boolean);
    const signupBook = bookBase;
    const isSignup = (c) => {
      const t = String(c?.text ?? c?.zh ?? '');
      return sloganTexts.some((s) => t.includes(s)) || (signupBook && t.includes(signupBook));
    };
    const hookCue = inkflow
      ? layout.inkflowBodyCue
      : (layout.sloganOn
        ? voiceTiming.find((c) => !isSignup(c) && (Number(c?.start) || 0) >= (Number(layout.sloganCue?.start) || 0))
        : voiceTiming[0]);
    if (hookCue) {
      // ep046+：按内容选钩子，A/B/C 仅记录；显式指定仍核对。旧集保持轮换。
      // 生效边界 ep≥43(2026-10-29 用户裁决当天的最新一集);存量集不追溯,免得满屏假警报。
      const HOOK_FAMILY_FROM_EP = 43;
      // 2026-10-30 钩子前置后,H1 要核对的是**前置钩子**(报名之前那句),不是正文首句。
      // 2026-11-04 inkflow:钩子在报名之前（hook-first），H1 直接核对 inkflowHookCue。
      const coldCues = (voiceTiming || []).filter((c) => (Number(c?.start) || 0) < (Number(layout.leadS) || 0) - 1e-6);
      const familyCue = inkflow
        ? layout.inkflowHookCue
        : (coldCues.length ? coldCues[0] : hookCue);
      const hookText = String(familyCue?.text ?? familyCue?.zh ?? '').trim();
      if (hookText && Number.isFinite(epN) && epN >= HOOK_FAMILY_FROM_EP) {
        const familyConfig = epN >= 46 && !['A', 'B', 'C'].includes(String(episode.visual?.hook_family || '').toUpperCase())
          ? 'auto' : episode.visual?.hook_family;
        const fam = checkHookFamily({ epN, text: hookText, config: familyConfig });
        if (fam.ok) log.info(`H1 ${fam.message}`);
        else warnings.push(`H1 ${fam.message}`);
      }
      const firstOnset = inkflow
        ? (Number(layout.inkflowBodyCue?.start) || 0)
        : (layout.sloganOn
          ? (Number(hookCue.start) || 0)
          : checkShift + (Number(hookCue.start) || 0));
      const hookRel = Math.max(0, firstOnset - anchor);
      // 2026-11-04 重新对标：inkflow 按对标账号A原片，正文首句 5.5–7.0s（原 4.5–6.0 把开场压得太紧）。
      const c4Lo = inkflow ? 5.5 : 4.4;
      const c4Hi = inkflow ? 7.0 : 6.1;
      log.info(`C4 正文首句 ${firstOnset.toFixed(2)}s(报名起点后 ${hookRel.toFixed(2)}s;带 ${inkflow ? '5.5~7.0' : '4.5~6.0'}s)`);
      if (hookRel < c4Lo || hookRel > c4Hi) {   // 0.1s 容差:cue 边界取整误差
        warnings.push(`C4 正文首句在报名起点后 ${hookRel.toFixed(2)}s 才起声,不在 ${inkflow ? '5.5~7.0' : '4.5~6.0'}s 带 —— 调报名段留白/${inkflow ? '钩子停留' : 'flash_hold_s'}`);
      }
      if (firstOnset > 10.0) {
        warnings.push(`C4 正文首句绝对起声 ${firstOnset.toFixed(2)}s > 10.0s 上限 —— 前置钩子 ${anchor.toFixed(2)}s 把正文推太后,砍短它`);
      }
    }
    // C7 inkflow 墨转场结构(2026-11-04):钩子字/墨/卡三件事必须在位;末张必须是本集书,
    // 且只能出现在末张(前 N-1 张是别人的书)。
    if (inkflow) {
      const c7 = [];
      if (!layout.inkflowHookCue) c7.push('钩子锚点缺失');
      if (!layout.inkflowBookCue) c7.push('书名锚点缺失');
      if (!(layout.inkflowLandS >= 0.8)) c7.push(`墨段 ${layout.inkflowLandS}s < 0.8s`);
      if (!(layout.inkflowBookplateStart >= layout.landingStart + layout.inkflowLandS - 1e-6)) c7.push('书名卡不在墨散之后');
      if (!bookBase) c7.push('本集书名为空（墨窗没有可渲染的书名）');
      if (!cjkFont()) c7.push('缺中文字体（墨窗书名/钩子字会静默丢失）');
      const lastCover = layout.covers[layout.covers.length - 1];
      const lastIsBook = bookBase && path.basename(lastCover).includes(bookBase);
      const otherHasBook = layout.covers.slice(0, -1)
        .some((f) => bookBase && path.basename(f).includes(bookBase));
      if (!lastIsBook) c7.push('快闪末张不是本集书');
      if (otherHasBook) c7.push('快闪轮盘混入本集书（只允许末张）');
      if (c7.length) errors.push(`C7 墨转场结构缺项: ${c7.join(';')}`);
      else log.info(`C7 墨转场结构 ✓ 墨 ${layout.inkflowLandS.toFixed(2)}s · 墨窗有字（书名）· 钩子字在开头 · 书名卡 ${layout.inkflowBookplateStart.toFixed(2)}s · 末张=本集书（前 ${layout.covers.length - 1} 张为别人的书）`);
    }
  }

  // 结尾留白:旁白末句结束 → 片尾的留白(含垫乐淡出)。对标「对标账号E」~3.2s,掐得太急显得赶。
  // 注意不能用 silencedetect:留白段垫乐还在淡出,不是纯静音。
  if (subTiming.length) {
    const lastCueEnd = Math.max(...subTiming.map((c) => Number(c.end) || 0));
    const tailMeasured = info.duration - lastCueEnd;
    log.info(`结尾留白 ${tailMeasured.toFixed(2)}s(旁白末句 ${lastCueEnd.toFixed(2)}s → 片尾,对标 ~3.2s)`);
    if (tailMeasured < 1.0) {
      warnings.push(`结尾留白仅 ${tailMeasured.toFixed(2)}s,旁白落完就掐 —— 在 episode.yaml 设 audio.tail_s(默认 1.5)`);
    }
  }

  const selectedPlan = visualPlan(root, episode, { allowFallback: Boolean(args.flags['allow-fallback']) });
  errors.push(...selectedPlan.errors);
  const badMagic = selectedPlan.selectedImages.filter((f) => {
    const magic = imageMagic(f);
    const ext = path.extname(f).slice(1).toLowerCase();
    return !(magic === 'jpeg' && /^jpe?g$/.test(ext)) && magic !== ext;
  });
  if (badMagic.length) errors.push(`${badMagic.length} 张底图魔数与后缀不符`);

  // ⑤ 素材体检 —— style-pack 第 3 层「素材准入清单」里机器能判的那几条(高度门槛/段数/
  //    fps 一致/台账跨集复用/来源与内容指纹匹配)。以前这些只写在文档里靠人过 —— ep008/ep009
  //    两集 13 段全是 1280×720 就是这么漏过去的,而且入库改了名、来源 id 丢了,事后无从追责。
  const clipsDir = path.join(root, 'visual', 'clips');
  {
    const clipFiles = selectedPlan.selectedClips.map((file) => path.basename(file));
    // 未完成的下载：fetch 现在是先写 `<out>.part`、下完才 os.replace 改名（为了断点续传），
    // 中断就会留下 .part。它不匹配上面的 *.mp4，所以不会被误当成素材 —— 但也正因如此
    // **没人会发现它**，只有重跑同一条 fetch 才会续传。所以这里出声。
    const halfDone = fs.existsSync(clipsDir) ? fs.readdirSync(clipsDir).filter((f) => f.endsWith('.part')) : [];
    if (halfDone.length) {
      warnings.push(`${halfDone.length} 个素材没下完（${halfDone.slice(0, 3).join('、')}）—— 重跑同一条 fetch 会续传，别删`);
    }
    const clipRows = clipFiles.map((f) => {
      try {
        const i = probe(path.join(clipsDir, f));
        return { name: f, width: i.width, height: i.height, fps: i.fps };
      } catch {
        return { name: f };
      }
    });
    const unreadable = clipRows.filter((c) => !c.height);
    if (unreadable.length) {
      // 0 字节空壳和「编码坏了」是两回事：前者重跑 fetch 就修好，后者要转码。
      // 混在一句「读不出分辨率」里说，人会往编解码方向查（2026-10-09 ep010 现场）。
      // 空壳的来源：旧版整读进内存、被中断时在目标路径留下 0 字节文件；新版走 .part，
      // 正常不会再产生，但从别处 cp 来的、或别的时间留下的仍会遇上。
      const sizeOf = (n) => { try { return fs.statSync(path.join(clipsDir, n)).size; } catch { return -1; } };
      const empty = unreadable.filter((c) => sizeOf(c.name) === 0);
      const broken = unreadable.filter((c) => sizeOf(c.name) !== 0);
      const brief = (a) => a.slice(0, 3).map((c) => c.name).join('、');
      if (empty.length) {
        errors.push(`${empty.length} 个素材是 0 字节空壳（${brief(empty)}）—— 上次下载没下完留下的，重跑同一条 fetch 会自动重下`);
      }
      if (broken.length) {
        errors.push(`${broken.length} 段素材读不出分辨率(${brief(broken)})`);
      }
    }
    const ledgerPath = path.join(SKILL_DIR, LEDGER_REL);
    const minHeight = Number(episode.visual?.min_clip_height ?? MIN_CLIP_HEIGHT);
    const sourceAudit = auditMaterials(root, episode, selectedPlan);
    errors.push(...sourceAudit.errors);
    if (episode.visual?.material_source) {
      for (const file of selectedPlan.sources) {
        try {
          const quality = materialVerdict(file, selectedPlan.selectedImages.includes(file) ? 'image' : 'video', episode);
          errors.push(...quality.errors.map((reason) => `${path.basename(file)}：${reason}`));
        } catch { errors.push(`${path.basename(file)} 无法验证真实画质`); }
      }
    }
    warnings.push(...sourceAudit.warnings);
    const audit = auditAssets({
      clips: clipRows.filter((c) => c.height),
      // 静图只做跨集复用体检：高度/帧率/段数三条判据不适用于静图。
      images: selectedPlan.selectedImages.map((file) => ({ name: path.basename(file) })),
      ledgerText: fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : '',
      episode: stem, minHeight, minCount: selectedPlan.minCount, sourceRecords: sourceAudit.records,
    });
    log.info(`实拍素材体检 ${audit.summary}(高度门槛 ${minHeight}px · 台账 ${path.relative(root, ledgerPath)})`);
    for (const e of audit.errors) errors.push(e);
    for (const w of audit.warnings) warnings.push(w);

    log.info(`素材模式 ${selectedPlan.mode || '待选'} · 实拍 ${selectedPlan.selectedClips.length} 段 / 静图 ${selectedPlan.selectedImages.length} 张`);

    // ⑤b 色域基线(2026-10-09 用户拍板「以后账号都按青绿的海做」)——
    //    style-pack 第 ① 层 1b「色域」此前只活在文档里,靠人眼守,ep003~ep009 色相散 σ86° 就是这么漏的。
    //    测的是**素材**(不是成片):grade 只做微调不改变素材的色相属性,选材才是主杠杆;
    //    成片还要过字幕/金句大字/暗场,会把统计搅浑(实测 ep010 成片混入金色大字后 hue 跳到 62°)。
    //    🔴 存量口径与台账同款:ep ≥ COLOR_BASELINE.epoch_ep 阻塞,老集只提醒(已出片,不回改)。
    const colorRows = selectedPlan.sources.map((file) => {
      const m = measureColor(file);
      if (!m) errors.push(`素材色域无法测量: ${path.basename(file)}`);
      return m ? { name: path.basename(file), ...m } : null;
    });
    for (const file of selectedPlan.selectedImages) {
      const image = probe(file);
      if (!image.width || !image.height) errors.push(`静图无法解码: ${path.basename(file)}`);
      else if (Math.max(w / image.width, (w * 4 / 3) / image.height) > 1.05) {
        warnings.push(`静图 ${path.basename(file)} 裁切后需要放大，请检查清晰度`);
      }
    }
    const colorBaseline = resolveColorBaseline(episode);
    const colorAudit = auditColorPalette({ measurements: colorRows, baseline: colorBaseline });
    const colorBlocking = (() => { const n = epNum(stem); return Number.isFinite(n) && n >= colorBaseline.epoch_ep; })();
    log.info(`色域体检 ${colorAudit.summary}(素材层 · 基线生效自 ep${colorBaseline.epoch_ep})`);
    for (const e of colorAudit.errors) (colorBlocking ? errors : warnings).push(`${e}(ep < ${colorBaseline.epoch_ep} 存量,只提醒)`);
    for (const w of colorAudit.warnings) warnings.push(w);

    // C6 素材闸 —— 2026-10-26 对标账号A对照收尾(对照方案 §5-C)。生效条件:本集显式声明
    //    color_window(对标账号A对齐集);存量集不声明,不受影响。C6a 绿系占比 / C6b 人物素材。
    if (episode.visual?.color_window) {
      const green = greenShareVerdict(colorRows);
      // 2026-11-04 用户裁决：绿不是硬指标，账号视觉以“干净治愈”为准；绿系占比只记录。
      log.info(`C6a 素材绿系占比 ${(green.share * 100).toFixed(0)}%(${green.green.length}/${green.total},`
        + `带 ${green.band[0]}~${green.band[1]}°) —— 仅统计；绿不是硬指标，按干净治愈人工验收`);
      if (!green.ok) {
        warnings.push(`C6a 绿系素材占比 ${(green.share * 100).toFixed(0)}% < 50%(带 ${green.band[0]}~${green.band[1]}°)`
          + ' —— 仅提醒：绿色不是硬指标，按“干净治愈”人工验收');
      }
      const people = peopleIndex();
      const minPeople = resolveMinPeople(episode);
      if (!people.size) {
        warnings.push('C6b 池级人物标注缺失(assets/pool/*/PEOPLE.json)'
          + ' —— 仅提醒；人物配额是参考值，不强制');
      } else {
        const peopleFiles = selectedPlan.sources.filter((f) => (people.get(path.basename(f)) || 0) >= 1);
        log.info(`C6b 人物素材 ${peopleFiles.length}/${selectedPlan.sources.length}(参考 ≥${minPeople};对标账号A过半帧位有人物)`);
        if (peopleFiles.length < minPeople) {
          warnings.push(`C6b 人物素材 ${peopleFiles.length} 张 < ${minPeople} 张(对标账号A 85%+ 背影侧影)`
            + ' —— 仅提醒；人物配额参考，不强制');
        }
      }
    }

    // ⑤c 母题包(2026-10-09 补)—— style-pack 第 2 层此前是**纯文档**,代码对它的引用全是注释,
    //    所以"这一集按哪个包选的片"机器答不了,包与账号色域基线冲突也没人在出片前说。
    //    名字写错 = 阻塞(等于口径从没生效);包与基线冲突 = 提醒(拦颜色的是 ⑤b,不是这条)。
    const packAudit = auditMotifPack(episode.visual?.motif_pack);
    log.info(`母题包 ${packAudit.summary}(style-pack 第 2 层 · 口径 MOTIF_PACKS)`);
    for (const e of packAudit.errors) errors.push(e);
    for (const w of packAudit.warnings) warnings.push(w);
  }

  // ⑤ 发布封面(2026-10-09 补)—— 此前 check 对封面**零判据**,封面做没做全凭"记得"。
  //    判据 = 横竖两张都在 + 过 cover.mjs 的体检(尺寸/亮度/反差),口径与 `glm cover` 同一份。
  //    缺或不合格都只告警:历史集(ep001~010)本就没封面,升成阻塞会把回看老集全判红。
  for (const { spec, file } of coverPaths(path.join(root, 'renders'))) {
    const a = auditCover(file);
    for (const warning of a.warnings || []) warnings.push(`封面提醒:${warning}`);
    if (a.ok) {
      log.info(`封面 ${spec.name} ${spec.ratio} · 亮度 ${(a.meanY * 100).toFixed(0)}% · 反差 ${a.rangeY}`);
    } else if (!fs.existsSync(file)) {
      warnings.push(`缺 ${spec.name} 封面(${path.relative(root, file)}) —— 跑 glm cover，先从当前预览生成候选并选帧`);
    } else {
      warnings.push(`${spec.name} 封面不合格:${a.reasons.join(';')}`);
    }
  }

  // 封面钩子文案行长与排版检查
  const coverHook = String(episode.cover?.hook || episode.cover_hook || '').trim();
  if (coverHook) {
    warnings.push(`检测到封面配置了 cover.hook「${coverHook}」—— 对标账号实测 56/57 条封面保持画面纯净留白，无居中大字；若非特定营销测试，建议清空 cover.hook 保持封面纯净治愈质感`);
    const lines = coverHook.split(/\\N|\r?\n/);
    for (const line of lines) {
      const cleanLine = line.trim();
      if (cleanLine.length > 14) {
        warnings.push(`封面钩子文案单行「${cleanLine}」长达 ${cleanLine.length} 字(建议 ≤14 字/行) —— 720 宽画布下 50px 字号易贴边或被截断，建议显式加换行(\\N)或缩减`);
      }
    }
  }

  errors.push(...coverSelectionErrors(root, episode, episode.publish?.cover_frames, info.duration));

  // C2 封面取帧一致性 —— 2026-10-26 对标账号A对照收尾(对照方案 §5-C)。封面必须真是
  //    「当前母带 @manifest.at」的那一帧:证据链(源/配置指纹)不一致或重抽像素差 >8/255 都阻塞。
  //    生效集:ep ≥ 33(对标账号A对齐起);缺封面维持历史口径只提醒(老集不回改)。
  if (Number.isFinite(epN) && epN >= 33) {
    for (const { spec, file } of coverPaths(path.join(root, 'renders'))) {
      if (!fs.existsSync(file)) continue; // 缺失由上面的封面判据提醒,不在这里重复
      const manifest = readArtifactRecord(coverManifestPath(file));
      if (!manifest) {
        errors.push(`C2 ${spec.name} 封面缺版本记录(cover_manifest.json) —— 重新 glm cover`);
        continue;
      }
      const evidence = frameCoverEvidenceErrors(manifest);
      if (evidence.length) {
        errors.push(`C2 ${spec.name} 封面与当前母带不一致: ${evidence.join(';')} —— 重新 glm cover`);
        continue;
      }
      const pixel = coverFramePixelDiff(manifest);
      for (const e of pixel.errors) errors.push(`C2 ${e}`);
      if (!pixel.errors.length && pixel.diffs.length) {
        log.info(`C2 ${spec.name} 封面重抽比对一致(最大差 ${pixel.maxDiff.toFixed(1)}/255,阈值 8)`);
      }
    }
  }

  for (const warn of warnings) log.warn(warn);
  for (const err of errors) log.err(err);
  if (errors.length) {
    log.err(`机检未通过(${errors.length} 项阻塞)`);
    return 1;
  }
  if (isPreview) {
    if (previewBuildVersion(root) !== buildVersion) throw new CommandError('机检期间预览发生变化，请重新 check');
    writeArtifactRecord(previewRecordPath(root, 'check'),
      { schema_version: 1, version: buildVersion, result: 'pass' });
  }
  log.ok(`机检通过${warnings.length ? `(${warnings.length} 项非阻塞提醒)` : ''}`);
  log.info('机器检查不能替代人工完整观看:请确认开场五段（钩子→报名→快闪→墨+书名字→书名卡）、动效是否"看不出在动"、字幕是否碰边。');
  return 0;
}

// ================================================================ cover

/**
 * 封面入口：当前视频选帧为新集默认，其他版式仅显式或存量兼容使用。
 * 出图要对每张封面跑 ffmpeg（烧字 + 合成），且常与 assemble 串在同一条命令链里，
 * 所以同样纳入重活锁 —— `--check` 只读已有图，也一并串行（判据本身很轻，不差这点等待）。
 */
export function cmdCover(root, args, log) {
  return withRenderLock({ label: 'cover', root, log }, () => coverImpl(root, args, log));
}

function coverImpl(root, args, log) {
  const episode = ctx(root);
  const outDir = args.flags.out ? path.resolve(root, String(args.flags.out)) : path.join(root, 'renders');
  const suffix = args.flags.suffix ? String(args.flags.suffix) : '';
  // 存量分集没有新字段时保留旧模式；新建分集由默认配置明确选择video-frame。
  const style = String(args.flags.style || episode.publish?.cover_style || 'book');
  if (!COVER_STYLES.includes(style)) throw new CommandError(`未知封面版式:${style}`);

  // --check:只体检已出的封面,不出图(换底图后复验用)
  if (args.flags.check) {
    let bad = 0;
    for (const { spec, file } of coverPaths(outDir, suffix)) {
      const a = auditCover(file, {style});
      for (const warning of a.warnings || []) log.warn(warning);
      if (a.ok) {
        log.ok(`${path.relative(root, file)} · ${spec.ratio} · 亮度 ${(a.meanY * 100).toFixed(0)}% · 反差 ${a.rangeY}`);
      } else {
        bad += 1;
        log.err(`${path.relative(root, file)} 不合格:${a.reasons.join(';')}`);
      }
    }
    if (bad) throw new CommandError(`${bad} 张封面未过体检`, 1);
    return 0;
  }

  if (style === 'video-frame') {
    // --auto：自动挑一个"无字幕、且在书封段之后"的帧（替代人工试 6.5/9.8/51.6）
    if (args.flags.auto) {
      const stem = String(episode.episode || '').trim();
      const srcPath = args.flags.src ? path.resolve(root, String(args.flags.src)) : path.join(root, 'renders', 'preview.mp4');
      if (!fs.existsSync(srcPath)) throw new CommandError('--auto 需要 renders/preview.mp4（先跑 glm assemble）');
      const dur = probe(srcPath).duration;
      let cues = [];
      try { cues = JSON.parse(fs.readFileSync(path.join(root, 'audio', `${stem}.timing.json`), 'utf8')); } catch { /* 无时间轴就只用 floor */ }
      const presentation = introPresentation(root, episode, stem, dur);
      const t = pickCleanCoverTime({ cues, duration: dur, floor: presentation.bookCoverEnd });
      if (t === null) throw new CommandError('找不到无字幕的可用帧（字幕太密）—— 用 --candidates 人工挑');
      args.flags['at-v'] = t;
      args.flags['at-h'] = t;
      log.info(`自动选帧 ${t}s（已避开书封段 ≤${presentation.bookCoverEnd.toFixed(2)}s 与全部字幕窗口）`);
    }
    const source = args.flags.src ? String(args.flags.src) : String(episode.publish?.cover_source || '');
    if (args.flags.candidates !== undefined) {
      const times = String(args.flags.candidates).split(',').map((value)=>Number(value.trim()));
      const result = renderFrameCandidates({root,source,times});
      for (const rejected of result.rejected) log.warn(`跳过 ${rejected.at}s:${rejected.reason}`);
      for (const group of result.groups) log.info(`候选 ${group.at}s:${group.files.map((file)=>path.relative(root,file)).join(' / ')}`);
      if (result.floor?.bookCoverEnd > 0) {
        log.info(`封面只用正文素材帧:书封段 ${result.floor.flashStart.toFixed(2)}s~${result.floor.bookCoverEnd.toFixed(2)}s 已拦截，可用起点 ≥ ${result.floor.bookCoverEnd.toFixed(2)}s`);
      }
      log.ok(`候选仅写review，正式封面未改:${path.relative(root,result.outDir)}`);
      return 0;
    }
    const selections = structuredClone(episode.publish?.cover_frames || {});
    for (const [name,flag] of [['vertical','v'],['horizontal','h']]) {
      selections[name] ||= {};
      const at = args.flags[`at-${flag}`] ?? args.flags.at;
      if (at !== undefined) {
        if (typeof at==='boolean' || !String(at).trim()) throw new CommandError(`--at-${flag}需要秒数`);
        selections[name].at = Number(at);
      }
      const crop = args.flags[`crop-${flag}`];
      if (crop !== undefined) selections[name].crop = String(crop).split(',').map(Number);
    }
    const hook = args.flags.hook !== undefined ? String(args.flags.hook) : undefined;
    const results = renderCovers({style,root,src:source,selections,outDir,suffix,hook});
    for (const {file} of results) {
      const audit = auditCover(file,{style});
      if (!audit.ok) throw new CommandError(audit.reasons.join(';'));
      log.ok(`当前视频选帧:${path.relative(root,file)}`);
    }
    // 选帧写回在 renderFrameCovers 内部完成（必须先写回再算 configuration_sha256，
    // 否则清单指纹与 yaml 对不上，下一次 --check 会判自己过期）。
    const after = loadEpisode(root).publish?.cover_frames || {};
    if (after.vertical?.at !== undefined || after.horizontal?.at !== undefined) {
      log.ok(`episode.yaml 选帧：竖版 ${after.vertical?.at ?? '未设'}s / 横版 ${after.horizontal?.at ?? '未设'}s`);
    }
    log.info('查看横竖裁切后再选用；封面不增加文字或改变视频调色，发布前验证源视频和输出指纹。');
    return 0;
  }

  // 其余模式保留显式入口，选帧失败时不自动切换版式。
  const src = args.flags.src ? path.resolve(root, String(args.flags.src)) : '';
  let cover = '';
  if (style === 'book' || style === 'book-focus') {
    // 底图:--cover-src 显式给 > assets/covers/ 按书名自动定位 > 编号最大的那张
    const explicitSource = args.flags['cover-src'] || episode.publish?.cover_source;
    cover = explicitSource
      ? path.resolve(root, String(explicitSource))
      : (pickBookCover(path.join(root, 'assets', 'covers'), episode.book?.name) || '');
    if (style === 'book-focus' && !explicitSource
        && !path.basename(cover).includes(String(episode.book?.name || '\u0000'))) {
      throw new CommandError('book-focus未定位到本集书封，请通过publish.cover_source或--cover-src明确指定');
    }
    if (!cover) {
      throw new CommandError('assets/covers/ 里找不到书封 —— 先跑 scripts/fetch_covers.py 抓本集书封,'
        + '或用 --cover-src <图> 显式指定');
    }
  } else if (!src) {
    throw new CommandError('用法: glm cover [--style book|book-focus|footage] [--cover-src <书封图>] '
      + '[--src <素材.mp4>] [--at 3] [--title "《书名》"] [--author "作者"] [--suffix _v2] [--check]'
      + '\n  · book(兼容):底图 = 本集书封(assets/covers/ 自动定位),不需要 --src;'
      + '\n  · footage    :底图 = 素材抽帧,必须给 --src');
  }

  const title = args.flags.title
    ? String(args.flags.title)
    : (episode.book?.name ? `《${episode.book.name}》` : '');
  const author = args.flags.author ? String(args.flags.author) : String(episode.book?.author || '');
  const at = args.flags.at !== undefined ? Number(args.flags.at) : 3;

  if (style === 'book' || style === 'book-focus') log.info(`封面版式 ${style} · 底图 ${path.relative(root, cover)}`);
  else log.info(`封面版式 footage · 素材 ${path.relative(root, src)} @${at}s`);

  const results = renderCovers({
    style, cover, src, at, title, author, outDir, suffix,
    ...(args.flags.fontsdir ? { fontsdir: String(args.flags.fontsdir) } : {}),
  });

  let bad = 0;
  for (const r of results) {
    if (!r.ok) {
      bad += 1;
      log.err(`${path.relative(root, r.file)} 生成失败${r.error ? `:${r.error}` : ''}`);
      continue;
    }
    const a = auditCover(r.file);
    for (const warning of a.warnings || []) log.warn(warning);
    log.ok(`${path.relative(root, r.file)} · ${r.spec.ratio} · 亮度 ${(a.meanY * 100).toFixed(0)}% · 反差 ${a.rangeY}`);
    for (const why of a.reasons) { bad += 1; log.warn(why); }
  }
  if (results.length === 2 && results.every((r) => r.ok)) {
    log.info('发布接线见 autopublish/README.md：先生成 spec 并核对媒体证据；不要直接套旧 publish.cjs 命令');
  }
  if (bad) throw new CommandError(`${bad} 项封面问题(见上面的告警;换底图或提亮后重跑)`, 1);
  log.ok('横竖双封面就绪');
  if (style === 'book-focus') log.info('书封图文保留原设计，请查看横竖缩略图确认书名与裁切；像素检查不代替人工可读性验收。');
  return 0;
}

// ================================================================ feedback
//
// 复盘产物分两种来源,不能互相覆盖:
//   GENERATED_MARK —— 本命令生成的那份的指纹。人工写的 FEEDBACK.md 没这个标记,
//   命令就不写它,改落 review/FEEDBACK.auto.md(ep007 那份手写的 DOU+ 四项诊断是决策证据,删了就没了)。
const GENERATED_MARK = '<!-- generated-by: glm feedback(人工复盘请勿删此行,否则本命令会改写到 FEEDBACK.auto.md) -->';

// 纪律(写进产物里,不靠 Agent 记得):
//   - 不从"渲染成功"推断表现
//   - 新号 7~15 天数据弱:先复盘选题与文案,再谈换赛道
//   - 判据口径随 publish.platform 切(见 lib/metric-profiles.mjs),不写死某一个平台的
//   - 不凭一条样本冻结频道模板
export function cmdFeedback(root, args, log) {
  const episode = ctx(root);
  const state = readJson(path.join(root, 'PROJECT_STATE.json'), {});
  const history = (state.stage_history || [])
    .slice()
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));

  // 阶段间隔含等待时间,不等于纯工时 —— 只作节奏参考,真实工时由 --hours 提供
  // 历史项是阶段状态事件，返工会为下游追加撤销记录，不能据此推断阶段跳转。
  const events = history.map((entry, index) => {
    const prev = index ? Date.parse(history[index - 1].at) : Date.parse(entry.at);
    const cur = Date.parse(entry.at);
    return { ...entry, minutes: Number.isFinite(cur - prev) && cur >= prev
      ? Number(((cur - prev) / 60000).toFixed(1)) : 0 };
  });

  const stem = epStem(episode);
  const images = listImages(path.join(root, 'visual', 'images'));
  const clipsDir = path.join(root, 'visual', 'clips');
  const clipCount = fs.existsSync(clipsDir) ? fs.readdirSync(clipsDir).filter((file) => /\.(mp4|mov)$/i.test(file)).length : 0;
  const inventory = [
    ['SCRIPT.md', fs.existsSync(path.join(root, 'SCRIPT.md'))],
    [`audio/${stem}.mp3`, fs.existsSync(path.join(root, 'audio', `${stem}.mp3`))],
    [`audio/${stem}.timing.json`, fs.existsSync(path.join(root, 'audio', `${stem}.timing.json`))],
    [`subtitles/${stem}.ass`, fs.existsSync(path.join(root, 'subtitles', `${stem}.ass`))],
    [clipCount ? `visual/clips(${clipCount} 段)` : `visual/images(${images.length} 张)`, clipCount > 0 || images.length > 0],
    ['renders/preview.mp4', fs.existsSync(path.join(root, 'renders', 'preview.mp4'))],
    [`renders/${stem}.mp4`, fs.existsSync(path.join(root, 'renders', `${stem}.mp4`))],
  ];

  const cached = new Cache(root).list();

  // 口径随平台切。平台从 episode.yaml 的 publish.platform 读,--platform 可临时覆盖。
  const platformId = args.flags.platform || episode.publish?.platform || '';
  if (!episode.publish?.platform) {
    log.warn('episode.yaml 没有 publish.platform —— 按抖音口径复盘。多平台发布时必须显式配上。');
  }
  let profile;
  try {
    profile = platformProfile(platformId);
  } catch (e) {
    throw new CommandError(e.message);
  }

  let metrics = null;
  if (args.flags['metrics-file']) {
    metrics = readJson(path.resolve(root, String(args.flags['metrics-file'])), null);
    if (!metrics) log.warn(`读不到平台数据文件:${args.flags['metrics-file']}`);
  } else if (args.flags.metrics) {
    metrics = {};
    for (const pair of String(args.flags.metrics).split(',')) {
      const [k, v] = pair.split('=');
      if (k && v !== undefined) metrics[k.trim()] = Number(v);
    }
  }

  const playCount = metrics && Number.isFinite(Number(metrics.play)) ? Number(metrics.play) : null;
  const verdict = assess(metrics, profile);
  const pctv = (v) => (v === null || v === undefined ? '—' : `${v.toFixed(2)}%`);
  const ratv = (v) => (v === null || v === undefined ? '—' : v.toFixed(3));
  const fmtv = (r) => (r.kind === 'structure' ? ratv(r.value) : pctv(r.value));

  const lines = [
    GENERATED_MARK,
    `# FEEDBACK — ${episode.title || stem}`,
    '',
    `- 记录时间:${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
    `- 集号:${stem} · 目标 ${episode.duration_s}s · ${episode.wpm} 字/分`,
    '',
    '## 1. 制作事实(自动采集)',
    '',
    '### 产物清点',
    '',
    '| 产物 | 状态 |',
    '|---|---|',
    ...inventory.map(([name, exists]) => `| \`${name}\` | ${exists ? '✅' : '⬜ 缺失'} |`),
    '',
    `- 缓存台账:${cached.length} 条(命中即跳过重合成,见 \`.cache/manifest.json\`)`,
    '',
    '### 阶段记录',
    '',
    '| 阶段 | 记录状态 | 距上次记录(分钟) | 备注 |',
    '|---|---|---|---|',
    ...events.map((event) => `| ${event.stage} | ${event.status} | ${event.minutes} | ${event.note || ''} |`),
    '',
    '> ⚠️ 间隔含等待时间,只反映节奏,**不等于纯工时**。',
    '',
    '### 真实工时与人工干预',
    '',
    `- 实际制作工时:${args.flags.hours ? `${args.flags.hours} 小时` : '⬜ 未填(用 --hours 提供)'}`,
    `- 人工干预点:${args.flags.interventions ? `${args.flags.interventions} 次` : '⬜ 未填(用 --interventions 提供)'}`,
    args.flags.note ? `- 备注:${args.flags.note}` : '',
    '',
    `## 2. 平台数据(口径:${profile.label})`,
    '',
  ].filter((l) => l !== '');

  if (metrics) {
    // 子章节号按实际渲染的数量走:小红书的 aux 为空,不能让编号跳号
    let sec = 0;
    const sub = (t) => `### 2.${++sec} ${t}`;
    lines.push(
      `> ⚠️ 两种分母别混:**率 = X / 播放**(平台算法权重用的口径);**结构比 = X / 点赞**`,
      '> (对标拆解得到的互动形态,服务写作规则)。**核心指标只认标 ⭐ 的那一项。**',
      '',
      `- 原始计数:播放 ${playCount ?? '—'} · 点赞 ${metrics.digg ?? '—'} · 评论 ${metrics.comment ?? '—'} · `
        + `收藏 ${metrics.collect ?? '—'} · 转发 ${metrics.share ?? '—'} · 涨粉 ${metrics.follow ?? '—'}`,
      '',
      sub(`率(/播放)—— 按${profile.label}权重从高到低排`),
      '',
      '| 优先级 | 指标 | 值 | 判定 | 备注 |',
      '|---|---|---|---|---|',
      ...verdict.rates.map((r, i) => `| ${r.key === profile.core ? `${i + 1} ⭐` : i + 1} | ${r.label} | ${pctv(r.value)} | ${r.mark} ${r.verdict} | ${r.note || ''} |`),
      '',
    );
    if (verdict.aux.length) {
      lines.push(
        sub('辅助判据(不在权重表里)'),
        '',
        '| 指标 | 值 | 判定 | 备注 |',
        '|---|---|---|---|',
        ...verdict.aux.map((r) => `| ${r.label} | ${pctv(r.value)} | ${r.mark} ${r.verdict} | ${r.note || ''} |`),
        '',
      );
    }
    const structJudged = verdict.structure.some((r) => r.pass !== null && r.pass !== undefined);
    lines.push(
      sub(`互动结构(/点赞)—— ${profile.key === 'douyin' ? '内容结构参考,不是算法权重' : '本平台主判据'}`),
      '',
      structJudged ? '| 指标 | 值 | 对标 | 判定 |' : '| 指标 | 值 | 对标 |',
      structJudged ? '|---|---|---|---|' : '|---|---|---|',
      ...verdict.structure.map((r) => {
        const base = `| ${r.label}${r.key === profile.core ? ' ⭐' : ''} | ${ratv(r.value)} | ${r.benchmark ?? '—'}`;
        return structJudged ? `${base} | ${r.mark} ${r.verdict} |` : `${base} |`;
      }),
      '',
      `> ${profile.structure_note}`,
      '',
      sub('复盘结论'),
      '',
      verdict.core
        ? `- **核心指标 = ${verdict.core.label} ${fmtv(verdict.core)}**(${verdict.core.mark} ${verdict.core.verdict})`
        : '- ⚠️ 口径表没标核心指标(改 metric-profiles.mjs 补 `core`)',
    );
    if (verdict.coldStart) {
      lines.push(
        '',
        `> 播放 ${playCount} 还在**冷启动**区间(< ${profile.cold_start_plays}):上表判定全部**先不下结论**,`,
        '> 也先别改形态。',
      );
    } else if (verdict.failing.length || verdict.failingAux.length || verdict.failingStructure.length) {
      lines.push(...[
        verdict.failing.length
          ? `- 率表未达标 ${verdict.failing.length} 项(按权重从高到低):${verdict.failing.map((r) => r.label).join('、')}`
          : '- 率表全部达标。',
        verdict.failingStructure.length
          ? `- 结构表未达标:${verdict.failingStructure.map((r) => `${r.label} ${ratv(r.value)}`).join('、')}`
          : '',
        verdict.failingAux.length
          ? `- 辅助判据未达标:${verdict.failingAux.map((r) => r.label).join('、')}`
          : '',
        profile.key === 'douyin'
          ? '- **优先修率表里最靠前的那一项** —— 权重低的达标了也不涨推荐位,别从列表末尾动手。'
          : '- **优先修标 ⭐ 的那一项** —— 它才是本平台算法看重的动作。',
      ].filter((l) => l !== ''));
    } else {
      lines.push('- 上表没有未达标项。');
    }
    lines.push('', `> ${profile.review_note}`, '');
  } else {
    lines.push(
      `⬜ 未提供平台数据。拿到后重跑 \`glm feedback --metrics "play=..,collect=..,comment=..,digg=..,share=..,completion=..,bounce_2s=.."\`。`,
      '',
      `> 口径按 **${profile.label}** 判(取自 episode.yaml 的 publish.platform)。`,
      '',
    );
  }

  lines.push(
    '## 3. 下一集最小改动',
    '',
    '> 留空待填。**只写一条最小改动** —— 一次改五件事就分不清是哪条起了作用。',
    '',
    '- [ ] (待填)',
    '',
    '## 4. 沉淀纪律(每次复盘都要过一遍)',
    '',
    '- **不从"渲染成功"推断表现**:出片顺利 ≠ 数据好。',
    '- **新号 7~15 天数据弱**:先复盘选题与文案,再谈换赛道或改形态。',
    '- **不凭一条样本冻结频道模板**:3~5 篇稳定过审后,才提议提炼项目级默认值。',
    '- 措辞类真实修正沉淀进频道画像;平台数据只进本文档证据区,不当文风结论。',
    '',
  );

  const out = ensure(path.join(root, 'review', 'FEEDBACK.md'));
  // 没有生成标记 = 人工写的复盘,本命令不许覆盖它(见文件头 GENERATED_MARK 注释)。
  let target = out;
  if (fs.existsSync(out) && !fs.readFileSync(out, 'utf8').includes(GENERATED_MARK)) {
    target = path.join(root, 'review', 'FEEDBACK.auto.md');
    log.warn(`review/FEEDBACK.md 是人工写的文档 —— 不覆盖,本次生成改落 ${path.relative(root, target)}`);
  }
  fs.writeFileSync(target, lines.join('\n'), 'utf8');
  log.ok(`复盘已写入:${path.relative(root, target)}`);
  if (!metrics) {
    log.info('还没填平台数据 —— 发布后再跑一次补齐');
  } else if (verdict.core) {
    log.info(`核心指标(${profile.label})= ${verdict.core.label} ${fmtv(verdict.core)} ${verdict.core.mark} ${verdict.core.verdict}`);
  } else {
    log.warn(`口径表没标核心指标:${profile.key}`);
  }
  return 0;
}

// ================================================================ render

/** 从已有本地缓存按质量挑选素材；新集默认由 glm visual 走夸克按需取料。 */
export function cmdPool(root, args, log) {
  const episode = ctx(root);
  const stem = epStem(episode);
  const wantImages = Boolean(args.flags.images);
  const pack = String(args.flags.pack
    || (wantImages
      ? (episode.visual?.image_pack || EPISODE_DEFAULTS.visual.image_pack)
      : (episode.visual?.motif_pack || EPISODE_DEFAULTS.visual.motif_pack))).trim();
  const plan = visualPlan(root, episode);
  if (wantImages && !['hybrid', 'static'].includes(plan.mode)) {
    throw new CommandError(`取摄影图需要 visual.mode=hybrid 或 static，当前是 ${plan.mode || '未设置'}；先改 episode.yaml`);
  }
  const defaultNeed = wantImages
    ? Number(episode.visual?.min_image_count ?? EPISODE_DEFAULTS.visual.min_image_count)
    : plan.minCount;
  const need = Number(args.flags.n ?? defaultNeed);
  if (!Number.isInteger(need) || need < 0) throw new CommandError('--n 必须是非负整数');
  const minDuration = wantImages ? 0 : Number(args.flags['min-duration'] ?? episode.visual?.min_clip_duration_s ?? 0);
  if (!wantImages && (!Number.isFinite(minDuration) || minDuration < 0)) throw new CommandError('--min-duration 必须是非负有限数字');
  const packAudit = auditMotifPack(pack);
  if (packAudit.errors.length) throw new CommandError(packAudit.errors.join('\n'));
  const targetDir = mkdirp(path.join(root, 'visual', wantImages ? 'images' : 'clips'));
  const existing = new Set(wantImages
    ? listImages(targetDir).map((file) => path.basename(file))
    : fs.readdirSync(targetDir).filter((f) => f.endsWith('.mp4')));
  const excluded = new Set([...existing, ...String(args.flags.exclude || '').split(',').map((file) => file.trim()).filter(Boolean)]);
  // --include 人审名单(2026-10-26 对标账号A对齐):联络表终审产出精确名单后,只在名单内取料 ——
  // 禁忌杂景/绿蓝配比由名单把关,色窗与人物配额仍照跑(名单是上游,判据是下游,双保险)。
  const include = args.flags.include
    ? new Set(String(args.flags.include).split(',').map((file) => file.trim()).filter(Boolean))
    : null;
  const want = Math.max(0, need - existing.size);

  if (need === 0) { log.ok(wantImages ? '本集不需要取摄影图' : '本集静图模式无需取视频'); return 0; }
  const pd = poolDir(pack);
  if (!fs.existsSync(pd)) {
    throw new CommandError(
      `素材池 ${pd} 不存在（母题包 ${pack}）—— 可运行 glm visual 从夸克取料。\n`
      + `  建池（一次性）：scripts/build_pool.sh ${pack}\n`
      + `  或临时换包：glm pool --pack <pack>（可选 ${Object.keys(MOTIF_PACKS).join(' / ')}）`);
  }
  log.info(`母题包 ${pack} · 池子 ${pd}`);
  if (!want) {
    log.ok(wantImages
      ? `visual/images/ 已有 ${existing.size} 张（≥ 本集要的 ${need}），不需要再取。`
      : `visual/clips/ 已有 ${existing.size} 段（≥ 本集要的 ${need}），不需要再取。`);
    return 0;
  }

  const ledgerPath = path.join(SKILL_DIR, LEDGER_REL);
  const before = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : '';
  // 🔴 色域窗口在**取料这一层**就把住（判据口径同 glm color / glm check，走 colorVerdict）。
  //    池级缓存 COLOR.json：色相要抽帧实测，一条 ~1s，不缓存就每集都要重扫整包。
  const { cache: colorCache } = poolColorCache(pack, (abs) => measureColor(abs));
  const colorBaseline = resolveColorBaseline(episode);
  const colorOk = (e) => colorVerdict(colorCache[e.file], colorBaseline).ok;
  const matFile = path.join(root, 'visual', 'materials.json');
  const matHues = fs.existsSync(matFile)
    ? (readJson(matFile, {}).assets || []).map((a) => a.color?.hue).filter(Number.isFinite)
    : [];
  const fixedHues = [...new Set([
    ...[...existing].map((file) => colorCache[file]?.hue),
    ...matHues,
  ])].filter(Number.isFinite);

  const hueOf = (entry) => colorCache[entry.file]?.hue;
  // C6b 人物配额(2026-10-26 对标账号A对照收尾):resolveMinPeople —— 声明 color_window 的集默认 3 张,
  // 未声明 = 0(关,存量集不受影响)。peopleIndex = 池级 PEOPLE.json(Vision 检测+人工补标)。
  const minPeople = resolveMinPeople(episode);
  const people = minPeople > 0 ? peopleIndex() : null;
  if (minPeople > 0 && !people.size) throw new CommandError(
    `visual.min_people=${minPeople} 但池级人物标注缺失(assets/pool/*/PEOPLE.json)`
    + ' —— 先跑人物标注(people.swift),或人工把人物图写进 PEOPLE.json');

  const res = pickForEpisode({
    pack, need: want, ledgerText: before, episode: stem, kind: wantImages ? 'image' : 'video', exclude: excluded, include, colorOk,
    durationOk: !wantImages && minDuration > 0 ? (entry) => {
      try { return probe(entry.abs).duration >= minDuration; } catch { return false; }
    } : undefined,
    hueOf,
    maxSpread: colorBaseline.max_spread,
    fixedHues,
    peopleOf: people ? (entry) => people.get(entry.file) : undefined,
    minPeople,
  });

  if (!wantImages && res.tooShort) log.warn(`${res.tooShort} 条素材短于 ${minDuration}s 或无法读取，已在取料前排除`);
  if (res.picked.length) {
    const hues = res.picked.map((entry) => colorCache[entry.file].hue);
    log.info(`本集素材色相跨度 ${(Math.max(...hues) - Math.min(...hues)).toFixed(1)}°(上限 ${colorBaseline.max_spread}°)`);
  }

  if (res.outOfWindow) {
    log.warn(`池子 ${pack} 里 ${res.outOfWindow} ${wantImages ? '张' : '条'}**不在账号色域窗口**（${colorBaseline.hue[0]}~${colorBaseline.hue[1]}°），已跳过 —— `
      + `越窗素材留在池子里不会自己变绿，扩池时按窗口筛`);
  }

  if (res.missingLedger.length) {
    log.warn(`池子里 ${res.missingLedger.length} ${wantImages ? '张' : '条'}没入账（${res.missingLedger.slice(0, 3).join('、')}`
      + `${res.missingLedger.length > 3 ? ' 等' : ''}）—— 取不了，先补 POOL.md`);
  }
  if (wantImages && minPeople > 0 && res.freshPeopleCount < minPeople) {
    log.warn(`新鲜人物图只有 ${res.freshPeopleCount} 张，本集 min_people=${minPeople} —— 必然复用旧图；`
      + `扩人物池或放宽 color_window（当前 ${colorBaseline.hue[0]}~${colorBaseline.hue[1]}°）`);
  }
  if (!res.picked.length) {
    throw new CommandError(`池子 ${pack} 里没有可用${wantImages ? '摄影图' : '素材'}（共 ${res.poolSize} ${wantImages ? '张' : '条'}，要么已被别的集用完，要么没账`
      + `${res.outOfWindow ? `，要么 ${res.outOfWindow} ${wantImages ? '张' : '条'}越出色域窗口` : ''}）。\n`
      + `  扩池：${wantImages ? `直接补 assets/pool/${pack}/ 与 POOL.md` : `scripts/build_pool.sh ${pack}`}　　或换包：--pack <pack>`);
  }

  const lines = [];
  let add = '';
  for (const p of res.picked) {
    const dest = path.join(targetDir, p.file);
    if (args.flags['dry-run']) {
      lines.push(`  ${p.file}${p.reusedIn ? `  ⚠ 复用自 ${p.reusedIn.join('/')}` : ''}`);
      continue;
    }
    if (!fs.existsSync(dest)) fs.copyFileSync(p.abs, dest);
    if (episode.visual?.material_source) recordCachedMaterial(root, dest, p.id, episode, wantImages ? 'image' : 'video');
    if (p.raw) add += `${relabelRow(p.raw, stem)}\n`;
    else lines.push(`  ${p.file}  ⚠ POOL.md 无此账，未记账（全局台账缺这行 → check 会阻塞）`);
  }
  if (args.flags['dry-run']) {
    log.info(`(--dry-run：不复制、不记账) 本集还缺 ${want} ${wantImages ? '张' : '条'}，将取：\n${lines.join('\n')}`);
    return 0;
  }
  // 🔴 用**追加**、不做整文件重写：整写是「读-改-写」，两集同时取素材会互相覆盖（静默丢账）。
  //    追加与 `fetch_pixabay.py` 的 `open(path,"a")` 同构，是这条链路上唯一安全的写法。
  if (add) fs.appendFileSync(ledgerPath, (before && !before.endsWith('\n') ? '\n' : '') + add);
  log.ok(`从池子 ${pack} 取 ${res.picked.length} ${wantImages ? '张摄影图 → visual/images/' : '条 → visual/clips/'}（已补全局台账 ${LEDGER_REL}）`);
  for (const l of lines) console.log(l);

  if (res.shortfall) {
    log.warn(`本集仍缺 ${res.shortfall} ${wantImages ? '张摄影图' : '段素材'}，扩池后重跑 glm pool`);
    return 4;
  }

  const reused = res.picked.filter((p) => p.reusedIn);
  if (reused.length) {
    log.warn(`${reused.length} ${wantImages ? '张' : '条'}是**别的集用过**的（${reused.map((p) => `${p.file}→${p.reusedIn.join('/')}`).join('、')}）`
      + ` —— 画面会和那几集撞；池子扩到 ≥60 ${wantImages ? '张' : '条'}/pack 就不会走到这一步`);
  }
  if (res.poolSize < 60) {
    log.warn(`池子只有 ${res.poolSize} ${wantImages ? '张' : '条'}（建议 ≥60 ${wantImages ? '张' : '条'}/pack，才够「一条素材间隔 ≥10 集」）`
      + ` —— 扩池：${wantImages ? `补 assets/pool/${pack}/` : `scripts/build_pool.sh ${pack}`}`);
  }
  return 0;
}

/** 出母片：复制预览 + 抽帧 + 全片响度实测，三处 ffmpeg，纳入重活锁。 */
export function cmdRender(root, args, log) {
  return withRenderLock({ label: 'render', root, log }, () => renderImpl(root, args, log));
}

function renderImpl(root, args, log) {
  requireGate(root, 'FINAL_RENDER');
  try {
    approvedPreviewVersion(root, readState(root));
  } catch (error) { throw new CommandError(error.message, 3); }
  const episode = ctx(root);
  const stem = epStem(episode);
  const preview = path.join(root, 'renders', 'preview.mp4');
  if (!fs.existsSync(preview)) throw new CommandError('没有预览 —— 先跑 `glm assemble`(且预览需通过 `glm check`)');
  // 出母片 = 把预览定格成交付件。输入漂移在这里也要说一声：母片一旦出完，
  // 之后再改稿/换曲，母片和预览就分叉了，而发布闸只看预览，没人会替你看这一眼。
  {
    const drift = previewInputDrift(root);
    if (drift.content.length) {
      log.warn(`本集内容在本次合成后改动过 ${drift.content.length} 项 —— 本次母片仍按当前预览字节复制；`
        + '若那些改动本该进片，请重新 assemble → check → 验收后再 render');
    }
  }

  const master = ensure(path.join(root, 'renders', `${stem}.mp4`));
  const info = probe(preview);
  if (!info.hasVideo || !info.hasAudio || info.duration <= 0) throw new CommandError('预览缺少有效的视频或音频流，不能交付');
  // 先验证再原子提交；预览与母片是同一文件时保留现有母片。
  // 2026-10-26：改用 inode 判同一文件 —— 软链下 realpath 已能对上，但硬链接 realpath 不同
  // （同一 inode 两个名字），用 realpath 会误判为「不同」而多复制一份；inode 比较两种链接都正确。
  if (!fs.existsSync(master) || !isSameFile(preview, master)) {
    const pendingMaster = path.join(root, 'renders', `${stem}.pending.mp4`);
    fs.copyFileSync(preview, pendingMaster);
    fs.renameSync(pendingMaster, master);
  }

  const framesDir = mkdirp(path.join(root, 'renders', 'frames'));
  // 先清空:文件名带秒数,重渲染时旧帧会留下来,让人误读到上一版画幅
  for (const stale of fs.readdirSync(framesDir)) fs.rmSync(path.join(framesDir, stale), { force: true });
  const at = [1, Math.round(info.duration / 2), Math.max(1, Math.round(info.duration) - 2)];
  at.forEach((sec, i) => {
    ffmpeg(['-ss', String(sec), '-i', master, '-frames:v', '1', '-q:v', '3',
      path.join(framesDir, `frame_${String(i + 1).padStart(2, '0')}_${sec}s.jpg`)]);
  });

  const loudness = measureLoudness(master);
  // 结构区块**自动生成**:此前手工往 DELIVERY.md 里补说明,下一次 render 就被覆盖掉了(2026-10-04 踩到)。
  // 结论性内容应该写 SCRIPT.md 或 review/,这里只放可复算的机器事实。
  const opening = introPresentation(root, episode, stem, info.duration);
  const dl = opening.layout;
  const dMontage = opening.active ? opening.montageS : 0;
  const dSlot = dl.slot;
  const dBlack = dl.black;
  const dCovers = dl.covers.length;
  const dFlash = dl.flashS;
  const dHold = dl.holdTarget;
  const dLead = dl.leadS;
  const dSlogan = dl.sloganS;
  const dLinger = Number(dl.cardLingerS || 0);
  const dWord = dl.wordS;
  const dFade = Math.max(0, Number(episode.visual?.intro_card_fade_s ?? EPISODE_DEFAULTS.visual.intro_card_fade_s));
  const deliveryPlan = visualPlan(root, episode, { allowFallback:Boolean(args.flags['allow-fallback']) });
  const dClips = deliveryPlan.selectedClips.length;
  const renderedSegments = readJson(path.join(root, '.cache', 'assemble', 'manifest.json'), {}).segments;
  const dBodySegs = Number.isInteger(renderedSegments) ? renderedSegments : '未记录';
  const srtFile = path.join(root, 'subtitles', `${stem}.zh.srt`);
  const dCues = fs.existsSync(srtFile)
    ? fs.readFileSync(srtFile, 'utf8').split(/\n\s*\n/).filter((s) => s.trim()).length : 0;
  const delivery = path.join(root, 'renders', 'DELIVERY.md');
  fs.writeFileSync(delivery, [
    `# 交付说明 — ${episode.title || stem}`,
    '',
    '> 本文件由 `glm render` 生成,**每次重渲染都会覆盖**。要留结论请写 `SCRIPT.md` 或 `review/`。',
    '',
    `- 母片:\`renders/${stem}.mp4\``,
    `- 时长:${info.duration.toFixed(2)}s(目标 ${episode.duration_s}s)`,
    `- 画幅:${info.width}×${info.height} · ${info.videoCodec}/${info.audioCodec}`,
    `- 响度实测:${loudness ? `${loudness.input_i} LUFS / 峰值 ${loudness.input_tp} dBTP` : '未实测'}`,
    '',
    '## 本片结构(由 episode.yaml 复算)',
    '',
    dl.inkflowMode
      ? `- 开场五段 = 钩子 0~${(Number(dl.inkflowHookCue?.end) || 0).toFixed(2)}s`
        + ` + 报名 ${dLead.toFixed(2)}~${(dLead + dSlogan).toFixed(2)}s`
        + ` + 快闪 ${dFlash.toFixed(1)}s(${dCovers} 本 · 每刀 ${dSlot.toFixed(2)}s · 无黑场)`
        + ` + 墨 ${dl.inkflowLandS.toFixed(2)}s + 书名卡 ${(dl.inkflowBookplateStart || 0).toFixed(2)}s`
        + ';底部字幕在报名段让位,水印从书名卡起'
      : (dMontage > 0.2
        ? `- 开场片头 ${dMontage.toFixed(1)}s(旁白驱动)= `
          + (dLead > 0.2 ? `铺垫 ${dLead.toFixed(1)} + ` : '')
          + `栏目卡 ${(dSlogan + dLinger).toFixed(2)}(「${dl.slogan}」+停留 ${dLinger.toFixed(2)}) + 书名开窗 ${dWord.toFixed(1)}`
          + ` + 书封快闪与识别 ${dFlash.toFixed(1)}s`
          + (dCovers > 1 ? `(${dCovers} 本 · 全屏出血硬切 · 每刀 ${dSlot.toFixed(2)}s · 黑场 ${dBlack}s · 识别段 ${dHold.toFixed(2)}s 真书封停住 + 水墨淡入 ${dFade.toFixed(2)}s)` : '')
          + ';底部字幕在报名段让位,水印从识别段起淡入'
        : '- 开场:未启用'),
    `- 素材:${deliveryPlan.mode} · 实拍 ${dClips} 段 / 静图 ${deliveryPlan.selectedImages.length} 张 · 正文 ${dBodySegs} 段 · 调色 ${episode.visual?.grade || 'none'}`,
    `- 字幕:${dCues || '?'} 句${(episode.subtitle?.bilingual ?? EPISODE_DEFAULTS.subtitle.bilingual) ? '中英双语' : '中文'} · **已自动去句读标点** · 单句上限 ${episode.subtitle?.max_chars ?? EPISODE_DEFAULTS.subtitle.max_chars} 字`,
    `- 结尾留白:\`audio.tail_s\` ${Number(episode.audio?.tail_s ?? EPISODE_DEFAULTS.audio.tail_s)}s`,
    '',
    '## 发布信息(从 SCRIPT.md 的发布信息区抄写,不要即兴改)',
    '',
    `- 文案:见 \`SCRIPT.md\`(旁白摘录,发布 spec 的 body 从这里抄,不另写)`,
    `- 标签:${buildTags(episode).join(' ')}`,
    `- 建议发布时段:视频号 ${episode.publish?.channels_window || '18:00'} / 抖音 ${episode.publish?.window || '18:00'}`,
    '',
    '## 发布前',
    '',
    '- **未获单独授权,不上传、不发布、不改频道或合集设置。**',
    '- 状态保持 `已做待验`,用户完整看过后才算 `已验收`。',
    '',
  ].join('\n'), 'utf8');

  log.ok(`母片:${path.relative(root, master)}(${info.duration.toFixed(1)}s)`);
  log.ok(`抽帧:${path.relative(root, framesDir)}(3 帧)`);
  log.ok(`交付说明:${path.relative(root, delivery)}`);
  // 交付审核页(2026-10-24 用户裁决:完整制作后自动生成交付页,集中成片/发布面/文稿/机检/BGM/素材/封面)
  const deliveryPage = writeDeliveryPage(root, {
    duration: info.duration,
    loudness: loudness ? `${loudness.input_i} LUFS / 峰值 ${loudness.input_tp} dBTP` : null,
  });
  log.ok(`交付审核页:${path.relative(root, deliveryPage)}(浏览器打开,审核勾选存本地)`);
  if (episode.publish?.cover_style==='video-frame') log.info('当前视频可用于封面候选：glm cover --candidates 6,6.5,8；人工看过后分别选横竖时间点。');
  return 0;
}


/** 交付审核页:集中成片/发布面/文稿与机检/BGM/素材/封面,供人工审核(2026-10-24 立)。 */
export function cmdDeliver(root, args, log) {
  if (!root) throw new CommandError('glm deliver 必须在项目目录内执行');
  const page = writeDeliveryPage(root, {});
  log.ok(`交付审核页:${path.relative(root, page)}`);
  log.info('机检为页面生成时实时复算;render 后再跑一次可补时长与响度实测。');
  return 0;
}

/** 夸克浏览、索引、预览和精确下载；摄影素材自动装配由 glm visual 执行。 */
export function cmdQuark(root, args, log) {
  const sub = args.positional[0] || 'list';
  if (!['list', 'index', 'search', 'preview', 'fetch'].includes(sub)) throw new CommandError(`未知的 quark 子命令: ${sub} (可选 list, index, search, preview, fetch)`);
  const target = args.positional[1];
  if (['preview', 'fetch'].includes(sub) && !target) throw new CommandError(`用法: glm quark ${sub} <FID>`);
  if (sub === 'search' && !target) throw new CommandError('用法: glm quark search <关键词>');
  const options = { ...args.flags, target,
    output: ['preview', 'fetch'].includes(sub)
      ? args.flags.o || args.flags.output || path.join(root || process.cwd(), 'review', 'materials', sub) : undefined,
    max_pages: args.flags['max-pages'], max_items: args.flags['max-items'], max_seconds: args.flags['max-seconds'] };
  try {
    const data = quarkRequest(sub, options);
    console.log(JSON.stringify(data, null, args.flags.json ? 0 : 2));
    return 0;
  } catch (error) {
    if (error instanceof MaterialError) throw new CommandError(`${error.code}: ${error.message}`);
    throw error;
  }
}

// ================================================================ caption（自动摘发布文案）

const CAPTION_PERMIT = /^(不用|不必|别再|不用再|不必再|愿你|也该|请把|把[^，。]{0,6}还)/;

/** 纯函数：从节拍里挑 2–6 句发布文案（优先发现/机制句，许可不再是必需结尾）。 */
export function pickCaption(beats = [], book = '') {
  const sentences = [];
  (Array.isArray(beats) ? beats : []).forEach((beat, bi) => {
    const text = String(beat?.text || '');
    if (/今天分享的是/.test(text)) return;             // 报名段不算
    for (const raw of text.split(/(?<=[。！？])/)) {
      const s = String(raw).trim();
      if (s.length < 8) continue;
      if (book && s.includes(book)) continue;           // 书名不进文案
      if (/[《》]/.test(s)) continue;
      sentences.push({ s, bi });
    }
  });
  if (!sentences.length) return { text: '', chars: 0, count: 0 };

  let lastIdx = -1;
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    if (CAPTION_PERMIT.test(sentences[i].s.replace(/[。！？]$/, ''))) { lastIdx = i; break; }
  }
  if (lastIdx < 0) lastIdx = sentences.length - 1;
  const last = sentences[lastIdx];

  const scored = sentences
    .map((x, i) => ({ ...x, i }))
    .filter((x) => x.i < lastIdx)
    .map((x) => ({ ...x, score: (/不是|而是|机制|原来|其实|意味着|根源|真正|需要|选择|成长|理解/.test(x.s) ? 3 : 0) + (/你|我们/.test(x.s) ? 1 : 0) + (x.s.length >= 10 && x.s.length <= 30 ? 1 : 0) }))
    .sort((a, b) => b.score - a.score);

  const chosen = [];
  let chars = last.s.length;
  for (const c of scored) {
    if (chosen.length >= 5) break;
    if (chars + c.s.length > 110) continue;
    chosen.push(c); chars += c.s.length;
  }
  chosen.sort((a, b) => a.i - b.i);
  const text = [...chosen.map((c) => c.s), last.s].join('');
  return { text, chars: text.length, count: chosen.length + 1 };
}

export function cmdCaption(root, args, log) {
  const file = path.join(root, 'SCRIPT.md');
  if (!fs.existsSync(file)) throw new CommandError('缺少 SCRIPT.md');
  const markdown = fs.readFileSync(file, 'utf8');
  const episode = loadEpisode(root);
  const book = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
  const picked = pickCaption(parseScript(markdown).beats, book);
  if (!picked.text) throw new CommandError('旁白里找不到可摘的句子（需要 73–110 字、2–6 句、末句为许可句）');
  if (args.flags['dry-run']) {
    log.info(picked.text);
    log.info(`${picked.chars} 字 · ${picked.count} 句（演练，未写入）`);
    return 0;
  }
  if (!/^- 文案:/m.test(markdown)) throw new CommandError('SCRIPT.md 里没有「- 文案:」行，先按模板补上');
  fs.writeFileSync(file, markdown.replace(/^- 文案:.*$/m, `- 文案:${picked.text}`), 'utf8');
  log.ok(`发布文案已生成：${picked.chars} 字 / ${picked.count} 句（全部摘自旁白，不含书名）`);
  return 0;
}

// ================================================================ cover-src（按书名抓高清书封）

const COVER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export async function cmdCoverSrc(root, args, log) {
  const episode = loadEpisode(root);
  const book = String(args.flags.book || episode?.book?.name || '').replace(/[《》]/g, '').trim();
  const author = String(episode?.book?.author || '').trim();
  if (!book) throw new CommandError('缺少书名：写 episode.yaml 的 book.name，或传 --book');

  const covers = await fetchDoubanCovers(book, author, log);
  if (!covers.length) throw new CommandError(`豆瓣没找到《${book}》可用的封面（可手工放进 assets/covers/ 与 assets/book/）`);

  // 两个角色分开落盘:
  //   assets/covers/<末位>_<书名>.jpg  = 平封面 → 12 本快闪(统一正面,风格要一致)
  //   assets/book/<书名>.jpg           = 立体书   → 识别段 + 栏目卡缩略图
  const coversDir = path.join(root, 'assets', 'covers');
  const bookDir = path.join(root, 'assets', 'book');
  fs.mkdirSync(coversDir, { recursive: true });
  fs.mkdirSync(bookDir, { recursive: true });

  const pick = (lo, hi) => covers.filter((c) => c.ratio >= lo && c.ratio <= hi)
    .sort((a, b) => b.width - a.width)[0] || null;
  const flat = pick(0.55, 0.85) || pick(0.4, 1.35);
  const product = pick(0.85, 1.35) || flat;

  const files = fs.readdirSync(coversDir).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort();
  const lastNum = files.length ? (Number((files[files.length - 1].match(/^(\d+)/) || [0, files.length])[1]) || files.length) : 1;
  const flatTarget = path.join(coversDir, `${String(lastNum).padStart(2, '0')}_${book}.jpg`);
  if (files.length && path.basename(flatTarget) !== files[files.length - 1]) {
    fs.rmSync(path.join(coversDir, files[files.length - 1]));
  }
  fs.writeFileSync(flatTarget, flat.buf);

  const productTarget = path.join(bookDir, `${book}.jpg`);
  fs.writeFileSync(productTarget, product.buf);

  log.ok(`平封面 → ${path.relative(root, flatTarget)}（${flat.width}×${flat.height}，快闪用）`);
  log.ok(`立体书 → ${path.relative(root, productTarget)}（${product.width}×${product.height}，识别段/卡片用）`);
  log.info(`来源：${flat.page || product.page || ''}`);
  if (flat === product) log.warn('只找到一张图，平封面与立体书暂时共用同一张（快闪风格可能不统一）');
  if (flat.width < 900) log.warn(`平封面只有 ${flat.width}px 宽，快闪放大后会虚`);
  return 0;
}

/** 豆瓣候选列表（含比例），供上面按角色挑。 */
export async function fetchDoubanCovers(book, author = '', log = { warn() {} }) {
  const res = await fetch(`https://book.douban.com/j/subject_suggest?q=${encodeURIComponent(book)}`, {
    headers: { 'User-Agent': COVER_UA },
  });
  if (!res.ok) throw new CommandError(`豆瓣搜索失败 HTTP ${res.status}`);
  const list = await res.json();
  const cands = (Array.isArray(list) ? list : []).filter((x) => x && x.pic && (!x.type || x.type === 'b'));
  cands.sort((a, b) => {
    const score = (x) => (String(x.title || '') === book ? 4 : String(x.title || '').includes(book) ? 2 : 0)
      + (author && String(x.author_name || '').includes(author.slice(0, 4)) ? 1 : 0);
    return score(b) - score(a);
  });
  const out = [];
  for (const c of cands.slice(0, 6)) {
    const raw = String(c.pic).replace('/view/subject/s/public/', '/view/subject/raw/public/');
    try {
      const r = await fetch(raw, { headers: { 'User-Agent': COVER_UA, Referer: 'https://book.douban.com/' } });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      const tmp = path.join(os.tmpdir(), `douban-${Date.now()}-${Math.random().toString(16).slice(2)}.jpg`);
      fs.writeFileSync(tmp, buf);
      const size = probe(tmp);
      fs.rmSync(tmp, { force: true });
      if (!size?.width || !size?.height) continue;
      const ratio = size.width / size.height;
      if (ratio < 0.4 || ratio > 1.35) continue;
      out.push({ buf, width: size.width, height: size.height, ratio, page: c.url });
    } catch (error) { log.warn?.(`候选封面下载失败：${error.message}`); }
  }
  return out;
}

// ================================================================ cover 自动选帧（避开字幕/书封段）

/** 纯函数：在 [floor, duration) 里找最长“无字幕”空档的中点。 */
export function pickCleanCoverTime({ cues = [], duration = 0, floor = 0, margin = 0.25 } = {}) {
  const end = Number(duration) > 0 ? Number(duration) : 0;
  if (!(end > floor)) return null;
  const busy = [];
  for (const c of cues || []) {
    const s = Math.max(0, Number(c.start) || 0) - margin;
    const e = Math.min(end, Number(c.end) || 0) + margin;
    if (e > s) busy.push([s, e]);
  }
  busy.sort((a, b) => a[0] - b[0]);
  const gaps = [];
  let cursor = Number(floor) || 0;
  for (const [s, e] of busy) {
    if (s > cursor) gaps.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  if (end > cursor) gaps.push([cursor, end]);
  const usable = gaps.filter(([s, e]) => e - s >= 0.4).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  if (!usable.length) return null;
  const [s, e] = usable[0];
  return Number((s + (e - s) / 2).toFixed(2));
}
