import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFile } from './cache.mjs';
import { loadEpisode } from './project.mjs';
import { previewBuildVersion, writeArtifactRecord, fingerprint } from './artifact-contract.mjs';
import { ffmpeg, probe, introPresentation } from './media.mjs';
import { COVER_SPECS, commitCoverPair, coverManifestPath, patchCoverFramesBlock } from './cover-output.mjs';
import { buildCoverAss, escFilterPath } from './cover.mjs';

/**
 * 渲染器指纹 = **只覆盖真正决定像素的代码**，不是整个文件。
 *
 * 2026-10-26 修正（两次）：一开始把 `cover-output.mjs` 整个算进来，结果在里面加一个
 * 「选帧写回 episode.yaml」的文本工具函数，就让 ep024/ep026–ep035 共 11 集封面同时判
 * 「渲染实现变化」；第二次改成只取两个文件，`frame-cover.mjs` 的写回逻辑又同样连坐。
 *
 * 结论：本文件里的写回、清单、候选都是**不产像素**的编排逻辑，改它们不该让旧封面失效。
 * 现在只哈希 `renderFrame()` 的函数体（裁剪/缩放/ASS 烧字）+ `cover.mjs`
 * （buildCoverAss 钩子文案）。真正调整了取帧方式时这个值才会变 —— 那才是该重出的信号。
 */
function frameRendererHash() {
  const self = path.join(path.dirname(fileURLToPath(import.meta.url)), 'frame-cover.mjs');
  const src = fs.readFileSync(self, 'utf8');
  const body = src.match(/function renderFrame\([\s\S]*?\n}\n/)?.[0] ?? '';
  const coverSrc = hashFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'cover.mjs'));
  return fingerprint([`renderFrame:${body}`, `cover.mjs:${coverSrc}`]);
}

/** 只从本集当前构建的视频选帧，不把旧预览或任意素材当作新片。 */
export function frameCoverSource(root, source = '') {
  const version = previewBuildVersion(root);
  const preview = path.join(root, 'renders', 'preview.mp4');
  const file = source ? path.resolve(root, source) : preview;
  const digest = hashFile(file);
  if (digest.startsWith('missing:') || digest !== hashFile(preview)) {
    throw new Error('选帧源必须与本集当前预览为同一视频版本；母片也须与当前预览内容一致');
  }
  const info = probe(file);
  if (!info.hasVideo || info.duration <= 0) throw new Error('选帧源没有有效视频流');
  return { file, digest, version, info };
}

/** 裁切参数使用相对源视频的坐标；等比裁切后缩放，禁止拉伸图像。 */
export function resolveFrameCrop(info, spec, crop, visual = {}) {
  let region;
  if (crop != null) {
    if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(Number.isFinite)) {
      throw new Error('crop必须为归一化[x,y,w,h]');
    }
    const [x, y, w, h] = crop;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x+w > 1.000001 || y+h > 1.000001) {
      throw new Error('crop超出源视频边界');
    }
    region = { x:x*info.width, y:y*info.height, w:w*info.width, h:h*info.height };
  } else {
    // 自动裁切先取现有成片的居中内容区，避免把上下黑边放进封面。
    const [rw, rh] = String(visual.content_ratio || '9:16').split(':').map(Number);
    if (!(rw > 0 && rh > 0)) throw new Error('content_ratio无效');
    const height = Math.min(info.height, info.width * rh/rw);
    const width = Math.min(info.width, height * rw/rh);
    region = { x:(info.width-width)/2, y:(info.height-height)/2, w:width, h:height };
    const target = spec.w/spec.h;
    if (region.w/region.h > target) {
      const w = region.h*target; region.x += (region.w-w)/2; region.w = w;
    } else {
      const h = region.w/target;
      // 当开启顶栏胶囊卡时，横版封面若纯居中会把顶栏截断(如 1920 高居中取 555px，切中 292~678px 的胶囊)；
      // 将裁切顶边向上对齐到与竖版一致的舒适顶留白(y=240左右)，使整张胶囊卡在横竖封面中均完整保留且顶间距一致。
      const bookplateOn = visual.bookplate !== false;
      const bpTop = Math.round(info.height * (240 / 1920));
      if (bookplateOn && spec.name === 'horizontal' && bpTop + h <= info.height) {
        region.y = bpTop;
      } else {
        region.y += (region.h-h)/2;
      }
      region.h = h;
    }
  }
  const even = (value) => Math.floor(value/2)*2;
  const result = { x:even(region.x), y:even(region.y), w:even(region.w), h:even(region.h) };
  if (result.w < 2 || result.h < 2 || Math.abs(result.w/result.h-spec.w/spec.h) > 0.015) {
    throw new Error(`crop比例须为${spec.ratio}，不能拉伸或静默裁掉自选区域`);
  }
  return result;
}

