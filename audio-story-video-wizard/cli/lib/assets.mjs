/**
 * 素材体检 —— `references/style-pack.md` 第 3 层「素材准入清单」里**机器能判**的那几条。
 *
 * 为什么单独一个模块：这几条以前只在文档里写"入库前逐条过"，全靠人记得过 ——
 * 结果 ep008/ep009 两集 13 段素材全是 1280×720（竖屏 3:4 内容区是从源帧**高度**取的，
 * 720p 裁完只能取中缝再放大，是调色救不了的画质天花板），而且因为入库时改了中文名、
 * 没记台账，现在连"这批是谁抓的"都查不出来。规则要活下来只能靠判据。
 *
 * 分工：第 4 条（抽帧看地域/调性）机器认不出，永远留给人。
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { COLOR_BASELINE, MOTIF_PACKS, EPISODE_DEFAULTS, loadEpisode } from './project.mjs';
import { ffmpegBin, listImages, filterThreadArgs } from './media.mjs';

/** 与 scripts/asset_ledger.py 的 MIN_HEIGHT_DEFAULT 同一个数 —— 改要两处一起改。 */
export const MIN_CLIP_HEIGHT = 1080;
/** 每集最少段数：开场吃掉 lead/slogan/(word) 几段 + 正文 body_groups ≥2。 */
export const MIN_CLIP_COUNT = 5;


/** 清点和合成共用素材选择；候选文件不能隐式改变已选模式。 */
export function visualPlan(root, episode = loadEpisode(root), { allowFallback = false } = {}) {
  const clipsDir = path.join(root, 'visual', 'clips');
  const clips = fs.existsSync(clipsDir) ? fs.readdirSync(clipsDir).filter((f) => /\.(mp4|mov|m4v|mkv|webm)$/i.test(f))
    .sort().map((f) => path.join(clipsDir, f)) : [];
  const images = listImages(path.join(root, 'visual', 'images'));
  const ai = listImages(path.join(root, 'visual', 'ai'));
  const covers = listImages(path.join(root, 'assets', 'covers'));
  const visual = episode?.visual || {};
  const errors = [];
  let mode = visual.mode;
  // 存量纯视频可直接恢复；混合目录必须明确选择，避免遗留候选吞掉正文视频。
  if (!mode) {
    if (clips.length && (images.length || ai.length)) errors.push('混合目录缺少 visual.mode，请明确选择 hybrid / video / static');
    else mode = clips.length ? 'video' : allowFallback ? 'static' : null;
  }
  if (mode && !['hybrid', 'video', 'static'].includes(mode)) errors.push(`未知 visual.mode: ${mode}`);
  if (!mode && !errors.length) errors.push('请设置 visual.mode；纯静图兜底需显式选择 static 或 --allow-fallback');
  const minCount = mode === 'hybrid' ? 1 : mode === 'static' ? 0 : Number(visual.min_clip_count ?? MIN_CLIP_COUNT);
  const minImages = Number(visual.min_image_count ?? EPISODE_DEFAULTS.visual.min_image_count);
  if (!Number.isInteger(minCount) || minCount < 0) errors.push('visual.min_clip_count 必须为非负整数');
  if (!Number.isInteger(minImages) || minImages < 1) errors.push('visual.min_image_count 必须为正整数');
  let selectedClips = [], selectedImages = [];
  if (mode === 'hybrid') {
    selectedClips = clips;
    selectedImages = images;
    if (clips.length !== 1) errors.push(`hybrid 需要恰好 1 段首镜实拍，当前 ${clips.length} 段；候选请移到 review`);
    if (images.length < minImages) errors.push(`hybrid 摄影静图不足: ${images.length}/${minImages}，放入 visual/images/`);
  } else if (mode === 'video') {
    selectedClips = clips;
    if (clips.length < Math.max(1, minCount)) errors.push(`实拍素材不足: ${clips.length}/${Math.max(1, minCount)}`);
  } else if (mode === 'static') {
    if (images.length && ai.length) errors.push('static 同时存在摄影图和 AI 图，请将未选用的一组移到 review');
    selectedImages = images.length ? images : ai;
    if (selectedImages.length < minImages) errors.push(`静图不足: ${selectedImages.length}/${minImages}`);
  }
  return { mode, clips, images, ai, covers, selectedClips, selectedImages,
    sources: [...selectedClips, ...selectedImages], minCount, minImages, errors,
    ok: errors.length === 0 && covers.length >= 2 };
}

