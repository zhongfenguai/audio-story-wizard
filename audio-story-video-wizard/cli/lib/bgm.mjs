/**
 * `glm bgm` —— 垫底乐（BGM）的选曲入口。
 *
 * 为什么需要这个命令：
 *   改 BGM 原先只能手改 episode.yaml 的 `audio.bgm.track` 字符串，然后**凭记忆**猜 volume。
 *   两个坑都是静默的 —— 文件名写错要到 assemble 才报错，volume 猜错则成片里垫底乐要么听不见、
 *   要么压过旁白，而 loudnorm 会把整体响度拉回 -14 LUFS，耳朵听不出"是 BGM 比例错了"。
 *
 * 纪律：
 *   1. 曲目清单一律来自 `assets/bgm/manifest.json`（唯一事实源），不在代码里另存表。
 *   2. volume 是**每首单独定标**的（完整链 tone → amix → loudnorm 之后测「停顿处 − 人声 p95」），
 *      换曲必须连 volume 一起换 —— `use` 就是干这个的，不许只换 track。
 *   3. 授权状态是硬字段：`publish_safe: false` 的曲目（网友上传版）只能内部试听，
 *      不能进成片发布 —— 平台声纹比对命中会静音整条音轨。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  loadEpisode, saveEpisode, SKILL_ROOT as SKILL_DIR,
} from './project.mjs';
import { stringifyYaml } from './yaml.mjs';

export const BGM_ROOT = path.join(SKILL_DIR, 'assets', 'bgm');
export const BGM_MANIFEST = path.join(BGM_ROOT, 'manifest.json');
/** 曲库内部的子目录。**解析顺序的唯一来源是下面的 resolveBgmRef**。 */
export const BGM_SEARCH_DIRS = ['', 'candidates'];
/**
 * 只写了 track、没写 volume 时的兜底比例。
 * 必须与 commands.mjs 的混音链共用同一个值 —— 否则 check 认为"比例对"、成片却是另一个数。
 * （2026-10 前的历史值，不是 EPISODE_DEFAULTS 的 1.0：后者只用于 init 生成新集。）
 */
export const BGM_VOL_FALLBACK = 0.23;

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
};

export class BgmError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export function readBgmManifest() {
  if (!fs.existsSync(BGM_MANIFEST)) {
    throw new BgmError(`找不到 BGM 清单：${BGM_MANIFEST}\n`
      + '（清单是唯一事实源，缺失时不许猜 —— 先恢复 assets/bgm/manifest.json）');
  }
  const doc = JSON.parse(fs.readFileSync(BGM_MANIFEST, 'utf8'));
  const tracks = Array.isArray(doc.tracks) ? doc.tracks : [];
  return { ...doc, tracks };
}

