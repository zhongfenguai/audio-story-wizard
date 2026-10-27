/**
 * 发布封面的统一入口：video-frame提取当前视频；book、book-focus和footage为显式版式。
 * 选帧保留视频原画面，仅按发布规格裁切缩放。
 */
import fs from 'node:fs';
import path from 'node:path';
import { run, EPISODE_DEFAULTS, SKIN_PRESETS } from './project.mjs';
import { ffmpegBin, probe, gradeChain, TITLE_STYLE, BOOK_CARD, ffmpeg, filterThreadArgs } from './media.mjs';
import { hashFile } from './cache.mjs';
import { readArtifactRecord } from './artifact-contract.mjs';
import { COVER_SPECS, coverPaths, coverManifestPath, commitCoverPair } from './cover-output.mjs';
export { COVER_SPECS, coverPaths } from './cover-output.mjs';
import { renderFrameCovers, frameCoverEvidenceErrors } from './frame-cover.mjs';

/** libass 找系统字体的目录(macOS)。 */
export const DEFAULT_FONTS_DIR = '/System/Library/Fonts';

/** 新集默认从当前成片选帧，配置默认值只在project.mjs维护。 */
export const COVER_STYLES = ['video-frame', 'book', 'footage', 'book-focus'];
export const DEFAULT_COVER_STYLE = EPISODE_DEFAULTS.publish.cover_style;

/** 发布封面独立构图，不复用片头卡片的主体比例。 */
export const BOOK_FOCUS_LAYOUT = {
  vertical: { maxWidth: 0.84, maxHeight: 0.90 },
  horizontal: { maxWidth: 0.90, maxHeight: 0.82 },
};

/**
 * `book` 版式在 3:4 / 4:3 画布上的**摆位**。
 * 形态类参数(卡片多大、底多糊)在 `media.BOOK_CARD`;这里只管「摆在哪」——
 * 3:4 和 4:3 的构图差得远,不能共用一组数。
 *
 * - `verticalTopRatio` 竖版卡片顶 / 画布高。**为什么不居中**:顶部要放《书名》+ 作者两行,
 *   作者行底 = `TITLE_STYLE.authorMarginRatio + authorRatio` = 0.275H;卡片居中时顶在 0.24H,
 *   会压住作者行。0.34H 让出 0.065H 间隙,卡片底 0.86H 也还剩 0.14H,上下都不空。
 * - `horizontalHeightRatio` 横版卡片高 / 画布高。横版**不压字** —— 书封自带书名,
 *   且横版是 4:3(比竖版矮),留卡片的空间更大,压字反而把主体挤小。
 */
export const COVER_CARD_PLACEMENT = {
  verticalTopRatio: 0.34,
  horizontalHeightRatio: 0.82,
};

/**
 * **`footage` 版**的封面调色 = 账号基线 grade + 再提一档亮度。
 * 🔴 **不写死 grade 名**(2026-10-09):旧版写死 `film-faded`,账号基线换成青绿后
 *    频道页封面会和视频两个色 —— 现在从 `EPISODE_DEFAULTS.visual.skin` 一路取下来,
 *    基线改一处封面自动跟(单一真相源,test_doc_sync 的 TestCoverSingleSource 盯着)。
 * 🔴 **不用** dark 系:那是给正文压暗的(saturation 0.68),封面在网格里已是最小尺寸,
 *    再压一档就看不见了。提亮这一档是"暗素材也能上网格"的唯一手段。
 * (`book` 版不吃这条 —— 书封是设计稿,过影片调色就脏了。)
 */
export const COVER_GRADE = [...gradeChain(SKIN_PRESETS[EPISODE_DEFAULTS.visual.skin].grade), 'eq=brightness=0.035'];

/**
 * 质量门槛(归一化 0~1)—— 这两条**任何一张封面**都要过。
 * 依据:对标封面实测 V 均值 A 号 0.290 / B 号 0.240;取 0.20 留余量。
 * ep010 月亮版 YAVG=0.142 → 不合格(空、暗);城市版 0.249 → 合格。
 */
export const COVER_MIN_MEAN_Y = 0.20;
/** 亮度反差(YHIGH−YLOW,0~255 计)。近纯色/全黑画面这个数极低(月亮版实测 4)。 */
export const COVER_MIN_RANGE_Y = 30;

