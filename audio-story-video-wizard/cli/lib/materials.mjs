/** 摄影素材准备：夸克按需取料、质量筛选、来源证据与可恢复的候选记录。 */
import fs from 'node:fs';
import path from 'node:path';
import { run, PYTHON, SKILL_ROOT, EPISODE_DEFAULTS, resolveColorBaseline } from './project.mjs';
import { visualPlan, measureColor, colorVerdict, hueDistance, parseLedger, LEDGER_REL } from './assets.mjs';
import { probe, ffmpeg, ffmpegBin, imageMagic } from './media.mjs';
import { hashFile } from './cache.mjs';

export class MaterialError extends Error {
  constructor(message, code = 'MATERIAL') { super(message); this.code = code; }
}

/** 子进程 timeout 必须是整数；预算按秒传入时可能带小数。 */
export function requestTimeoutMs(seconds = 120) {
  const value = Number(seconds);
  return Math.max(1000, Math.ceil(((Number.isFinite(value) ? value : 120) + 100) * 1000));
}

/** 提供器只返回结构化结果；错误不转发可能含凭据的浏览器或下载原始输出。 */
export function quarkRequest(command, options = {}) {
  const args = [path.join(SKILL_ROOT, 'scripts', 'fetch_quark.py'), command];
  if (options.target) args.push(String(options.target));
  const keys = { folder: 'folder', kind: 'kind', output: 'output', config: 'config', url: 'url',
    page: 'page', size: 'size', cursor_file: 'cursor-file', max_bytes: 'max-bytes', max_pages: 'max-pages', max_items: 'max-items', max_seconds: 'max-seconds' };
  for (const [key, flag] of Object.entries(keys)) if (options[key] !== undefined && options[key] !== '') args.push(`--${flag}`, String(options[key]));
  args.push('--json');
  const result = run(PYTHON, args, { env: { GLM_FFMPEG: ffmpegBin() }, timeout: requestTimeoutMs(options.max_seconds) });
  let data;
  try { data = JSON.parse(result.stdout); } catch { throw new MaterialError('夸克提供器未返回有效结果，请检查 Python 依赖和执行环境', 'PROVIDER'); }
  if (!result.ok || !data.ok) throw new MaterialError(data.error || '夸克操作失败', data.code || 'PROVIDER');
  return data;
}

const manifestPath = (root) => path.join(root, 'visual', 'materials.json');
export function readMaterials(root) {
  const file = manifestPath(root);
  if (!fs.existsSync(file)) return { version: 1, assets: [], searches: [] };
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.version !== 1 || !Array.isArray(data.assets) || !Array.isArray(data.searches)) throw new Error();
    return data;
  } catch { throw new MaterialError('visual/materials.json 无效，保留文件并修复来源记录，不能重置为已通过', 'MANIFEST'); }
}

function writeMaterials(root, manifest) {
  const file = manifestPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(manifest, null, 2) + '\n');
  fs.renameSync(`${file}.tmp`, file);
}

/** 尺寸按实际内容区裁切计算；图片不能靠横图放大补足竖屏画质。 */
export function materialVerdict(file, kind, episode, { inspect = probe, color = measureColor } = {}) {
  const visual = episode.visual || {};
  const info = inspect(file);
  const errors = [];
  const [canvasW, canvasH] = String(visual.canvas || EPISODE_DEFAULTS.visual.canvas).split('x').map(Number);
  const [ratioW, ratioH] = String(visual.content_ratio || EPISODE_DEFAULTS.visual.content_ratio).split(':').map(Number);
  const targetH = canvasW * ratioH / ratioW;
  const cropW = Math.min(info.width, info.height * ratioW / ratioH);
  const cropH = Math.min(info.height, info.width * ratioH / ratioW);
  if (!(info.width > 0 && info.height > 0)) errors.push('无法读取真实尺寸');
  if (kind === 'image') {
    if (cropW < canvasW || cropH < targetH) errors.push(`裁切后有效尺寸不足 ${canvasW}×${Math.round(targetH)}`);
    const magic = imageMagic(file), ext = path.extname(file).slice(1).toLowerCase();
    if (!(magic === 'jpeg' && /^jpe?g$/.test(ext)) && magic !== ext) errors.push('图片格式与后缀不符');
  } else {
    if (Math.min(info.width, info.height) < 1080 || Math.max(info.width, info.height) < 1920) errors.push('视频低于 1080p 实拍规格');
    if (info.duration < Number(visual.min_clip_duration_s || 0)) errors.push('视频时长不足');
  }
  const measured = color(file);
  errors.push(...colorVerdict(measured, resolveColorBaseline(episode)).reasons);
  return { ok: !errors.length, errors, width: info.width, height: info.height, duration: info.duration || 0, color: measured,
    canvas: [canvasW, canvasH] };
}

