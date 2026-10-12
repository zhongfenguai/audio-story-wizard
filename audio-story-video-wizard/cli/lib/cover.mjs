/**
 * 发布封面 —— 抖音「横竖双封面」的**唯一实现**。
 *
 * 两种版式(`--style`,默认 `book`):
 *
 * ── `book`(默认,2026-10-10 用户裁决)── 真书封卡片
 *     底   = 本集书封放大铺满 + 高斯模糊 + 压暗(颜色从书封自身来)
 *     主体 = 同一张书封等比缩成卡片,居中偏下(给顶部两行字让位)
 *     顶部 = 《书名》+ 作者/著(ASS 压字,版式取 `media.TITLE_STYLE`,与成片顶栏角标同源)
 *   🔴 卡片形态与**开场快闪 / 本集书识别段同源**(`media.BOOK_CARD`)——
 *     封面和片子第一眼是同一个视觉,这是选它的主要理由。
 *   🔴 底图不吃素材抽帧 ⇒「夜雨题材封面太黑」的老账自然清掉:
 *     书封是设计稿、自带亮度,ep010 那种"月亮版亮度只有 14%、城市版 25% 才勉强过线"不再复现。
 *
 * ── `footage`(2026-10-09 立的旧口径,留作回退)── 素材抽帧
 *     原素材帧 → 账号基线 grade(**比正文亮一档**) → 大书名压字。
 *     为什么当时不从成片抽帧:成片是 3:4 塞在 9:16 里,抽出来只有 720×960,
 *     而且过的是**正文调色**(可能是 `film-faded-dark`)—— ep010 实测抽帧整体近全黑,
 *     放进作品网格就是一块黑。
 *   📌 这条口径的**出处是对标**:两个对标号(A「对标账号B读书」/ B 电影感号)作品网格实测 =
 *     「实拍素材 + 居中偏上大书名 + 作者小字」,**没有一张是"书的封面图"**
 *     (铁证 `episodes/ep010/renders/cover_thumb_compare.png`)。
 *     2026-10-10 用户上传了自己手调的封面(书封卡片版)并定调「以后都按这样」——
 *     于是默认切 `book`,`footage` 降为回退。**两条口径并存是有意的**,不是没删干净:
 *     素材抽帧在"这本抓不到书封"时仍是唯一出路。
 *   ⚠️ 但"封面"这个词仍指两层,别串:
 *     ① 发布封面 = 本文这个(作品网格那张图);
 *     ② 开场快闪书封 = **视频内容**元素,用真书封(`assets/covers/*.jpg`)。
 *     2026-10-09 曾把 ② 的需求错迁到 ①,凭模糊记忆提议改书封版 —— 被驳回。
 *   ⇒ **动封面前先读对标段**(`benchmarks/` + 当日记忆 + 本文这两段历史)。
 *
 * 🔴 单一真相源(2026-10-09 定案,2026-10-10 扩到两种版式):
 *   - 文字版式 = `media.mjs::TITLE_STYLE`      (与成片顶栏角标同源)
 *   - 卡片形态 = `media.mjs::BOOK_CARD`        (与开场快闪/识别段同源)
 *   - 抽帧调色 = `media.mjs::gradeChain(账号基线 grade)` (与正文同源)
 *   本文件**只负责拼装**,一个版式常量都不自己写 —— `tests/test_doc_sync.py` 的
 *   `TestCoverSingleSource` / `TestCoverCardSingleSource` 查的就是这条。
 */
import fs from 'node:fs';
import path from 'node:path';
import { run, EPISODE_DEFAULTS, SKIN_PRESETS } from './project.mjs';
import { ffmpegBin, probe, gradeChain, TITLE_STYLE, BOOK_CARD, ffmpeg } from './media.mjs';

/** libass 找系统字体的目录(macOS)。 */
export const DEFAULT_FONTS_DIR = '/System/Library/Fonts';

/**
 * 两种发布规格 —— 抖音「横竖双封面」缺一不可(只传竖版,发文助手会一直提示缺失)。
 * `crop` 按**素材高度**定宽:竖版裁 3:4、横版裁 4:3,再缩到目标像素(`footage` 版用)。
 */
export const COVER_SPECS = [
  { name: 'vertical', w: 1080, h: 1440, ratio: '3:4', crop: 'crop=ih*3/4:ih,scale=1080:1440' },
  { name: 'horizontal', w: 1440, h: 1080, ratio: '4:3', crop: 'crop=ih*4/3:ih,scale=1440:1080' },
];

/** 版式清单 + 默认值。默认 `book` —— 2026-10-10 用户裁决「以后都按这样」。 */
export const COVER_STYLES = ['book', 'footage'];
export const DEFAULT_COVER_STYLE = 'book';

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