/**
 * 台账制度建立于 **ep010**（2026-10-08）。这是「存量 / 新稿」的分界线。
 *
 * 为什么必须有个明确的锚点：老判据拿**「台账里查不查得到」**当「新素材 / 建账前存量」的证据 ——
 * 两件事被混成了一件。后果是**手工入库漏补台账的素材会被当成存量直接豁免**，
 * 而高度门槛是唯一拦得住低清素材的判据（ep008/ep009 那 13 段 720p 就是这么进来的，
 * 文档早写了「手工入库照格式补一行」，但没有任何机器强制它 → 等于没过）。
 * 现在改按集数分界：ep ≥ 10 一律必须入账；ep < 10 才是真存量（已出片、改名入库、不回改）。
 */
export const LEDGER_EPOCH_EP = 10;

/** 'ep010' → 10。解析不出来返回 NaN（调用方要显式处理，不许静默放宽）。 */
export function epNum(episode) {
  const m = /^ep(\d+)$/i.exec(String(episode || '').trim());
  return m ? Number(m[1]) : NaN;
}

export const LEDGER_REL = path.join('references', '素材台账.md');

/**
 * 台账 markdown → 结构化行。表头/分隔行/说明段都跳过。
 * 列序：| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |
 */
export function parseLedger(text) {
  const rows = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    const cells = line.slice(1).split('|').map((c) => c.trim().replace(/^`|`$/g, ''));
    if (cells.length < 7) continue;
    if (cells[0] === '文件' || /^[-: ]+$/.test(cells[0])) continue;
    const [W, H] = String(cells[2]).toLowerCase().split('x').map(Number);
    rows.push({
      file: cells[0],
      id: cells[1],
      width: W,
      height: H,
      episode: cells[6],
      link: cells[4].replace(/^`|`$/g, ''),
    });
  }
  return rows;
}

/**
 * @param {Array} clips  [{name,width,height,fps}] —— 调用方用 probe() 填
 * @param {Array} [images] [{name}] —— 本集静图；只做跨集复用体检（高度/帧率/段数判据不适用于静图）
 * @param {string} ledgerText 全局台账正文
 * @param {string} episode 本集集数（如 ep010）
 * @param {Array} sourceRecords 内容指纹已经验真的本集来源记录
 */