/** 正式使用才登记全局台账；同一来源同一集的重跑不重复记账。 */
function recordUsage(root, entry, episode, ledger) {
  const text = fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : '';
  const sourceId = entry.source === 'quark' ? `quark:${entry.source_id}` : entry.source_id;
  if (parseLedger(text).some((row) => row.id === sourceId && row.episode === episode)) return;
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const header = '| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |\n|---|---|---|---|---|---|---|\n';
  const row = `| ${path.basename(entry.file)} | ${sourceId} | ${entry.width}x${entry.height} | ${entry.duration}s | sha256:${entry.sha256} | quark | ${episode} |\n`;
  fs.appendFileSync(ledger, (text ? (text.endsWith('\n') ? '' : '\n') : header) + row);
}

/** 本地缓存经实测后登记选用，与夸克素材共用同一来源清单。 */
export function recordCachedMaterial(root, file, sourceId, episode, kind = 'video') {
  if (!['video', 'image'].includes(kind)) throw new MaterialError(`未知素材类型：${kind}`);
  const quality = materialVerdict(file, kind, episode);
  if (!quality.ok) throw new MaterialError(quality.errors.join('；'));
  const manifest = readMaterials(root);
  const digest = hashFile(file);
  const entry = { source: 'catalog', source_id: sourceId, kind, file: path.relative(root, file),
    sha256: digest, width: quality.width, height: quality.height, duration: kind === 'image' ? 0 : quality.duration, color: quality.color, status: 'selected' };
  const previous = manifest.assets.findIndex((item) => item.sha256 === digest);
  if (previous >= 0) manifest.assets[previous] = entry;
  else manifest.assets.push(entry);
  writeMaterials(root, manifest);
}

/** 来源与内容指纹共同验证；允许保留来源的文件更名，不以池内同名作为证据。 */
export function auditMaterials(root, episode, plan = visualPlan(root, episode)) {
  const errors = [], warnings = [], records = [];
  const manifest = readMaterials(root);
  // 新集显式声明来源策略；旧集沿用既有台账，但已经登记的内容指纹仍须匹配。
  const strict = Boolean(episode.visual?.material_source);
  const digests = new Set(), ids = new Set();
  for (const file of plan.sources) {
    const digest = hashFile(file);
    if (digests.has(digest)) errors.push(`素材内容重复：${path.basename(file)}`);
    digests.add(digest);
    const entry = manifest.assets.find((item) => item.status === 'selected' && item.sha256 === digest);
    const recordedAtPath = manifest.assets.find((item) => item.status === 'selected' && path.resolve(root, item.file || '') === path.resolve(file));
    if (recordedAtPath && recordedAtPath.sha256 !== digest) errors.push(`${path.basename(file)} 与登记的素材内容不符`);
    if (!entry) {
      if (strict) errors.push(`${path.basename(file)} 缺少与当前内容匹配的选用来源记录`);
      continue;
    }
    const id = entry.source === 'quark' ? `quark:${entry.source_id}` : entry.source_id;
    if (!entry.source_id || !entry.source) errors.push(`${path.basename(file)} 来源不完整`);
    if (ids.has(id)) errors.push(`同一来源重复选用：${path.basename(file)}`);
    ids.add(id);
    records.push({ ...entry, file: path.relative(root, file), id });
  }
  return { errors, warnings, records };
}