function escFilterPath(p) {
  // ffmpeg 滤镜图里 `:` 是选项分隔符,路径里的冒号必须转义
  return String(p).replace(/:/g, '\\:');
}

/**
 * 封面压字的 ASS —— 版式与 `media.mjs::buildAss` 的 T1/T2 **同源**(字号/MarginV/字体都从 TITLE_STYLE 取)。
 * 与成片的差别只有一处:封面是静态单帧,书名/作者从 0s 全程显示。
 */
export function buildCoverAss(w, h, title, author) {
  const ts = Math.round(h * TITLE_STYLE.titleRatio);
  const asize = Math.round(h * TITLE_STYLE.authorRatio);
  const tm = Math.round(h * TITLE_STYLE.titleMarginRatio);
  const am = Math.round(h * TITLE_STYLE.authorMarginRatio);
  const f = TITLE_STYLE.zhFont;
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
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 0,0:00:00.00,0:00:05.00,T1,,0,0,0,,${title || ''}`,
    `Dialogue: 0,0:00:00.00,0:00:05.00,T2,,0,0,0,,${author || ''}`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- 底图定位

/** 封面产出路径(固定口径,别在别处再拼一遍文件名)。 */
export function coverPaths(outDir, suffix = '') {
  return COVER_SPECS.map((s) => ({
    spec: s,
    file: path.join(outDir, `cover_${s.name}${suffix}.jpg`),
  }));
}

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
 * 一次出**横竖双封面** —— 按 `style` 分派到上面两个实现。
 * @param {object} o
 * @param {'book'|'footage'} [o.style] 版式;默认 `book`
 * @param {string} [o.cover] `book` 版底图(本集书封);不给则调用方用 `pickBookCover` 兜
 * @param {string} [o.src]   `footage` 版素材(必填)
 * @param {number} [o.at]    `footage` 版抽帧秒
 * @returns {Array<{spec, file, ok, style, error?}>}
 */
export function renderCovers({
  style = DEFAULT_COVER_STYLE, cover = '', src = '', at = 3,
  title, author = '', outDir, suffix = '', fontsdir = DEFAULT_FONTS_DIR,
}) {
  if (!COVER_STYLES.includes(style)) {
    throw new Error(`未知封面版式:${style}(可选 ${COVER_STYLES.join(' / ')})`);
  }
  if (style === 'book') {
    if (!cover) throw new Error('book 版式需要书封图(--cover-src,或用 assets/covers/ 自动定位)');
    if (!fs.existsSync(cover)) throw new Error(`找不到书封:${cover}`);
    return renderBookCovers({ cover, title, author, outDir, suffix, fontsdir });
  }
  if (!src) throw new Error('footage 版式需要素材(--src)');
  if (!fs.existsSync(src)) throw new Error(`找不到素材:${src}`);
  return renderFootageCovers({ src, at, title, author, outDir, suffix, fontsdir });
}

// ---------------------------------------------------------------- 体检

/**
 * 测一张图的**平均亮度**与**亮度反差**(归一化)。
 * 用 ffmpeg 的 signalstats —— 本机没有 ffprobe、也刻意不引 Python(PIL),
 * 一条命令同时拿到 YAVG / YHIGH / YLOW。
 */
export function measureImage(file) {
  if (!fs.existsSync(file)) return null;
  const r = run(ffmpegBin(), [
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
  };
}

/**
 * 封面体检 —— `glm cover --check` 与 `glm check` 共用的判据实现。
 * 三条:① 尺寸合规格 ② 亮度够(网格里看得见)③ 有反差(不是纯色/全黑)。
 */
export function auditCover(file) {
  if (!fs.existsSync(file)) return { ok: false, reasons: ['文件不存在'], file };
  const reasons = [];
  const info = probe(file);
  const spec = COVER_SPECS.find((s) => s.w === info.width && s.h === info.height);
  if (!spec) {
    reasons.push(`尺寸 ${info.width}×${info.height} 不合规格(应为 ${COVER_SPECS.map((s) => `${s.w}×${s.h}`).join(' / ')})`);
  }
  const m = measureImage(file) || { meanY: null, rangeY: null };
  if (m.meanY !== null && m.meanY < COVER_MIN_MEAN_Y) {
    reasons.push(`平均亮度 ${(m.meanY * 100).toFixed(0)}%(< ${(COVER_MIN_MEAN_Y * 100).toFixed(0)}%`
      + ' —— 作品网格里是最小尺寸,暗到认不出,换底图或提亮)');
  }
  if (m.rangeY !== null && m.rangeY < COVER_MIN_RANGE_Y) {
    reasons.push(`亮度反差 ${m.rangeY}(< ${COVER_MIN_RANGE_Y} —— 画面太平/近纯色,压字后没有层次)`);
  }
  return { ok: reasons.length === 0, reasons, file, spec, info, ...m };
}