export function auditAssets({ clips, images = [], ledgerText = '', episode = '', minHeight = MIN_CLIP_HEIGHT, minCount = MIN_CLIP_COUNT, sourceRecords = [] }) {
  const errors = [];
  const warnings = [];
  const rows = parseLedger(ledgerText);
  const byFile = new Map();
  for (const record of sourceRecords) {
    if (!rows.some((row) => row.file === path.basename(record.file) && row.id === record.id && row.episode === episode)) {
      rows.push({ file: path.basename(record.file), id: record.id, width: record.width, height: record.height, episode });
    }
  }
  for (const r of rows) {
    if (!byFile.has(r.file)) byFile.set(r.file, []);
    byFile.get(r.file).push(r);
  }

  // 第 2 条：段数下限。非阻塞 —— assemble 那边「正文素材不够」才是硬门，
  // 这里只负责在体检阶段就把话说在前面。
  if (clips.length && clips.length < minCount) {
    warnings.push(`实拍素材只有 ${clips.length} 段，低于每集 ${minCount} 段的准入线`
      + `（style-pack 第 3 层第 2 条：开场会占用几段，正文 body_groups 还要 ≥2 段）`);
  }

  // 存量 / 新稿分界（2026-10-08 修正）—— 见 LEDGER_EPOCH_EP 的注释：
  // 老写法拿「台账里查不查得到」当存量证据，**手工漏补台账 = 自动豁免**，判据就漏了。
  const en = epNum(episode);
  const eraUnknown = !Number.isFinite(en);
  const isLegacyEra = eraUnknown || en < LEDGER_EPOCH_EP;

  // 第 1 条：高度门槛。台账里查得到的低于门槛 → 明知故犯，阻塞；
  // 建账前的老素材（ep < 10，改名入库、来源 id 已丢）已出片，不回改，只提醒。
  const belowTracked = [];
  const belowLegacy = [];
  const notLedgered = [];
  for (const c of clips) {
    const rec = byFile.get(c.name);
    if (!rec) {
      notLedgered.push(c.name);
      if (c.height && c.height < minHeight && isLegacyEra) {
        belowLegacy.push(`${c.name} ${c.width}×${c.height}`);
      }
      continue;
    }
    if (c.height && c.height < minHeight) belowTracked.push(`${c.name} ${c.width}×${c.height}`);
  }
  if (belowTracked.length) {
    errors.push(`${belowTracked.length} 段低于高度门槛 ${minHeight}px：${belowTracked.slice(0, 3).join('、')}`
      + ` —— 台账里记着来源还入库 = 明知故犯；重抓高清档或按 style-pack 换素材`);
  }
  if (belowLegacy.length) {
    warnings.push(`${belowLegacy.length} 段低于高度门槛 ${minHeight}px（${belowLegacy.slice(0, 3).join('、')}）`
      + ` —— 建账前（ep < ${LEDGER_EPOCH_EP}）的存量集，已出片不回改；新集走的是阻塞判据`);
  }

  // 第 5 条：台账跨集复用。同一个源 id 出现在别的集数 = 画面辨识度风险（warn，非阻塞）
  // 依据：官方同质化定义要「长期 + 高度重合 + 未形成独立新作品」**三要件同时成立**
  // （douyin-autopublish/合规调研-多账号与自动化.md:99-105）。我们每集不同书 / 文案 /
  // 独立叙事 ⇒ ③ 天然不成立，单条复用只影响观感。**真红线 = 两个号共用素材源**，不在本条。
  const idsOf = (items) => {
    const idHere = new Map();
    for (const item of items) {
      for (const r of byFile.get(item.name) || []) {
        if (!idHere.has(r.id)) idHere.set(r.id, []);
        idHere.get(r.id).push(r.episode || '(未填)');
      }
    }
    return idHere;
  };
  // 排除 `pool`：那是「还在池子里、没被任何集取用」的伪集数，**不算别的集**。
  //（池子素材被取用时全局台账写的是 epNNN；这条是防御 —— 防止将来把池子行并进
  //  全局台账时，把「来自池子」误报成「跨集重复」。）
  const reusedOf = (idHere) => [...idHere]
    .map(([id, eps]) => ({ id, others: [...new Set(eps.filter((e) => e && e !== episode && e !== 'pool'))] }))
    .filter((row) => row.others.length);

  const clipIds = idsOf(clips);
  for (const [id, eps] of clipIds) {
    if (eps.length > 1 && eps.every((e) => e === episode)) {
      errors.push(`台账里源 id ${id} 在本集出现 ${eps.length} 次 —— 「每个素材全片只用一次」是 2026-10-08 定的`);
    }
  }
  const reused = reusedOf(clipIds);
  if (reused.length) {
    warnings.push(`${reused.length} 段素材与其他集数重复（${reused.slice(0, 3).map((r) => `${r.id}→${r.others.join('/')}`).join('、')}）`
      + ` —— 同一条素材跨集出现会降低画面辨识度（不是合规红线）；但两个号不能共用素材源`);
  }

  // 静图跨集复用单独报（2026-11-02）：以前 auditAssets 只吃 clips，图片撞图完全静默。
  // 静图占满整屏、单张停留 5~7s，撞图比视频更显眼；连续集复用尤其伤辨识度。
  const reusedImages = reusedOf(idsOf(images));
  if (reusedImages.length) {
    const recent = reusedImages.filter((row) => row.others.some((ep) => {
      const n = epNum(ep);
      return Number.isFinite(n) && Number.isFinite(en) && n < en && en - n <= 3;
    }));
    warnings.push(`${reusedImages.length} 张摄影图与其他集数重复（${reusedImages.slice(0, 3)
      .map((r) => `${r.id}→${r.others.join('/')}`).join('、')}）`
      + ` —— 静图重复比视频更显眼；扩池或换图（不是合规红线）`);
    if (recent.length) {
      warnings.push(`其中 ${recent.length} 张在最近 3 集内刚用过（${recent.slice(0, 3)
        .map((r) => `${r.id}→${r.others.join('/')}`).join('、')}）`
        + ` —— 连续集撞图，优先换掉；glm pool 应优先取 fresh 静图`);
    }
  }
  if (notLedgered.length) {
    // 🔴 ep010 起这是**阻塞项**，不是提醒：不补台账 ≠ 少一条提示，
    // 而是让「高度门槛」和「跨集查重」两条判据同时失效 —— ep008/ep009 就是这么漏的
    // （13 段 720p + 改名入库 + 无来源 id，事后无从追责）。补一行的成本 vs 两条判据全瞎。
    const msg = `${notLedgered.length}/${clips.length} 段素材没在台账里：`
      + `${notLedgered.slice(0, 3).join('、')}${notLedgered.length > 3 ? ' 等' : ''}`
      + ` —— 手工/cp 来的照 ${LEDGER_REL} 表格补一行（源 id 必须记），`
      + `新集运行 glm visual，自动取料并登记来源`;
    if (eraUnknown) {
      warnings.push(msg + '（未传集数，按存量处理；传 episode 才会阻塞）');
    } else if (isLegacyEra) {
      warnings.push(msg + `（ep < ${LEDGER_EPOCH_EP} 是建账前的存量，只提醒、不回改）`);
    } else {
      errors.push(msg);
    }
  }

  // 第 3 条：fps 一致。23.98 素材进 30fps 成片会出重复帧。
  const fpsSeen = new Map();
  for (const c of clips) {
    if (!c.fps) continue;
    const key = c.fps.toFixed(3).replace(/\.?0+$/, '');
    fpsSeen.set(key, (fpsSeen.get(key) || 0) + 1);
  }
  if (fpsSeen.size > 1) {
    const parts = [...fpsSeen.entries()].sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f}fps×${n}`);
    warnings.push(`素材帧率不统一（${parts.join(' / ')}）—— 少数派帧率进成片会出重复帧，`
      + '入库前用 ffmpeg -i 看一下，尽量同包同源');
  }

  const hs = clips.map((c) => c.height).filter(Boolean);
  const summary = hs.length
    ? `${clips.length} 段 · 高度 ${Math.min(...hs)}~${Math.max(...hs)}`
    : `0 段`;
  return { errors, warnings, summary, clipCount: clips.length };
}

// ================================================================ 色域基线
// (2026-10-09 用户拍板「以后账号都按青绿的海做」—— 基线常量在 project.mjs::COLOR_BASELINE)

/** rgb(0~255) → hsv。h 0~360,s/v 0~1。 */
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/** 圆周距离(°):两条色相的最短夹角 —— 处理 350° 与 10° 这类跨零情况(差是 20° 不是 340°)。 */
export function hueDistance(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * 把色相说成人话 —— **只用于报错文案，不是判据**（判据阈值只有 `COLOR_BASELINE`）。
 *
 * 为什么要有它：原来文案是 `hue < 窗口下界 ? 偏暖 : 偏蓝`，跨零就胡说 ——
 * 实测 349.7° 的红滩被报成「偏蓝(丢了治愈的暖)」，100° 的草绿被报成「偏暖」。
 * 判据本身没错（照样判红），但**方向说反 = 换素材时往反方向换**，所以宁可用色名分段。
 */
const HUE_TONES = [
  [15, '红/品红'], [45, '橙'], [70, '黄'], [110, '草绿(未到青)'], [150, '绿'],
  [190, '青绿(账号窗口)'], [230, '青蓝'], [270, '蓝紫'], [330, '紫'], [360, '红/品红'],
];
export function hueTone(hue) {
  const h = ((hue % 360) + 360) % 360;
  for (const [upTo, name] of HUE_TONES) if (h < upTo) return name;
  return '红/品红';
}

function circularMean(degrees) {
  let x = 0, y = 0;
  for (const d of degrees) { x += Math.cos(d * Math.PI / 180); y += Math.sin(d * Math.PI / 180); }
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|avi|mkv)$/i;

/**
 * 抽帧测一条素材的主色相 / 明度 / 饱和 —— 色域判据的测量端。
 *
 * 为什么不用 signalstats 的 HUEAVG/HUEMED:实测(2026-10-09)**纯色能对上、实拍对不上** ——
 * 那是 YUV 色度角对 HSV 色相的非线性映射,低饱和画面直接失真(暖滩报成品红)。
 * 这里改用「降采样帧(scale 64x64)→ 逐像素 HSV → 有色像素按饱和加权取圆周均值」。
 *
 * 两条必须的剔除(都实测踩过):
 *   - 暗帧(v < value_floor):近黑像素的色相是随机数,11722 雨窗夜不剔除时 hue 在 26°~295° 乱跳;
 *   - 近灰(s < min_sat_for_hue):没色就谈不上色相;且整帧均值会把饱和洗没
 *     (青绿浪 scale=1:1 实测 s 只剩 0.08)—— 主色必须看**有色像素**的分布。
 *
 * 🔴 视频与**图片走同一个函数**(实测见 `color_gate.py`):图库 API 的缩略图就是这条视频的真实帧,
 * 用它判色相是**零下载成本**的前置判据 —— 素材 CDN 实测 ~100KB/s,一条 1080 要 1~3 分钟,
 * 下完才由 `glm check` 说"你这条 32° 偏暖"= 时间全白烧。缩略图 187KB / 2.2s。
 *
 * @returns {null | {hue, sat, value, darkRatio, frames}} 全片过暗 / 抽帧失败返回 null
 */
export function measureColor(file, { samples = 6, size = 64 } = {}) {
  if (!fs.existsSync(file)) return null;
  const isImage = IMAGE_EXT.test(file);
  const vf = isImage
    ? `scale=${size}:${size}`
    // 视频:fps=1/2 均匀铺开取 samples 帧(与 sheet 抽帧同一口径),别让 6 帧全挤在开头
    : `fps=1/2,scale=${size}:${size}`;
  // 🔴 线程上限必须贴(2026-10-26 补):这条是**解码一条完整视频**取 6 帧,
  // 池级缓存 COLOR.json 冷启动时会整包逐条扫 —— 不贴就是绕过 ffmpegThreads(),
  // 另有一集在 assemble 时两边一起抢核。
  const res = spawnSync(ffmpegBin(), [
    ...filterThreadArgs(),
    '-hide_banner', '-v', 'error', '-i', file,
    '-vf', vf,
    '-frames:v', String(samples), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { encoding: 'buffer', maxBuffer: 1 << 26 });
  const buf = res.stdout;
  const frameBytes = size * size * 3;
  if (!buf || buf.length < frameBytes) return null;

  const { value_floor: VF, min_sat_for_hue: MS } = COLOR_BASELINE;
  const frameHues = [];
  const sats = [];
  const vals = [];
  let px = 0;
  let dark = 0;
  for (let off = 0; off + frameBytes <= buf.length; off += frameBytes) {
    const weighted = [];
    for (let i = off; i < off + frameBytes; i += 3) {
      px += 1;
      const { h, s, v } = rgbToHsv(buf[i], buf[i + 1], buf[i + 2]);
      if (v < VF) { dark += 1; continue; }
      vals.push(v);
      if (s >= MS) { weighted.push([h, s]); sats.push(s); }
    }
    if (weighted.length) frameHues.push(circularMean(weighted.map(([h]) => h)));
  }
  if (!frameHues.length) return null;
  const r3 = (n) => Math.round(n * 1000) / 1000;
  return {
    hue: Math.round(circularMean(frameHues) * 10) / 10,
    sat: r3(median(sats)),
    value: r3(median(vals)),
    darkRatio: px ? r3(dark / px) : 0,
    frames: frameHues.length,
  };
}

/**
 * 单条素材（视频或缩略图）对着账号基线的判定 —— 选材端的判据口径。
 *
 * 🔴 阈值只从 COLOR_BASELINE 取，这里不写数，Python 侧也不写数（它只读 ok/reasons）。
 * 集级聚合口径在 `auditColorPalette`：那里说明白了为什么单段偏只提醒、中位数偏才升阻塞 ——
 * 账号要的是"整体一个色"，不是"每帧一个色"；本函数是**入库前的逐条门槛**，不是集级判据。
 *
 * @param {{hue,value,sat}} m —— measureColor() 的返回
 * @returns {{ok, hueOk, valueOk, satOk, reasons: string[]}}
 */
export function colorVerdict(m, baseline = COLOR_BASELINE) {
  const reasons = [];
  if (!m) return { ok: false, hueOk: false, valueOk: false, satOk: false, reasons: ['测不出色相(抽帧失败或全片过暗)'] };
  const [hLo, hHi] = baseline.hue;
  const [sLo, sHi] = baseline.sat;
  const hueOk = m.hue >= hLo && m.hue <= hHi;
  const valueOk = m.value >= baseline.min_value;
  const satOk = m.sat >= sLo && m.sat <= sHi;
  if (!hueOk) {
    // 一位小数 + 色名:取整会报出「190° 不在 150~190°」这种自相矛盾的话(实测 5331 = 190.4°),
    // 而原来的「偏暖/偏蓝」二分跨零就胡说(349.7° 红滩被报成偏蓝)—— 方向说反 = 反方向换素材。
    reasons.push(`色相 ${m.hue.toFixed(1)}°(${hueTone(m.hue)})不在账号窗口 ${hLo}~${hHi}°`);
  }
  if (!valueOk) reasons.push(`明度 ${m.value.toFixed(2)} < ${baseline.min_value} —— 暗到网格里认不出`);
  if (!satOk) {
    reasons.push(`饱和 ${m.sat.toFixed(2)} 不在 ${sLo}~${sHi}`
      + ` —— ${m.sat < sLo ? '近灰,画面没血色' : '过艳,会盖过字幕'}`);
  }
  return { ok: reasons.length === 0, hueOk, valueOk, satOk, reasons };
}

/**
 * 账号级色域基线的判据 —— style-pack 第 ① 层 1b「色域」的机器实现(此前只活在文档里)。
 *
 * 三条:
 *   ① 本集中位色相落在窗口 —— 挡「这集又跑黄了」(ep003~ep009 色相散 σ 86° 的根因)
 *   ② 中位明度 ≥ min_value —— 挡「暗到网格里认不出」(ep010 成片实测 0.196)
 *   ③ 素材间色相跨度 ≤ max_spread —— 挡「一集里混两个场」(青绿海里混进麦田金)
 * 逐段偏出窗口的列出来(那条素材就是该换的);单段点缀允许稍偏,
 * 账号要的是"整体一个色"不是"每帧一个色" —— 所以单段偏只提醒,中位数偏才升阻塞。
 *
 * @param {Array<{name, hue, value, sat, darkRatio?}>} measurements —— measureColor() 的结果带文件名
 * @returns {{errors, warnings, summary, hue, value, sat, spread, offClips}}
 *          errors 先按"新集该拦"填,由调用方按集数决定是否降级成提醒(存量口径,见 epoch_ep)
 */
export function auditColorPalette({ measurements, baseline = COLOR_BASELINE }) {
  const errors = [];
  const warnings = [];
  const rows = (measurements || []).filter(Boolean);
  if (!rows.length) {
    warnings.push('色域判据没跑成(抽帧失败或全片过暗)—— 请人工抽帧确认本集色相');
    return { errors, warnings, summary: '无数据', hue: null, value: null, sat: null, spread: null, offClips: [] };
  }
  // 🔴 集级色相聚合用**中位数**,不用圆周均值:圆周均值只在"角度都挤在一起"时才有意义,
  //    素材色相一旦散开(34°/190°/252°)它会算出品红(354°)这种谁都不是的数 ——
  //    而那恰恰是最需要判红的情况,不能用一个"看起来居中"的假数糊过去。
  //    圆周均值只保留在 measureColor 内部(同一帧内像素色相确实聚集)。
  const hue = Math.round(median(rows.map((m) => m.hue)) * 10) / 10;
  const value = Math.round(median(rows.map((m) => m.value)) * 1000) / 1000;
  const sat = Math.round(median(rows.map((m) => m.sat)) * 1000) / 1000;
  const [hLo, hHi] = baseline.hue;
  let spread = 0;
  for (const a of rows) for (const b of rows) spread = Math.max(spread, hueDistance(a.hue, b.hue));
  // 逐段偏出窗口的名单走 colorVerdict —— 窗口口径只有一处,别在这里再比一次大小
  const offClips = rows.filter((m) => !colorVerdict(m, baseline).hueOk).map((m) => `${m.name} ${Math.round(m.hue)}°`);

  if (hue < hLo || hue > hHi) {
    errors.push(`本集主色相 ${hue.toFixed(1)}°(${hueTone(hue)})不在账号窗口 ${hLo}~${hHi}°`
      + ` —— 按账号调色板更换合格素材`);
  }
  if (value < baseline.min_value) {
    errors.push(`本集明度中位 ${value.toFixed(2)}(< ${baseline.min_value})`
      + ` —— 亮一档才在网格里看得见(对标号② 0.24,ep010 实测 0.196)`);
  }
  if (sat < baseline.sat[0] || sat > baseline.sat[1]) {
    warnings.push(`本集饱和中位 ${sat.toFixed(2)} 不在 ${baseline.sat[0]}~${baseline.sat[1]}`
      + ` —— ${sat < baseline.sat[0] ? '近灰,画面会"没血色"' : '过艳,会盖过字幕'}`);
  }
  if (rows.length > 1 && spread > baseline.max_spread) {
    errors.push(`本集素材色相跨度 ${Math.round(spread)}°(> ${baseline.max_spread}°)`
      + ` —— 更换偏色候选，按本集调色板保持统一观感`);
  }
  if (offClips.length) {
    warnings.push(`${offClips.length}/${rows.length} 段素材色相偏出窗口(${offClips.slice(0, 3).join('、')})`
      + ` —— 单段点缀可接受,多段偏就该换`);
  }
  const summary = `色相 ${Math.round(hue)}°(窗口 ${hLo}~${hHi}) · 明度 ${value.toFixed(2)} · 饱和 ${sat.toFixed(2)} · 跨度 ${Math.round(spread)}°`;
  return { errors, warnings, summary, hue, value, sat, spread, offClips };
}

/**
 * C6a 绿系占比判据（2026-10-26 对标账号A对照收尾,对照方案 §5-C）。
 *
 * 对标账号A素材色谱实测：绿 63.2% / 蓝 24.6% / 金 12.3%（18 素材逐帧测色）。
 * 我们改版前 0% 绿（全部落在暖金 28–57°）。对齐后门槛 = **绿系素材 ≥50%**，
 * 色相带 [70,160]°（黄绿→深绿,HSV）与选料窗口 color_window: [70,160] 同一口径。
 * 素材级判定（每条素材的 measureColor 均值色相）,与 ⑤b 色域审计同数据源。
 */
export const GREEN_BAND = [70, 160];

/**
 * @param {Array<{name, hue}>|null} rows —— measureColor 结果带文件名
 * @param {{minShare?: number, band?: [number, number]}} o
 * @returns {{share: number, ok: boolean, band: [number, number], green: string[], total: number}}
 */
export function greenShareVerdict(rows, { minShare = 0.5, band = GREEN_BAND } = {}) {
  const list = (rows || []).filter(Boolean);
  const [lo, hi] = band;
  const green = list.filter((m) => Number.isFinite(m.hue) && m.hue >= lo && m.hue <= hi)
    .map((m) => `${m.name} ${Math.round(m.hue)}°`);
  const share = list.length ? green.length / list.length : 0;
  return { share, ok: list.length > 0 && share >= minShare, band, green, total: list.length };
}

// ================================================================ 母题包（style-pack 第 2 层）

/** 可选本地缓存分类只校验拼写，不按分类推断画面或色域。 */
export function auditMotifPack(pack, packs = MOTIF_PACKS) {
  const name = String(pack || '').trim();
  const errors = name && !packs[name] ? [`未知本地缓存分类：${name}`] : [];
  return { errors, warnings: [], summary: name ? `${name} · ${packs[name]?.label || '未知'}` : '不限制分类' };
}