/** 横竖可以选不同时间点；缺少明确选帧位置时只给候选，不自动挑封面。 */
export function resolveFrameSelection(source, selections, visual) {
  return Object.fromEntries(COVER_SPECS.map((spec) => {
    const selection = selections?.[spec.name];
    if (!selection || typeof selection.at !== 'number' || !Number.isFinite(selection.at)
        || selection.at < 0 || selection.at >= source.info.duration - 0.04) {
      throw new Error(`${spec.name}需要有效选帧秒数at，先用cover --candidates生成候选`);
    }
    return [spec.name, { at:selection.at, crop:resolveFrameCrop(source.info, spec, selection.crop, visual) }];
  }));
}

function renderFrame(source, spec, selection, file, assFile = null) {
  const { x,y,w,h } = selection.crop;
  const vf = [`crop=${w}:${h}:${x}:${y}`, `scale=${spec.w}:${spec.h}`, 'setsar=1'];
  if (assFile) vf.push(`ass=${escFilterPath(assFile)}`);
  ffmpeg(['-ss',String(selection.at),'-i',source,'-frames:v','1',
    '-vf', vf.join(','), '-q:v','2',file]);
}

/** 逐字节均值差（C2 纯函数端）：两段等长 RGB24 缓冲的 |a-b| 均值,0~255。 */
export function meanAbsDiff(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || !a.length || a.length !== b.length) return null;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function rawRgb24(file) {
  const raw = `${file}.raw`;
  try {
    ffmpeg(['-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
    return fs.readFileSync(raw);
  } finally { fs.rmSync(raw, { force: true }); }
}

/**
 * C2 封面取帧像素比对（2026-10-26 对标账号A对照收尾,对照方案 §5-C,阈值 ≤8/255）。
 *
 * 证据链（frameCoverEvidenceErrors）能证明「manifest 指向当前母带」,但拦不住
 * 「jpg 被手工替换成别的图」。这里按 manifest 的 at/crop **重抽**一帧,与交付的封面 jpg
 * 逐像素求均值差:同一构建的同参数 ffmpeg 输出是确定性的,正常应 ≈0;jpg 有损压制的
 * 重抽路径与封面一致,容差 8/255 只兜编解码抖动。
 *
 * @returns {{errors: string[], diffs: Array<{name: string, diff: number}>, maxDiff: number}}
 */
export function coverFramePixelDiff(record, { tolerance = 8 } = {}) {
  const errors = [];
  const diffs = [];
  let maxDiff = 0;
  if (!record?.source || !record?.frames || typeof record.frames !== 'object') {
    return { errors: ['封面记录缺 source/frames,无法做像素比对'], diffs, maxDiff };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-diff-'));
  try {
    for (const spec of COVER_SPECS) {
      const frame = record.frames[spec.name];
      const coverFile = record.project_root
        ? path.join(record.project_root, 'renders', `cover_${spec.name}.jpg`)
        : path.join(path.dirname(record.source), `cover_${spec.name}.jpg`);
      if (!frame?.crop || !fs.existsSync(coverFile)) continue;
      const re = path.join(tmpDir, `${spec.name}.jpg`);
      try {
        renderFrame(record.source, spec, { at: frame.at, crop: frame.crop }, re);
        const diff = meanAbsDiff(rawRgb24(coverFile), rawRgb24(re));
        if (diff == null) { errors.push(`${spec.name} 封面重抽像素读不出(尺寸或编码异常)`); continue; }
        diffs.push({ name: spec.name, diff });
        maxDiff = Math.max(maxDiff, diff);
        if (diff > tolerance) errors.push(`${spec.name} 封面与母带 @${frame.at}s 重抽帧均值差 ${diff.toFixed(1)}/255(> ${tolerance}) —— 封面不是当前母带的帧,重新 glm cover`);
      } catch (error) {
        errors.push(`${spec.name} 封面重抽失败: ${error.message}`);
      }
    }
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
  return { errors, diffs, maxDiff };
}

/** 生成和验收使用最终选帧值；书名卡未完全显现时不能交付竖封面。 */
export function coverSelectionErrors(root, episode, selections, duration = Infinity) {
  const presentation = introPresentation(root, episode, String(episode?.episode || 'ep001').trim(), duration);
  const errors = [];
  for (const [name, selection] of Object.entries(selections || {})) {
    const at = selection?.at;
    if (typeof at !== 'number' || !Number.isFinite(at)) continue;
    if (presentation.hasFlash && at >= presentation.flashStart && at < presentation.flashEnd) {
      errors.push(`${name} 选帧秒数 (${at}s) 落在开场书封快闪区间 (${presentation.flashStart.toFixed(2)}s ~ ${presentation.flashEnd.toFixed(2)}s)，禁止选作本集封面`);
    }
    // 封面口径:只用正文素材帧。识别段书封停留 + 开场溶解期间画面仍是书封,横竖都不许选。
    if (presentation.bookCoverEnd > 0 && at >= presentation.flashEnd && at < presentation.bookCoverEnd) {
      errors.push(`${name} 选帧秒数 (${at}s) 落在片头书封展示段 (${presentation.flashEnd.toFixed(2)}s ~ ${presentation.bookCoverEnd.toFixed(2)}s)，封面只能用正文素材帧，请选 ${presentation.bookCoverEnd.toFixed(2)}s 之后`);
    }
    if (name === 'vertical' && episode.visual?.bookplate !== false && at < presentation.bookplateReady) {
      errors.push(`竖版封面需等待顶栏书名卡完整淡入 (${presentation.bookplateReady.toFixed(2)}s)，当前 ${at}s`);
    }
  }
  return errors;
}

/** 发布配置只影响封面版本，命令行覆盖另存于清单以便离线核验。 */
function coverConfiguration(episode) {
  return { frames: episode.publish?.cover_frames || null,
    hook: String(episode.cover?.hook ?? episode.cover_hook ?? '').trim() };
}

export function renderFrameCovers({ root, source = '', selections, outDir, suffix = '', hook }) {
  const episode = loadEpisode(root);
  const src = frameCoverSource(root, source);
  const errors = coverSelectionErrors(root, episode, selections, src.info.duration);
  if (errors.length) throw new Error(errors.join('；'));
  const frames = resolveFrameSelection(src, selections, episode.visual);
  // 选帧必须先落回 episode.yaml，再据此算 configuration_sha256。
  // 顺序反了就会出现「清单记 6.5、yaml 写 6」→ 下一次 glm cover --check 判自己过期（ep036 实案）。
  // 只在值确实变化时写，保持幂等：配置未变时不改文件、不重写清单指纹。
  const before = episode.publish?.cover_frames || {};
  const framesChanged = COVER_SPECS.some((spec) => {
    const want = frames[spec.name] || {};
    const had = before[spec.name] || {};
    return want.at !== had.at
      || JSON.stringify(want.crop ?? null) !== JSON.stringify(had.crop ?? null);
  });
  if (framesChanged) {
    const wrote = patchCoverFramesBlock(root, Object.fromEntries(
      COVER_SPECS.map((spec) => [spec.name, { at: frames[spec.name]?.at, crop: frames[spec.name]?.crop ?? null }]),
    ));
    if (wrote) {
      // 重新读一遍，让 configuration 与盘上一致
      const reloaded = loadEpisode(root);
      episode.publish = { ...(reloaded.publish || {}), cover_frames: reloaded.publish?.cover_frames };
    }
  }
  const configuration = coverConfiguration(episode);
  const coverHook = hook === undefined ? configuration.hook : String(hook).trim();
  return commitCoverPair({ outDir, suffix, style:'video-frame',
    render(spec, file) {
      let assFile = null;
      try {
        if (coverHook && spec.name === 'vertical') {
          assFile = path.join(outDir, `.frame_cover_${spec.name}.ass`);
          fs.writeFileSync(assFile, buildCoverAss(spec.w, spec.h, '', '', coverHook), 'utf8');
        }
        renderFrame(src.file, spec, frames[spec.name], file, assFile);
      } finally {
        if (assFile && fs.existsSync(assFile)) fs.rmSync(assFile, { force: true });
      }
    },
    validate(file) {
      const info = probe(file);
      if (!COVER_SPECS.some((spec) => spec.w===info.width && spec.h===info.height)) throw new Error('封面尺寸不符');
      // 拒绝黑屏与纯色帧；曝光/分位反差不强制改写视频原来的调色。
      const result = ffmpeg(['-loglevel','info','-i',file,'-vf','signalstats,metadata=print','-frames:v','1','-f','null','-']);
      const text = `${result.stdout}\n${result.stderr}`;
      const value = (key) => Number(text.match(new RegExp(`signalstats\\.${key}=([\\d.]+)`))?.[1]);
      const contrast = value('YMAX')-value('YMIN');
      if (!Number.isFinite(contrast) || contrast < 20) throw new Error('候选帧近纯色或黑屏，请另选时间点');
    },
    evidence() {
      const now = frameCoverSource(root, source);
      if (now.version!==src.version || now.digest!==src.digest) throw new Error('选帧期间视频版本已变化');
      return { schema_version:3, project_root:fs.realpathSync(root), source:path.resolve(src.file),
        source_sha256:src.digest, preview_version:src.version, frames,
        configuration_sha256:fingerprint(configuration), hook:coverHook,
        hook_override:hook === undefined ? null : coverHook, renderer_sha256:frameRendererHash() };
    },
  });
}

/** 封面可用起点:书封段(快闪+停留+开场溶解)结束之后才是正文素材帧。 */
export function coverFrameFloor(root, episode, duration = Infinity) {
  const p = introPresentation(root, episode, String(episode?.episode || 'ep001').trim(), duration);
  return { hasFlash: p.hasFlash, flashStart: p.flashStart, flashEnd: p.flashEnd,
    bookCoverEnd: p.bookCoverEnd, bookplateReady: p.bookplateReady };
}

/** 候选只写review，每组带缩略图；不会覆盖正式封面或冒记已选用。 */
export function renderFrameCandidates({ root, source = '', times }) {
  const src = frameCoverSource(root, source);
  if (!Array.isArray(times) || !times.length || times.length > 12
      || !times.every((time) => Number.isFinite(time) && time >= 0 && time < src.info.duration-0.04)) {
    throw new Error('候选需1至12个有效秒数，以逗号分隔');
  }
  const outDir = path.join(root,'review','cover-candidates',src.version.slice(0,16));
  const rejected = [];
  const episode = loadEpisode(root);
  const floor = coverFrameFloor(root, episode, src.info.duration);
  const groups = times.flatMap((at, index) => {
    const errors = coverSelectionErrors(root, episode, {vertical:{at},horizontal:{at}}, src.info.duration);
    if (errors.length) { rejected.push({ at, reason:errors.join('；') }); return []; }
    const dir = path.join(outDir,`${String(index+1).padStart(2,'0')}-${at}s`);
    let outputs;
    try { outputs = renderFrameCovers({root,source,selections:{vertical:{at},horizontal:{at}},outDir:dir}); }
    catch (error) { rejected.push({at,reason:error.message}); return []; }
    for (const {spec,file} of outputs) {
      ffmpeg(['-i',file,'-vf',`scale=${spec.name==='vertical'?'120:160':'160:120'}`,
        '-frames:v','1',path.join(dir,`thumb_${spec.name}.jpg`)]);
    }
    return [{ at, files:outputs.map(({file})=>file) }];
  });
  writeArtifactRecord(path.join(outDir,'candidates.json'), { preview_version:src.version, floor, groups, rejected });
  if (!groups.length) throw new Error('全部候选帧未通过，请另选时间点；原因见review中的candidates.json');
  return { outDir, groups, rejected, floor };
}

/** 供机检与发布入口共用的源视频版本验证。 */
export function frameCoverEvidenceErrors(record) {
  if (record?.style!=='video-frame' || record.schema_version!==3 || !record.project_root) return ['缺少选帧版本记录'];
  try {
    if (record.renderer_sha256!==frameRendererHash()) return ['封面渲染实现变化，请重新生成'];
    const source = frameCoverSource(record.project_root, record.source);
    if (source.version!==record.preview_version || source.digest!==record.source_sha256) return ['选帧源视频或构建输入已变化'];
    const episode = loadEpisode(record.project_root);
    if (fingerprint(coverConfiguration(episode))!==record.configuration_sha256) return ['选帧配置已变化，请重新生成封面'];
    const selections = Object.fromEntries(Object.entries(record.frames || {}).map(([name, value])=>[name,{at:value.at,
      crop:[value.crop.x/source.info.width,value.crop.y/source.info.height,value.crop.w/source.info.width,value.crop.h/source.info.height]}]));
    resolveFrameSelection(source,selections,{});
    const effectiveHook = record.hook_override ?? coverConfiguration(episode).hook;
    if (typeof record.hook !== 'string' || record.hook !== effectiveHook) return ['封面绘字输入记录不一致，请重新生成'];
    return coverSelectionErrors(record.project_root, episode, selections, source.info.duration);
  } catch (error) { return [error.message]; }
}