/** 生成本地联系表和规格说明，供真实画面验收；不自动写入阶段确认。 */
export function materialContactSheet(root, plan, { render = ffmpeg } = {}) {
  const dir = path.join(root, 'review', 'materials');
  fs.mkdirSync(dir, { recursive: true });
  const thumbs = [];
  for (const [index, file] of plan.sources.entries()) {
    const thumb = path.join(dir, `thumb_${String(index + 1).padStart(3, '0')}.jpg`);
    render(['-i', file, '-frames:v', '1', '-vf', 'scale=240:180:force_original_aspect_ratio=decrease,pad=240:180:(ow-iw)/2:(oh-ih)/2', thumb]);
    thumbs.push(thumb);
  }
  if (thumbs.length === 1) fs.copyFileSync(thumbs[0], path.join(dir, 'contact-sheet.jpg'));
  else if (thumbs.length > 1) {
    render([...thumbs.flatMap((file) => ['-i', file]), '-filter_complex',
      `${thumbs.map((_, i) => `[${i}:v]`).join('')}xstack=inputs=${thumbs.length}:layout=${thumbs.map((_, i) => `${(i % 4) * 240}_${Math.floor(i / 4) * 180}`).join('|')}:fill=black`,
      '-frames:v', '1', path.join(dir, 'contact-sheet.jpg')]);
  }
  fs.writeFileSync(path.join(dir, 'README.md'), ['# 画面验收', '', '核对账号治愈氛围、清晰度、构图、人物与运动；背景不要求匹配书目或文稿题材。', '',
    ...plan.sources.map((file, i) => `${i + 1}. ${path.relative(root, file)}`), '', '机器检查不代表画面已经确认。', ''].join('\n'));
}