/** 只在曲库内找（assets/bgm 及 candidates），不碰 assets/sfx。 */
export function findBgmFile(ref) {
  if (!ref) return null;
  if (path.isAbsolute(ref)) return fs.existsSync(ref) ? ref : null;
  const names = path.extname(ref) ? [ref] : [ref, `${ref}.mp3`];
  for (const dir of BGM_SEARCH_DIRS) {
    for (const name of names) {
      const p = path.join(BGM_ROOT, dir, name);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/**
 * BGM 路径解析的**唯一实现**。
 *
 * 为什么必须只有一处：2026-10-23 的审查发现 `bgm check` 自己写了第二套（只搜曲库），
 * 结果默认 track `old-old-love-1038.mp3` 明明住在 assets/sfx 下，check 却报"解析不到"，
 * 现役 27 集全部 exit 2。rules 一分为二就必然分叉 —— resolveBgm / check / use 全走这里。
 *
 * 顺序（与历史行为一致）：
 *   绝对路径 → 分集目录 → assets/bgm/ → assets/bgm/candidates/
 *   → assets/sfx/ → assets/sfx/candidates/
 */
export function resolveBgmRef(root, ref) {
  if (!ref) return null;
  if (path.isAbsolute(ref)) return fs.existsSync(ref) ? ref : null;
  const names = path.extname(ref) ? [ref] : [ref, `${ref}.mp3`];
  const dirs = [
    ...(root ? [root] : []),
    ...BGM_SEARCH_DIRS.map((d) => path.join(BGM_ROOT, d)),
    path.join(SKILL_DIR, 'assets', 'sfx'),
    path.join(SKILL_DIR, 'assets', 'sfx', 'candidates'),
  ];
  for (const dir of dirs) {
    for (const name of names) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function trackPath(t) {
  const abs = path.isAbsolute(t.file) ? t.file : path.join(BGM_ROOT, t.file);
  return abs;
}

/**
 * 写进 episode.yaml 的引用串。
 *
 * 用清单里的 `track_ref` 而不是 `file`：`file` 是"相对 assets/bgm 的位置"
 * （授权曲目写成 `../sfx/x.mp3`），直接落盘会让老集被改写成带 `..` 的形态，
 * 而且"选回原来那首"也会产生 diff、把已确认的 PREVIEW 打掉。
 * `track_ref` 是老集原本就在用的写法（裸名 / `candidates/x.mp3`），二者都能被
 * resolveBgmRef 解析到。
 */
function trackRef(t) {
  if (t.track_ref) return String(t.track_ref).split(path.sep).join('/');
  return path.isAbsolute(t.file) ? t.file : String(t.file).split(path.sep).join('/');
}

function fmtDur(s) {
  if (!s) return '—';
  const m = Math.floor(s / 60); const r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

function pick(idOrFile) {
  const { tracks } = readBgmManifest();
  const bare = (s) => path.basename(String(s), '.mp3');
  const hit = tracks.find((t) => t.id === idOrFile)
    || tracks.find((t) => t.file === idOrFile)
    || tracks.find((t) => bare(t.id) === bare(idOrFile))
    || tracks.find((t) => String(t.title).includes(idOrFile));
  return hit || null;
}

// ---------------------------------------------------------------- list

function cmdList(args, log) {
  const doc = readBgmManifest();
  const only = args.flags.safe ? doc.tracks.filter((t) => t.publish_safe) : doc.tracks;
  if (args.flags.json) {
    console.log(JSON.stringify(only, null, 1));
    return 0;
  }
  const w = (s, n) => {
    // 中文按 2 列宽对齐 —— 否则表格会歪
    const width = [...String(s)].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
    return String(s) + ' '.repeat(Math.max(0, n - width));
  };
  // 按显示宽度截断（一个汉字占 2 列），别用 slice 切 —— 中文会切出半个字宽的错位
  const clip = (s, n) => {
    let width = 0; let out = '';
    for (const ch of String(s)) {
      const cw = ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
      if (width + cw > n - 2) return `${out}…`;
      out += ch; width += cw;
    }
    return out;
  };
  console.log(C.bold(`BGM 曲库 ${BGM_ROOT}`));
  const head = args.flags.safe
    ? `仅显示可发布的 ${only.length} 首（全库 ${doc.tracks.length} 首）`
    : `${doc.tracks.length} 首 · 已授权 ${doc.tracks.filter((t) => t.publish_safe).length} 首`
      + ` · 待授权 ${doc.tracks.filter((t) => !t.publish_safe).length} 首`;
  console.log(C.dim(`  ${head}${doc.updated ? ` · 更新于 ${doc.updated}` : ''}`));
  console.log('');
  console.log(C.dim(`  ${w('id', 28)}${w('曲目', 24)}${w('时长', 7)}${w('重心', 6)}${w('BPM', 6)}${w('调', 7)}${w('vol', 6)}${w('gain', 7)}状态`));
  for (const t of only) {
    const m = t.metrics || {};
    const flag = t.publish_safe ? C.green('✓ 可发布')
      : (t.feasible === false ? C.red('✗ 不可用') : C.yellow('⚠ 仅试听'));
    const g = Number(t.gain_db ?? 0);
    console.log(`  ${w(t.id, 28)}${w(clip(t.title || '', 24), 24)}`
      + `${w(fmtDur(t.dur_s), 7)}${w(m.centroid ?? '—', 6)}${w(m.bpm ?? '—', 6)}`
      + `${w(m.key ? `${m.key}${m.mode === 'minor' ? 'm' : ''}` : '—', 7)}`
      + `${w(t.volume == null ? '—' : Number(t.volume).toFixed(2), 6)}`
      + `${w(g === 0 ? '0' : `${g > 0 ? '+' : ''}${g.toFixed(1)}`, 7)}${flag}`);
  }
  console.log('');
  console.log(C.dim('  vol  = BGM/人声比例（定标值）；gain(dB) = 素材电平修正。两者相乘才是最终电平，换曲必须一起换。'));
  console.log(C.dim('  用法：glm bgm show <id> ｜ glm bgm use <id> ｜ glm bgm check'));
  console.log(C.dim('  ⚠ 「仅试听」= 网友上传版（无授权），成片发布会因声纹比对被静音。'));
  console.log(C.dim('  ✗ 「不可用」= 峰值因子撑不到基准比例（见 glm bgm show 的备注），选了也垫不住。'));
  return 0;
}

// ---------------------------------------------------------------- show

function cmdShow(args, log) {
  const id = args.positional[1];
  if (!id) throw new BgmError('用法：glm bgm show <id>（id 见 glm bgm list）');
  const t = pick(id);
  if (!t) throw new BgmError(`清单里没有「${id}」—— 先跑 glm bgm list`);
  const abs = trackPath(t);
  const exists = fs.existsSync(abs);
  if (args.flags.json) {
    console.log(JSON.stringify({ ...t, resolved_path: abs, file_exists: exists }, null, 1));
    return 0;
  }
  const m = t.metrics || {};
  console.log(C.bold(`${t.id}  ${t.title}`));
  console.log(`  文件      ${trackRef(t)}${exists ? '' : C.red('（缺失！）')}`);
  console.log(`  绝对路径  ${abs}`);
  console.log(`  时长      ${fmtDur(t.dur_s)}${t.kbps ? ` · ${t.kbps}kbps` : ''}`
    + `${t.dur_s && t.dur_s < 90 ? C.yellow(' · 短于 90s，长片会循环') : ''}`);
  console.log(`  频谱      重心 ${m.centroid ?? '—'}Hz · 低${m.low_pct ?? '—'} / 中${m.mid_pct ?? '—'} / 高${m.high_pct ?? '—'}%`);
  console.log(`  节奏      ${m.bpm ?? '—'} BPM · ${m.key || '—'}${m.mode === 'minor' ? ' minor' : ' major'}`
    + ` · 起音密度 ${m.onsets ?? '—'}/s`);
  console.log(`  定标      volume ${C.bold(t.volume ?? '—')}（完整链测的「停顿 − 人声」比例，不是响度旋钮）`);
  console.log(`            ${t.volume_note || '—'}`);
  console.log(`  素材      ${t.role === 'licensed' ? '授权可用' : '榜单候选'} · ${t.license || '—'}`);
  console.log(`  发布      ${t.publish_safe ? C.green('✓ 可进成片') : C.yellow('⚠ 仅试听：无授权，平台声纹命中会静音')}`);
  if (t.tags?.length) console.log(`  适用      ${t.tags.join('、')}`);
  if (t.note) console.log(`  备注      ${t.note}`);
  return 0;
}

// ---------------------------------------------------------------- use

/**
 * 只改 `audio.bgm` 这一块，其余字节原样保留。
 *
 * 为什么不用 saveEpisode 全量重写：bgm 段里记着定标依据的注释（ep006 有 6 行解释
 * "为什么单曲贯穿"），visual.skin 又只是预设名 —— 全量重写会抹掉注释、把 skin
 * 展开成显式值，改一个键等于改写整份文件，此后该集不再跟随预设更新。
 *
 * 返回 true = 已按文本替换；false = 结构不认识（没有缩进的 `bgm:` 块），
 * 调用方回退全量重写并明确告知。
 *
 * 导出是给 tests/test_bgm_lib.mjs 用的 —— 这是唯一会改写用户文件的函数，
 * 必须能单独断言"只动了该动的行"。
 */
export function patchBgmBlock(root, patch) {
  const file = path.join(root, 'episode.yaml');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const audioAt = lines.findIndex((l) => /^audio:\s*(#.*)?$/.test(l));
  if (audioAt < 0) return false;
  let audioEnd = lines.length;
  for (let i = audioAt + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i]) && lines[i].trim()) { audioEnd = i; break; }
  }
  const bgmAt = lines.findIndex((l, i) => i > audioAt && i < audioEnd
    && /^(\s+)bgm:\s*(#.*)?$/.test(l));
  if (bgmAt < 0) return false;
  const bgmIndent = lines[bgmAt].match(/^(\s+)/)[1].length;
  let bgmEnd = audioEnd;
  for (let i = bgmAt + 1; i < audioEnd; i += 1) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (l.match(/^(\s*)/)[1].length <= bgmIndent) { bgmEnd = i; break; }
  }

  const out = lines.slice(bgmAt + 1, bgmEnd);
  const indexKeys = () => {
    const map = new Map();
    out.forEach((l, i) => {
      const m = l.match(/^\s+([A-Za-z_][\w-]*):/);
      if (m && !map.has(m[1])) map.set(m[1], i);
    });
    return map;
  };
  for (const line of stringifyYaml(patch, bgmIndent + 2).split('\n')) {
    const key = line.trim().match(/^([A-Za-z_][\w-]*):/)?.[1];
    const at = indexKeys();
    if (key && at.has(key)) {
      out[at.get(key)] = line;
    } else {
      // 插在最后一条「键行」之后 —— 别插到块尾注释后面，那样会脱离这个块
      let pos = out.length;
      for (let i = out.length - 1; i >= 0; i -= 1) {
        if (/^\s+[A-Za-z_][\w-]*:/.test(out[i])) { pos = i + 1; break; }
      }
      out.splice(pos, 0, line);
    }
  }
  lines.splice(bgmAt + 1, bgmEnd - (bgmAt + 1), ...out);
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return true;
}

function cmdUse(root, args, log) {
  const id = args.positional[1];
  if (!id) throw new BgmError('用法：glm bgm use <id> [--dry-run]');
  if (!root) throw new BgmError('glm bgm use 必须在项目目录内执行（要写 episode.yaml）');
  const t = pick(id);
  if (!t) throw new BgmError(`清单里没有「${id}」—— 先跑 glm bgm list`);
  const episode = loadEpisode(root);
  if (!episode) throw new BgmError(`找不到 episode.yaml（在 ${root}）`);

  const before = episode.audio?.bgm || {};
  // 分段编排的集不能被"整体换曲"偷偷改一半：assemble 优先走 segments，
  // 改写 track 不会生效，却会把指纹打掉并报成功 —— 那是假成功。
  if (Array.isArray(before.segments) && before.segments.length) {
    throw new BgmError(`本集用 audio.bgm.segments 做了 ${before.segments.length} 段分段编排，`
      + 'glm bgm use 只替换单曲、改了也不生效。\n'
      + '  要整体换：先删掉 segments；要逐段换：手改每段的 track，再跑 glm bgm check 复核。');
  }

  const ref = trackRef(t);
  const gainDb = Number(t.gain_db ?? 0);
  // 只写必要的键：缺省值不落盘，避免每集攒一堆 0 和 null
  const patch = { track: ref, volume: t.volume };
  if (gainDb !== 0 || before.gain_db != null) patch.gain_db = gainDb;
  // 纯音乐没有人声哼唱可切 —— 留着 tail_devoice 反而会削掉结尾的中频（钢琴的主频段）
  const tailWant = t.tail_devoice === undefined ? before.tail_devoice : t.tail_devoice;
  if (JSON.stringify(before.tail_devoice) !== JSON.stringify(tailWant)) {
    patch.tail_devoice = Array.isArray(tailWant) ? [...tailWant] : tailWant;
  }

  const changed = before.track !== ref || Number(before.volume) !== Number(t.volume)
    || Number(before.gain_db ?? 0) !== gainDb
    || ('tail_devoice' in patch
      && JSON.stringify(before.tail_devoice) !== JSON.stringify(patch.tail_devoice));

  log.info(`曲目  ${before.track || '(无)'} → ${ref}`);
  log.info(`音量  ${before.volume ?? '(默认)'} → ${t.volume}`
    + '（该值由完整链定标得出，换曲不换音量 = 垫底乐比例跑偏）');
  log.info(`素材增益  ${Number(before.gain_db ?? 0).toFixed(1)} → ${gainDb.toFixed(1)} dB`
    + (gainDb === 0 ? '（电平已达标，无需修正）' : '（曲子本身偏轻，靠 volume 补不回来）'));
  if ('tail_devoice' in patch
    && JSON.stringify(before.tail_devoice) !== JSON.stringify(patch.tail_devoice)) {
    log.info(`去人声  ${JSON.stringify(before.tail_devoice ?? null)} → ${JSON.stringify(patch.tail_devoice)}`);
  }
  if (t.feasible === false) {
    log.warn(`「${t.title}」的峰值因子撑不到基准比例（清单标 feasible:false）：`
      + '加了增益也会被 loudnorm 压回来，成片里垫不住。建议换一首。');
  }
  if (!t.publish_safe) {
    log.warn(`「${t.title}」是网友上传版（无授权）：可以内部试听，成片发布会因声纹比对被静音。`);
  }

  if (args.flags['dry-run']) {
    log.info('--dry-run：没有写入 episode.yaml');
    return 0;
  }
  if (!changed) {
    log.ok('episode.yaml 已是这个配置，未改动');
    return 0;
  }
  if (!patchBgmBlock(root, patch)) {
    episode.audio = {
      ...episode.audio,
      bgm: { ...before, ...patch },
    };
    saveEpisode(root, episode);
    log.warn('episode.yaml 的 bgm 不是标准缩进块，已整份重写 —— 块内注释可能丢失，请复核。');
  }
  log.ok(`已写入 episode.yaml：audio.bgm.track = ${ref}`);
  // 预览指纹含 BGM 文件哈希 + 整份 render-config，换曲后旧 PREVIEW 一定失效
  log.warn('BGM 变了 → 旧 PREVIEW 指纹失效。重跑 glm assemble 会重混音（画面走缓存），'
    + '之后要重新确认 PREVIEW 才能 render。');
  return 0;
}

// ---------------------------------------------------------------- check

function cmdCheck(root, args, log) {
  const doc = readBgmManifest();
  const problems = [];
  const ids = new Set();
  for (const t of doc.tracks) {
    if (ids.has(t.id)) problems.push(`id 重复：${t.id}`);
    ids.add(t.id);
    const abs = trackPath(t);
    if (!fs.existsSync(abs)) {
      problems.push(`文件缺失：${t.id} → ${t.file}`);
      continue;
    }
    const size = fs.statSync(abs).size;
    if (size < 100_000) problems.push(`文件过小（疑似下载失败）：${t.id} ${(size / 1024).toFixed(0)}KB`);
    // 字节数校验位：文件被替换/截断时 dur_s 和指标都不会变，只有这里能发现
    if (t.bytes == null) {
      problems.push(`缺 bytes 校验位：${t.id}（重跑 bgm_build_manifest.py 补上，否则文件被换掉也看不出来）`);
    } else if (size !== t.bytes) {
      problems.push(`文件与清单不符：${t.id} 磁盘 ${size}B ≠ 清单 ${t.bytes}B`
        + '（被替换或截断 → 指标与定标已失效，重跑 bgm_measure.py 和 bgm_calibrate.py）');
    }
    if (t.volume == null) problems.push(`缺 volume 定标：${t.id}（换曲时会把比例带偏）`);
    if (t.publish_safe == null) problems.push(`缺 publish_safe：${t.id}（授权状态是硬字段）`);
    if (!t.track_ref) {
      problems.push(`缺 track_ref：${t.id}（glm bgm use 会把 ../sfx/ 形态写进 episode.yaml）`);
    } else {
      const viaRef = resolveBgmRef(null, t.track_ref);
      if (!viaRef) problems.push(`track_ref 解析不到：${t.id} → ${t.track_ref}`);
      else if (viaRef !== abs) {
        problems.push(`track_ref 与 file 不是同一个文件：${t.id}（${t.track_ref} vs ${t.file}）`);
      }
    }
  }
  // 磁盘上的 mp3 没登记 → 会被静默绕过（选了也不出现在 list 里）
  for (const dir of BGM_SEARCH_DIRS) {
    const d = path.join(BGM_ROOT, dir);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.mp3')) continue;
      const rel = (dir ? `${dir}/` : '') + f;
      if (!doc.tracks.some((t) => t.file === rel)) problems.push(`未登记：${rel}`);
    }
  }

  // 当前项目的引用是否可解析，且比例/增益与定标一致
  if (root) {
    const episode = loadEpisode(root);
    const bgm = episode?.audio?.bgm || {};
    const segs = Array.isArray(bgm.segments) && bgm.segments.length ? bgm.segments : null;
    const refs = segs ? segs.map((s) => s.track) : (bgm.track ? [bgm.track] : []);
    if (!refs.length) log.warn('本集没配 audio.bgm.track（也没有 segments）—— 若是有意留白可忽略');
    refs.forEach((r, i) => {
      if (!r) { problems.push(`第 ${i + 1} 段没有 track`); return; }
      const abs = resolveBgmRef(root, r);
      if (!abs) { problems.push(`本集引用解析不到：${r}`); return; }
      const hit = doc.tracks.find((t) => trackPath(t) === abs);
      if (!hit) {
        log.warn(`本集用的「${r}」不在 BGM 清单里 —— 换曲前先登记，否则 glm bgm list 看不到它`);
        return;
      }
      const seg = segs ? segs[i] : bgm;
      // 回落顺序与 commands.mjs 的混音链完全一致（seg → 全局 → 历史兜底）
      const volNow = Number(seg.volume ?? bgm.volume ?? BGM_VOL_FALLBACK);
      if (Math.abs(volNow - Number(hit.volume)) > 0.02) {
        log.warn(`本集 volume ${volNow} ≠ 清单定标 ${hit.volume}（${hit.id}）——`
          + ' 若是有意手调，请把值同步进清单，否则下次换曲会被定标值覆盖');
      }
      const gainNow = Number(seg.gain_db ?? bgm.gain_db ?? 0);
      const gainWant = Number(hit.gain_db ?? 0);
      if (Math.abs(gainNow - gainWant) > 0.05) {
        problems.push(`本集 gain_db ${gainNow} ≠ 清单 ${gainWant}（${hit.id}）——`
          + ' 换曲残留的增益会直接抬高或压低垫底乐，先跑 glm bgm use 重写');
      }
    });
  }

  if (!problems.length) {
    log.ok(`BGM 清单自洽：${doc.tracks.length} 首，文件齐全，volume/gain 全部定标`);
    return 0;
  }
  for (const p of problems) log.err(p);
  throw new BgmError(`BGM 清单有 ${problems.length} 处问题（见上）`, 2);
}

// ---------------------------------------------------------------- entry

export function cmdBgm(root, args, log) {
  const sub = args.positional[0] || 'list';
  if (sub === 'list') return cmdList(args, log);
  if (sub === 'show') return cmdShow(args, log);
  if (sub === 'use') return cmdUse(root, args, log);
  if (sub === 'check') return cmdCheck(root, args, log);
  throw new BgmError(`未知子命令：${sub}（可用：list / show / use / check）`);
}