// ---------------------------------------------------------------- ASS

export function escFilterPath(p) {
  // ffmpeg 滤镜图里 `:` 是选项分隔符,路径里的冒号必须转义
  return String(p).replace(/:/g, '\\:');
}

/**
 * 封面压字的 ASS —— 版式与 `media.mjs::buildAss` 的 T1/T2 **同源**(字号/MarginV/字体都从 TITLE_STYLE 取)。
 * 与成片的差别只有一处:封面是静态单帧,书名/作者从 0s 全程显示。
 * 可选 hook: 居中压入情绪/金句钩子大字(8~14字),拉升双列流点击率。
 */
export function buildCoverAss(w, h, title = '', author = '', hook = '') {
  const ts = Math.round(h * TITLE_STYLE.titleRatio);
  const asize = Math.round(h * TITLE_STYLE.authorRatio);
  const tm = Math.round(h * TITLE_STYLE.titleMarginRatio);
  const am = Math.round(h * TITLE_STYLE.authorMarginRatio);
  const f = TITLE_STYLE.zhFont;
  const hookSize = Math.round(h * 0.052);

  let cleanHook = String(hook || '').replace(/\r?\n/g, '\\N').trim();
  if (cleanHook && !cleanHook.includes('\\N') && cleanHook.length > 14) {
    const mid = Math.floor(cleanHook.length / 2);
    let splitIdx = -1;
    for (let offset = 0; offset <= mid - 2; offset++) {
      for (const idx of [mid + offset, mid - offset]) {
        if (/[，,；;！!？?\s]/.test(cleanHook[idx])) {
          splitIdx = idx;
          break;
        }
      }
      if (splitIdx !== -1) break;
    }
    if (splitIdx !== -1) {
      cleanHook = cleanHook.slice(0, splitIdx) + '\\N' + cleanHook.slice(splitIdx + 1);
    }
  }

  const events = [
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  if (title) events.push(`Dialogue: 0,0:00:00.00,0:00:05.00,T1,,0,0,0,,${title}`);
  if (author) events.push(`Dialogue: 0,0:00:00.00,0:00:05.00,T2,,0,0,0,,${author}`);
  if (cleanHook) events.push(`Dialogue: 0,0:00:00.00,0:00:05.00,Hook,,0,0,0,,${cleanHook}`);

  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: T1,${f},${ts},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,1,8,40,40,${tm},1`,
    `Style: T2,${f},${asize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,1,8,40,40,${am},1`,
    `Style: Hook,${f},${hookSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H90000000,-1,0,0,0,100,100,0,0,1,3,2,5,40,40,0,1`,
    '',
    '[Events]',
    ...events,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- 底图定位

/**
 * 从 `assets/covers/` 里挑出**本集书的书封**(`book` 版式的底图)。
 *
 * 约定(见 runbook §13):目录里 01~08 是固定快闪书单,**本集书是编号最大的那一张**
 * (`fetch_covers.py` 的下载命名:ep010 = `09_月亮与六便士.jpg`、ep011 = `09_人间草木.jpg`)。
 * 所以先按书名匹配(最稳),匹配不到再取排序最后一张(编号最大)。
 */
export function pickBookCover(coversDir, bookName) {
  if (!coversDir || !fs.existsSync(coversDir)) return null;
  const files = fs.readdirSync(coversDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    .sort();
  if (!files.length) return null;
  const key = String(bookName || '').replace(/[《》\s]/g, '');
  if (key) {
    const hit = files.find((f) => f.replace(/\.(jpe?g|png|webp)$/i, '').includes(key));
    if (hit) return path.join(coversDir, hit);
  }
  return path.join(coversDir, files[files.length - 1]);
}

// ---------------------------------------------------------------- 生成

/**
 * 虚化底:铺满画布 + 同一张书封的高斯模糊 + 压暗。
 * 参数**全从 `BOOK_CARD` 取**(含按画布宽换算 sigma),这里一个数都不写。
 */
function cardBackdrop(spec) {
  const sigma = Math.round(spec.w * BOOK_CARD.blurSigmaRatio);
  return [
    `scale=${spec.w}:${spec.h}:force_original_aspect_ratio=increase`,
    `crop=${spec.w}:${spec.h}`,
    `gblur=sigma=${sigma}`,
    `eq=brightness=${BOOK_CARD.dimBrightness}:saturation=${BOOK_CARD.dimSaturation}`,
    'setsar=1',
  ].join(',');
}

/**
 * `book` 版式:一张本集书封 → 横竖双封面,形态与开场快闪 / 识别段同构。
 * 竖版压字(顶部《书名》+ 作者),横版不压字(书封自带书名)。
 * @returns {Array<{spec, file, ok, style, error?}>}
 */
export function renderBookCovers({ cover, title, author = '', outDir, suffix = '', fontsdir = DEFAULT_FONTS_DIR }) {
  fs.mkdirSync(outDir, { recursive: true });
  const info = probe(cover);   // 书封多为 3:4,但不保证 —— 卡片高按实际比例算
  const results = [];
  for (const { spec, file } of coverPaths(outDir, suffix)) {
    let assfile = null;
    try {
      const bg = cardBackdrop(spec);
      let vf;
      if (spec.name === 'vertical') {
        // 卡片:固定宽(与开场同比例)、高按原书封比例;顶 0.34H,并保证不溢出画布底
        const cardW = Math.round(spec.w * BOOK_CARD.widthRatio);
        const cardH = Math.round(cardW * (info.height / info.width));
        const top = Math.min(
          Math.round(spec.h * COVER_CARD_PLACEMENT.verticalTopRatio),
          Math.max(0, spec.h - cardH - 8),
        );
        assfile = path.join(outDir, `.cover_${spec.name}.ass`);
        fs.writeFileSync(assfile, buildCoverAss(spec.w, spec.h, title, author), 'utf8');
        vf = [
          '[0:v]split=2[bgv][cdv]',
          `[bgv]${bg}[bg]`,
          `[cdv]scale=${cardW}:-1,setsar=1[cd]`,
          `[bg][cd]overlay=(W-w)/2:${top}[base]`,
          `[base]ass=${escFilterPath(assfile)}${fontsdir ? `:fontsdir=${escFilterPath(fontsdir)}` : ''}`,
        ].join(';');
      } else {
        // 横版:卡片按高定宽、正中,不压字
        const cardH = Math.round(spec.h * COVER_CARD_PLACEMENT.horizontalHeightRatio);
        vf = [
          '[0:v]split=2[bgv][cdv]',
          `[bgv]${bg}[bg]`,
          `[cdv]scale=-1:${cardH},setsar=1[cd]`,
          `[bg][cd]overlay=(W-w)/2:(H-h)/2`,
        ].join(';');
      }
      ffmpeg(['-i', cover, '-filter_complex', vf, '-frames:v', '1', '-q:v', '2', file]);
      results.push({ spec, file, style: 'book', ok: fs.existsSync(file) && fs.statSync(file).size > 1000 });
    } catch (err) {
      results.push({ spec, file, style: 'book', ok: false, error: String(err.message || err) });
    } finally {
      if (assfile) fs.rmSync(assfile, { force: true });
    }
  }
  return results;
}

/** 大书封保持完整比例，横竖两张都通过检查后才替换；失败回滚已有文件。 */
export function renderFocusCovers({ cover, outDir, suffix = '' }) {
  fs.mkdirSync(outDir, { recursive: true });
  const sourceHash = hashFile(cover);
  const source = probe(cover);
  if (!source.width || !source.height) throw new Error('本集书封缺少有效尺寸');
  return commitCoverPair({
    outDir, suffix, style: 'book-focus',
    render(spec, pending) {
      const layout = BOOK_FOCUS_LAYOUT[spec.name];
      const scale = Math.min(spec.w * layout.maxWidth / source.width,
        spec.h * layout.maxHeight / source.height);
      const width = Math.max(2, Math.round(source.width * scale / 2) * 2);
      const height = Math.max(2, Math.round(source.height * scale / 2) * 2);
      const bg = [
        `scale=${spec.w}:${spec.h}:force_original_aspect_ratio=increase`,
        `crop=${spec.w}:${spec.h}`, `gblur=sigma=${Math.round(spec.w * BOOK_CARD.blurSigmaRatio)}`, 'setsar=1',
      ].join(',');
      ffmpeg(['-i', cover, '-filter_complex', [
        '[0:v]split=2[bgi][booki]', `[bgi]${bg}[bg]`,
        `[booki]scale=${width}:${height},setsar=1[book]`,
        '[bg][book]overlay=(W-w)/2:(H-h)/2',
      ].join(';'), '-frames:v', '1', '-q:v', '2', pending]);
    },
    validate(file) {
      const audit = auditCover(file, { style: 'book-focus' });
      if (!audit.ok) throw new Error(audit.reasons.join(';'));
    },
    evidence() {
      if (hashFile(cover) !== sourceHash) throw new Error('封面生成期间源图变化，请重新执行');
      return { schema_version: 1, source: path.resolve(cover), source_sha256: sourceHash };
    },
  });
}

/**
 * `footage` 版式(旧口径,回退用):从素材抽帧 → 过封面 grade → 大书名压字。
 * @returns {Array<{spec, file, ok, style, error?}>}
 */
export function renderFootageCovers({ src, at = 3, title, author = '', outDir, suffix = '', fontsdir = DEFAULT_FONTS_DIR }) {
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  for (const { spec, file } of coverPaths(outDir, suffix)) {
    const assfile = path.join(outDir, `.cover_${spec.name}.ass`);
    fs.writeFileSync(assfile, buildCoverAss(spec.w, spec.h, title, author), 'utf8');
    const vf = [
      ...COVER_GRADE,
      spec.crop,
      'setsar=1',
      `ass=${escFilterPath(assfile)}${fontsdir ? `:fontsdir=${escFilterPath(fontsdir)}` : ''}`,
    ].join(',');
    try {
      ffmpeg(['-ss', String(at), '-i', src, '-frames:v', '1', '-vf', vf, '-q:v', '2', file]);
      results.push({ spec, file, style: 'footage', ok: fs.existsSync(file) && fs.statSync(file).size > 1000 });
    } catch (err) {
      results.push({ spec, file, style: 'footage', ok: false, error: String(err.message || err) });
    } finally {
      fs.rmSync(assfile, { force: true });
    }
  }
  return results;
}

/**
 * 按版式生成横竖封面；video-frame必须绑定当前预览版本。
 * @param {object} o
 * @param {'video-frame'|'book'|'book-focus'|'footage'} [o.style] 默认video-frame
 * @param {string} [o.cover] `book` 版底图(本集书封);不给则调用方用 `pickBookCover` 兜
 * @param {string} [o.src]   `footage` 版素材(必填)
 * @param {number} [o.at]    `footage` 版抽帧秒
 * @returns {Array<{spec, file, ok, style, error?}>}
 */
export function renderCovers({
  style = DEFAULT_COVER_STYLE, cover = '', src = '', at = 3,
  title, author = '', outDir, suffix = '', fontsdir = DEFAULT_FONTS_DIR, root, selections, hook,
}) {
  if (!COVER_STYLES.includes(style)) {
    throw new Error(`未知封面版式:${style}(可选 ${COVER_STYLES.join(' / ')})`);
  }
  if (style === 'video-frame') {
    if (!root) throw new Error('video-frame需要本集根目录以验证源视频版本');
    return renderFrameCovers({root,source:src,selections,outDir,suffix,hook});
  }
  if (style === 'book-focus') {
    if (!cover || !fs.existsSync(cover)) throw new Error('book-focus需要明确的本集书封源图');
    return renderFocusCovers({ cover, outDir, suffix });
  }
  if (style === 'book') {
    if (!cover) throw new Error('book 版式需要书封图(--cover-src,或用 assets/covers/ 自动定位)');
    if (!fs.existsSync(cover)) throw new Error(`找不到书封:${cover}`);
    const results = renderBookCovers({ cover, title, author, outDir, suffix, fontsdir });
    if (results.every((result) => result.ok)) fs.rmSync(coverManifestPath(results[0].file), { force: true });
    return results;
  }
  if (!src) throw new Error('footage 版式需要素材(--src)');
  if (!fs.existsSync(src)) throw new Error(`找不到素材:${src}`);
  const results = renderFootageCovers({ src, at, title, author, outDir, suffix, fontsdir });
  if (results.every((result) => result.ok)) fs.rmSync(coverManifestPath(results[0].file), { force: true });
  return results;
}

// ---------------------------------------------------------------- 体检

/**
 * 测一张图的**平均亮度**与**亮度反差**(归一化)。
 * 用 ffmpeg 的 signalstats —— 本机没有 ffprobe、也刻意不引 Python(PIL),
 * 一条命令同时拿到 YAVG / YHIGH / YLOW。
 */
export function measureImage(file) {
  if (!fs.existsSync(file)) return null;
  // 只解 1 帧,但 `glm cover --check` 会对每张封面各起一次进程(4 张 = 4 个),
  // 与渲染叠在一起时仍是并发面 —— 贴上限,和 media.mjs 同一口径。
  const r = run(ffmpegBin(), [
    ...filterThreadArgs(),
    '-hide_banner', '-i', file, '-vf', 'signalstats,metadata=print',
    '-frames:v', '1', '-f', 'null', '-',
  ]);
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  const get = (k) => {
    const m = text.match(new RegExp(`signalstats\\.${k}=(-?[\\d.]+)`));
    return m ? Number(m[1]) : null;
  };
  const yavg = get('YAVG');
  if (yavg === null) return null;
  const yhigh = get('YHIGH');
  const ylow = get('YLOW');
  return {
    meanY: yavg / 255,
    rangeY: (yhigh !== null && ylow !== null) ? (yhigh - ylow) : null,
    fullRangeY: get('YMAX') !== null && get('YMIN') !== null ? get('YMAX') - get('YMIN') : null,
  };
}

/**
 * 封面体检 —— `glm cover --check` 与 `glm check` 共用的判据实现。
 * 三条:① 尺寸合规格 ② 亮度够(网格里看得见)③ 有反差(不是纯色/全黑)。
 */
export function auditCover(file, options = {}) {
  if (!fs.existsSync(file)) return { ok: false, reasons: ['文件不存在'], file };
  const reasons = [];
  const warnings = [];
  const manifest = readArtifactRecord(coverManifestPath(file));
  const style = options.style || manifest?.style || 'book';
  if (options.style && manifest && manifest.style !== options.style) reasons.push('封面版式与当前配置不一致，请重新选帧或生成');
  if (style === 'video-frame' && !manifest) reasons.push('视频选帧封面缺少版本记录');
  if (manifest) {
    const outputs = coverPaths(path.dirname(file),path.basename(file).replace(/^cover_(vertical|horizontal)/,'').replace(/\.jpg$/,''));
    if (![1,2,3].includes(manifest.schema_version) || !manifest.outputs || !manifest.source
        || outputs.some(({file:output})=>!manifest.outputs[path.basename(output)])
        || hashFile(manifest.source) !== manifest.source_sha256
        || Object.entries(manifest.outputs).some(([name, hash]) => path.basename(name) !== name
          || hashFile(path.join(path.dirname(file), name)) !== hash)) {
      reasons.push('封面组或源图指纹已变化，请重新 glm cover');
    }
    if (style === 'video-frame') reasons.push(...frameCoverEvidenceErrors(manifest));
  }
  const info = probe(file);
  const spec = COVER_SPECS.find((s) => s.w === info.width && s.h === info.height);
  if (!spec) {
    reasons.push(`尺寸 ${info.width}×${info.height} 不合规格(应为 ${COVER_SPECS.map((s) => `${s.w}×${s.h}`).join(' / ')})`);
  }
  const m = measureImage(file) || { meanY: null, rangeY: null, fullRangeY: null };
  if (m.meanY === null) reasons.push('无法测量封面像素，不能验收');
  const observations = ['book-focus','video-frame'].includes(style) ? warnings : reasons;
  if (m.meanY !== null && m.meanY < COVER_MIN_MEAN_Y) {
    observations.push(`平均亮度 ${(m.meanY * 100).toFixed(0)}%(< ${(COVER_MIN_MEAN_Y * 100).toFixed(0)}%`
      + ' —— 作品网格里是最小尺寸,暗到认不出,换底图或提亮)');
  }
  if (m.rangeY !== null && m.rangeY < COVER_MIN_RANGE_Y) {
    observations.push(`亮度反差 ${m.rangeY}(< ${COVER_MIN_RANGE_Y} —— 全图统计不代表书名局部可读性)`);
  }
  if (['book-focus','video-frame'].includes(style) && (m.fullRangeY === null || m.fullRangeY < 20)) {
    reasons.push('封面像素近纯色，请检查源画面或另选时间点');
  }
  return { ok: reasons.length === 0, reasons, warnings, style, file, spec, info, ...m };
}