/** 缺素材先按预算自主补齐；保留候选、拒收原因和已选结果，恢复时只处理缺口。 */
export function prepareMaterials(root, episode, flags = {}, log = console, dependencies = {}) {
  const request = dependencies.request || quarkRequest;
  const verdict = dependencies.verdict || materialVerdict;
  const contact = dependencies.contact || materialContactSheet;
  const ledger = dependencies.ledger || path.join(SKILL_ROOT, LEDGER_REL);
  const visual = episode.visual || {};
  const plan = visualPlan(root, episode);
  if (!['hybrid', 'video', 'static'].includes(plan.mode)) throw new MaterialError(plan.errors.join('；'));
  const targetClips = plan.mode === 'static' ? 0 : plan.minCount;
  const targetImages = plan.mode === 'video' ? 0 : Math.max(plan.minImages, Number(visual.images ?? EPISODE_DEFAULTS.visual.images));
  if (plan.mode === 'hybrid' && plan.clips.length > 1) throw new MaterialError('hybrid 正式目录有多段视频；先把未选候选移到 review');
  const limits = { max_pages: Number(visual.material_max_pages ?? EPISODE_DEFAULTS.visual.material_max_pages),
    max_items: Number(visual.material_max_candidates ?? EPISODE_DEFAULTS.visual.material_max_candidates),
    max_seconds: Number(visual.material_max_seconds ?? EPISODE_DEFAULTS.visual.material_max_seconds) };
  if (Object.values(limits).some((value) => !Number.isFinite(value) || value <= 0)) throw new MaterialError('素材检索预算必须是正数');
  if (![limits.max_pages, limits.max_items, targetImages, targetClips].every(Number.isInteger)) throw new MaterialError('素材数量与分页预算必须为整数');
  const needed = { video: Math.max(0, targetClips - plan.selectedClips.length), image: Math.max(0, targetImages - plan.selectedImages.length) };
  if (flags['dry-run']) return { needed, limits, source: visual.material_source || 'quark' };
  const manifest = readMaterials(root);
  const usedText = fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : '';
  const used = parseLedger(usedText).filter((row) => row.episode && row.episode !== episode.episode && row.episode !== 'pool');
  const usedIds = new Set(used.map((row) => row.id.replace(/^quark:/, '')));
  const usedHashes = new Set(used.map((row) => row.link).filter((value) => value?.startsWith('sha256:')).map((value) => value.slice(7)));
  const selectedHashes = new Set(plan.sources.map(hashFile));
  const selectedHues = plan.sources.map((file) => (dependencies.color || measureColor)(file)?.hue).filter(Number.isFinite);
  const base = resolveColorBaseline(episode);
  const maxBytes = Number(visual.material_max_bytes ?? EPISODE_DEFAULTS.visual.material_max_bytes);
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new MaterialError('单文件字节预算必须为正整数');
  const policy = JSON.stringify({ base, canvas: visual.canvas, ratio: visual.content_ratio, min_duration: visual.min_clip_duration_s, maxBytes });
  const started = Date.now();
  let candidates = 0, pages = 0;
  const attempted = new Set();
  const staging = path.join(root, 'review', 'materials', 'candidates');
  fs.mkdirSync(staging, { recursive: true });
  try {
    for (const kind of ['video', 'image']) {
      if (!needed[kind]) continue;
      if ((visual.material_source || 'quark') !== 'quark') throw new MaterialError('自动取料只支持已配置的 quark 来源，不自动切换外部图库', 'SOURCE');
      while (needed[kind] && candidates < limits.max_items && pages < limits.max_pages && (Date.now() - started) / 1000 < limits.max_seconds) {
        // 缓存仅保存目录元数据，不保存登录凭据或临时下载地址。
        const indexFile = path.join(root, '.cache', 'quark', `${kind}.json`);
        const sourceConfig = flags.config || process.env.GLM_QUARK_CONFIG || path.join(SKILL_ROOT, '.quark-materials.local.json');
        const cacheKey = JSON.stringify({ folder: flags.folder, source: fs.existsSync(sourceConfig) ? hashFile(sourceConfig) : sourceConfig, limits });
        let index, cachedIndex;
        try { const cached = JSON.parse(fs.readFileSync(indexFile, 'utf8')); if (cached.key === cacheKey && Date.now() - cached.time < 3600000) { index = cached.index; cachedIndex = cached; } } catch { /* 缓存缺失时实查。 */ }
        // 上一批已全部检查且仍有目录时，从续查位置继续，而非反复扫描同一批拒收素材。
        const inspectedIds = new Set(manifest.assets.filter((entry) => (entry.status === 'selected' && selectedHashes.has(entry.sha256)) || (entry.status === 'rejected' && entry.policy === policy)).map((entry) => entry.source_id));
        if (index && !index.complete && index.items.every((item) => inspectedIds.has(item.fid) || usedIds.has(item.fid) || attempted.has(item.fid))) index = null;
        if (!index) {
          const remaining = Math.max(1, limits.max_seconds - (Date.now() - started) / 1000);
          let cursorFile;
          if (cachedIndex?.index.continuation) {
            cursorFile = path.join(path.dirname(indexFile), `${kind}-cursor.json`);
            fs.writeFileSync(cursorFile, JSON.stringify({ continuation: cachedIndex.index.continuation }));
          }
          index = request('index', { kind, folder: flags.folder, config: flags.config, ...limits, max_pages: limits.max_pages - pages, max_items: Math.min(limits.max_items - candidates, Math.max(12, needed[kind] * 4)), max_seconds: remaining, cursor_file: cursorFile });
          pages += index.pages || 0;
          fs.mkdirSync(path.dirname(indexFile), { recursive: true });
          fs.writeFileSync(indexFile, JSON.stringify({ key: cacheKey, time: Date.now(), index }));
        }
        manifest.searches.push({ kind, pages: index.pages, complete: index.complete, stop_reason: index.stop_reason, at: new Date().toISOString() });
        for (const item of index.items) {
          if (!needed[kind] || candidates >= limits.max_items || (Date.now() - started) / 1000 >= limits.max_seconds) break;
          if (usedIds.has(item.fid) || attempted.has(item.fid)) continue;
          attempted.add(item.fid);
          let entry = manifest.assets.find((asset) => asset.source === 'quark' && asset.source_id === item.fid);
          if ((entry?.status === 'selected' && selectedHashes.has(entry.sha256)) || (entry?.status === 'rejected' && entry.policy === policy)) continue;
          candidates += 1;
          if (entry?.file && !fs.existsSync(path.join(root, entry.file))) delete entry.file;
          if (!entry) {
            entry = { source: 'quark', source_id: item.fid, kind, status: 'candidate' };
            manifest.assets.push(entry);
          }
          if (item.size > maxBytes) {
            Object.assign(entry, { status: 'rejected', policy, reason: '超过单文件下载字节预算' });
            continue;
          }
          try {
            let file = entry.file && path.join(root, entry.file);
            if (!file) {
              const fetched = request('fetch', { target: item.fid, output: staging, config: flags.config, max_bytes: maxBytes });
              file = fetched.path;
              entry.file = path.relative(root, file);
            }
            const result = verdict(file, kind, episode);
            const digest = hashFile(file);
            const reasons = [...result.errors];
            if (selectedHashes.has(digest) || usedHashes.has(digest)) reasons.push('素材内容与本集或其他集重复');
            if (result.color && selectedHues.some((hue) => hueDistance(hue, result.color.hue) > base.max_spread)) reasons.push('素材色相使本集跨度超限');
            Object.assign(entry, { sha256: digest, width: result.width, height: result.height, duration: result.duration, color: result.color, policy });
            if (reasons.length) { entry.status = 'rejected'; entry.reason = reasons.join('；'); writeMaterials(root, manifest); continue; }
            const destDir = path.join(root, 'visual', kind === 'video' ? 'clips' : 'images');
            fs.mkdirSync(destDir, { recursive: true });
            const dest = path.join(destDir, path.basename(file));
            if (fs.existsSync(dest) && hashFile(dest) !== digest) throw new MaterialError('正式目录存在同名不同内容文件', 'COLLISION');
            fs.copyFileSync(file, dest);
            entry.file = path.relative(root, dest); entry.status = 'selected'; delete entry.reason;
            // 先保存来源再登记使用；中断重跑可由已选清单恢复使用记录。
            writeMaterials(root, manifest);
            recordUsage(root, entry, episode.episode, ledger);
            selectedHashes.add(digest); if (result.color) selectedHues.push(result.color.hue);
            needed[kind] -= 1;
            log.info?.(`已选${kind === 'video' ? '视频' : '摄影图'}：${path.basename(dest)}`);
          } catch (error) {
            // 正式文件与来源已经提交时，只重试使用记录，不能把成功选用降回候选。
            if (entry.status === 'selected') throw new MaterialError('选用文件已保存，但使用记录提交失败；修复台账写权限后重跑', 'LEDGER');
            entry.status = 'candidate'; entry.reason = error.message;
            writeMaterials(root, manifest);
            if (error instanceof MaterialError && ['SESSION', 'AUTH', 'CONFIG', 'FOLDER', 'PROVIDER'].includes(error.code)) throw error;
          }
        }
        if (index.complete || !index.continuation) break;
      }
    }
  } finally {
    manifest.searches = manifest.searches.slice(-20);
    writeMaterials(root, manifest);
  }
  for (const entry of manifest.assets.filter((item) => item.status === 'selected' && item.file && fs.existsSync(path.join(root, item.file)))) recordUsage(root, entry, episode.episode, ledger);
  const after = visualPlan(root, episode);
  contact(root, after);
  const evidence = auditMaterials(root, episode, after);
  const missing = [...after.errors, ...evidence.errors];
  if (needed.video || needed.image) missing.push(`目标仍缺视频 ${needed.video} 段、摄影图 ${needed.image} 张`);
  if (after.covers.length < 2) missing.push('书封至少需要2张，末张对应本集书目');
  if (missing.length) {
    const rejected = manifest.assets.filter((entry) => entry.status === 'rejected').length;
    throw new MaterialError(`素材准备未完成：${missing.join('；')}。本轮检查 ${candidates} 个候选，拒收累计 ${rejected} 个；检索范围与原因见 visual/materials.json，画面见 review/materials。保持当前模式和来源。`, 'SHORTAGE');
  }
  return { plan: after, manifest };
}
