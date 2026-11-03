#!/usr/bin/env node
/**
 * glm —— 音频故事视频向导的 L1 执行层
 *
 * 纪律:每一步都是幂等、可重跑、带缓存的子命令;参数集中在 episode.yaml。
 * 会话断了也能接着跑,不靠 Agent 记得。状态只由 scripts/project_state.py 写。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  SKILL_ROOT, STATE_FILE, PYTHON,
  findProjectRoot, statePath, readState, stateCommand, stageTable,
  defaultEpisode, loadEpisode, saveEpisode, deriveBudget, ensureDir, parseArgs,
  detectBenchRoot, run, COLOR_BASELINE, confirmedStages, ttsPython, EPISODE_DEFAULTS, resolveColorBaseline,
} from './lib/project.mjs';
import { Cache, hashInputs, sha256 } from './lib/cache.mjs';
import {
  cmdScript, cmdVoice, cmdVoiceAccept, cmdVisual, cmdSubtitle, cmdAssemble, cmdCheck, cmdRender, cmdFeedback, cmdDeliver, cmdCover,
  cmdPool, nearestPrevEpisodeDir, voiceAcceptedUnits, cmdQuark, cmdCaption, cmdCoverSrc,
} from './lib/commands.mjs';
import { cmdBgm, pickRandomBgm, bgmConfigForTrack } from './lib/bgm.mjs';
import { cmdRun } from './lib/pipeline.mjs';
import { visualPlan, measureColor, colorVerdict } from './lib/assets.mjs';
import { ffmpegBin } from './lib/media.mjs';
import { renderLockHolder } from './lib/render-lock.mjs';

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
};

function requireProject() {
  const root = findProjectRoot();
  if (!root) {
    fail(`当前目录不在任何项目里(向上找不到 ${STATE_FILE})。\n先跑:glm init <项目文件夹> --title "<标题>"`);
  }
  return root;
}

function fail(message, code = 1) {
  console.error(C.red(`✗ ${message}`));
  process.exit(code);
}

function ok(message) {
  console.log(C.green(`✓ ${message}`));
}

/** 在 cwd 里就显示相对路径,否则显示绝对路径 —— 避免打出 ../../../../tmp 这种噪音。 */
function display(target) {
  const rel = path.relative(process.cwd(), target);
  return rel && !rel.startsWith('..') ? rel : target;
}

function loadEpisodeOrDie(root) {
  const episode = loadEpisode(root);
  if (!episode) fail(`找不到 episode.yaml(在 ${root})。先跑 glm init 或手工补一个。`);
  return episode;
}

// ---------------------------------------------------------------- init

function cmdInit(args) {
  const dir = args.positional[0];
  if (!dir) fail('用法: glm init <项目文件夹> --title "<标题>" [--duration 65] [--host dsh]');
  const title = args.flags.title;
  if (!title) fail('--title 必填(会写进 PROJECT_STATE.json 与 episode.yaml)');  const host = args.flags.host || 'dsh';
  const duration = Number(args.flags.duration ?? EPISODE_DEFAULTS.duration_s);
  if (!Number.isFinite(duration) || duration <= 0) fail('--duration 必须是大于 0 的有限数字');
  const target = path.resolve(dir);

  ensureDir(target);
  const result = stateCommand(['init', target, '--title', String(title), '--host', String(host)]);
  if (!result.ok) {
    if (result.status === 2) fail(`项目已存在状态文件,拒绝覆盖:${path.join(target, STATE_FILE)}`, 2);
    fail(`初始化状态失败:${result.stderr || result.error}`);
  }

  const episodeFile = path.join(target, 'episode.yaml');
  let bgmChosen = null;
  if (!fs.existsSync(episodeFile)) {
    const episode = defaultEpisode(path.basename(target), String(title));
    episode.duration_s = duration;
    episode.tools.bench_root = detectBenchRoot(args.flags['bench-root']);
    // 2026-10-25 随机 BGM 默认化：init 即选曲，并写入该曲的 ritual/peak 定标。
    // --no-random-bgm 保留可复现的框架默认曲（测试或指定曲目时用）。
    if (!args.flags['no-random-bgm']) {
      try {
        const drawn = pickRandomBgm(null);
        if (drawn) {
          const { patch, peak } = bgmConfigForTrack(drawn.track, episode.audio.bgm);
          episode.audio.bgm = { ...episode.audio.bgm, ...patch };
          episode.audio.peak_tamer_threshold_db = peak;
          bgmChosen = drawn.track.id;
        }
      } catch (error) {
        console.log(C.yellow(`  随机 BGM 跳过：${error.message}`));
      }
    }
    saveEpisode(target, episode);
  }

  const budget = deriveBudget(loadEpisode(target));
  const saved = loadEpisode(target);
  ok(`项目已建:${target}`);
  console.log(`  状态机     ${display(path.join(target, STATE_FILE))}`);
  console.log(`  生产参数   ${display(episodeFile)}`);
  console.log(`  预算        ${budget.duration_s}s / ${budget.char_budget} 字 ±10% / 段数参考 ${budget.beats} / 图片预算 ${budget.images} 张`);
  if (bgmChosen) console.log(`  BGM         ${bgmChosen}（随机抽取；要换曲跑 glm bgm use --random）`);
  if (saved.tools.bench_root) {
    console.log(`  对标工具   ${saved.tools.bench_root}`);
  } else {
    console.log(C.yellow('  对标工具   未找到 —— glm bench 前需在 episode.yaml 里填 tools.bench_root'));
  }
  console.log(C.dim('\n下一步:cd 进项目目录,跑 `glm doctor` 实测宿主能力,再进 BRIEF。'));
  return 0;
}

// ---------------------------------------------------------------- status

function cmdStatus(args) {
  const root = requireProject();
  const table = stageTable();
  const state = readState(root);
  const episode = loadEpisode(root);

  console.log(C.bold(`项目 ${state.title}`));
  console.log(`  路径     ${root}`);
  console.log(`  宿主     ${state.host.name}`);
  console.log(`  阶段     ${C.bold(state.current_stage)} (${state.stage_status})`);
  console.log(`  待办     ${state.pending_request}`);
  console.log(`  下一阶段 ${state.next_stage || '—'}`);

  const idx = table.stages.indexOf(state.current_stage);
  const line = table.stages.map((s, i) => (i === idx ? C.bold(`[${s}]`) : s)).join(' → ');
  console.log(C.dim(`\n  ${line}`));

  const confirmed = confirmedStages(state);
  const gateLines = Object.entries(table.entry_gates || {}).map(([to, need]) => {
    const done = confirmed.has(need);
    return `  ${done ? C.green('✓') : C.yellow('○')} 进 ${to.padEnd(13)} 需 ${need} 已确认`;
  });
  console.log(C.dim('\n  硬门控:'));
  console.log(gateLines.join('\n') || '  —');

  if (episode) {
    const b = deriveBudget(episode);
    console.log(C.dim('\n  本集预算:'));
    console.log(`    ${b.duration_s}s · ${b.char_budget} 字 · ${b.beats} 节拍 · 每拍 ${b.beat_seconds}s · 每张底图 ${b.image_seconds}s · 字幕约 ${b.subtitle_cues_estimate} 句`);
    if (episode.book && episode.book.name) console.log(`    挂靠 《${episode.book.name}》 ${episode.book.author || ''}`);
    if (episode.publish?.cover_style === 'video-frame') {
      const frames=episode.publish.cover_frames || {};
      console.log(`    封面从当前视频选帧：竖版 ${frames.vertical?.at ?? '未选'} / 横版 ${frames.horizontal?.at ?? '未选'} 秒`);
    }
    for (const w of b.warnings) console.log(C.yellow(`    ⚠ ${w}`));
  }

  // 走「人工确认」的配音单元显式披露:机器判不了(识别器词表外音节)不等于读对了。
  const acceptedVoice = episode ? voiceAcceptedUnits(root, String(episode.episode || 'ep001')) : [];
  if (acceptedVoice.length) {
    console.log(C.yellow(`\n  配音人工确认 ${acceptedVoice.length} 处(机器判不了,由人听审放行):`));
    for (const item of acceptedVoice) console.log(C.dim(`    ${item.unit_id} · ${item.reason}`));
  }

  // 渲染锁(2026-10-26):有别的重活在跑时明确说出来 —— 否则用户在「明明敲了命令却没动静」
  // 的排队期只会以为卡死。仅在实际被占时占一行,空闲不打扰。
  const lockState = renderLockHolder();
  if (lockState.held && !lockState.self && lockState.info) {
    console.log(C.yellow(`\n  渲染锁:另一个重活在跑(${lockState.info.label || '重活'} · pid ${lockState.info.pid})`
      + ' —— assemble/check/render/cover 会排队等它'));
  }

  const inv = visualPlan(root, episode);
  console.log(C.dim('\n  项目级资产:'));
  console.log(`    ${inv.ok ? C.green('✓') : C.red('✗')} ${inv.mode || '待选模式'} · 实拍 ${inv.clips.length} 段 / 摄影图 ${inv.images.length} 张 / AI 图 ${inv.ai.length} 张 / 书封 ${inv.covers.length} 张`);
  for (const issue of inv.errors) console.log(C.yellow(`    ${issue}`));
  if (!inv.ok) console.log(C.dim(`    glm visual 自动从夸克按需准备素材；glm visual --dry-run 查看缺口和预算`));

  const missing = [];
  for (const rel of table.project_dirs || []) {
    if (!fs.existsSync(path.join(root, rel))) missing.push(rel);
  }
  if (missing.length) console.log(C.yellow(`\n  缺目录:${missing.join(', ')}(可重跑 glm init 前的目录创建或手工建)`));

  const cache = new Cache(root);
  const entries = cache.list();
  if (entries.length) console.log(C.dim(`\n  缓存台账 ${entries.length} 条(${path.join(root, '.cache/manifest.json')})`));
  return 0;
}

// ---------------------------------------------------------------- config

function cmdConfig(args) {
  const root = requireProject();
  const episode = loadEpisodeOrDie(root);
  const b = deriveBudget(episode);
  if (args.flags.json) {
    console.log(JSON.stringify({ episode, derived: b }, null, 2));
    return 0;
  }
  console.log(C.bold('episode.yaml'));
  console.log(fs.readFileSync(path.join(root, 'episode.yaml'), 'utf8').trim());
  console.log(C.bold('\n推导预算'));
  console.log(`  时长        ${b.duration_s}s`);
  console.log(`  语速        ${b.wpm} 字/分`);
  console.log(`  中文字数    ${b.char_budget} 字(区间 ${Math.round(b.char_budget * 0.9)}~${Math.round(b.char_budget * 1.1)})`);
  console.log(`  节拍        ${b.beats} 个,每拍 ${b.beat_seconds}s`);
  console.log(`  底图        ${b.images} 张,每张 ${b.image_seconds}s`);
  console.log(`  字幕        ${episode.subtitle?.bilingual ? '中英双语' : '中文单语'},约 ${b.subtitle_cues_estimate} 句`);
  for (const w of b.warnings) console.log(C.yellow(`  ⚠ ${w}`));
  return 0;
}

// ---------------------------------------------------------------- doctor

async function probeCdp() {
  try {
    const res = await fetch('http://127.0.0.1:9222/json/version', { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { value: false, note: `HTTP ${res.status}` };
    const json = await res.json();
    return { value: true, note: json.Browser || 'up' };
  } catch (err) {
    return { value: false, note: '连不上(需在 douyin 工具目录跑 serve.cjs)' };
  }
}

function probeSecret() {
  // 只验证"是否配置",绝不读取明文
  const viaZsh = run('zsh', ['-ic', 'test -n "$ZHIPUAI_API_KEY" && echo set']);
  if (viaZsh.ok && viaZsh.stdout.includes('set')) return true;
  const viaGrep = run('bash', ['-c', 'grep -qs ZHIPUAI_API_KEY ~/.zshrc ~/.bashrc ~/.profile 2>/dev/null && echo set']);
  return Boolean(viaGrep.ok && viaGrep.stdout.includes('set'));
}

async function cmdDoctor(args) {
  const root = requireProject();
  const episode = loadEpisode(root);
  const benchRoot = episode?.tools?.bench_root || '';

  const checks = [];
  const add = (name, value, note) => checks.push({ name, value, note });

  // local_files:真的写一个文件再读回来
  let localOk = false;
  try {
    const probe = path.join(root, '.cache', `.doctor-${Date.now()}`);
    ensureDir(path.dirname(probe));
    fs.writeFileSync(probe, 'ok');
    localOk = fs.readFileSync(probe, 'utf8') === 'ok';
    fs.rmSync(probe, { force: true });
  } catch { localOk = false; }
  add('local_files', localOk, localOk ? '读写正常' : '无法在项目目录读写');

  const shell = run(process.execPath, ['-e', 'process.exit(0)']);
  add('shell', shell.ok, shell.ok ? '命令执行正常' : '无法执行子进程');
  let ffmpeg = { ok: false, stdout: '' };
  try { ffmpeg = run(ffmpegBin(), ['-version']); } catch { /* 交由 assembly 汇报缺失 */ }

  const hyperframes = run('hyperframes', ['--version']);
  add('assembly', ffmpeg.ok || hyperframes.ok,
    [ffmpeg.ok ? 'ffmpeg' : null, hyperframes.ok ? 'hyperframes' : null].filter(Boolean).join(' + ') || '都不可用');

  const engine = episode?.voice?.engine || 'edge';
  let ttsOk = false;
  let ttsNote = '';
  try {
    if (engine === 'voicestudio') {
      const response = await fetch('http://127.0.0.1:3900/health', { signal: AbortSignal.timeout(2500) });
      ttsOk = response.ok;
      ttsNote = ttsOk ? 'VoiceStudio 本地服务可达' : `VoiceStudio HTTP ${response.status}`;
    } else if (engine === 'edge') {
      const edge = run(ttsPython('edge_tts'), ['-m', 'edge_tts', '--version']);
      ttsOk = edge.ok;
      ttsNote = edge.ok ? edge.stdout.slice(0, 40) : '所选 Python 中 edge-tts 不可用';
    } else if (engine === 'volc') {
      ttsOk = run(ttsPython(), ['-c', 'import urllib.request']).ok;
      ttsNote = '火山 TTS Python 依赖检查(未调用付费接口)';
    } else {
      ttsNote = `未知配音引擎 ${engine}`;
    }
  } catch (error) { ttsNote = `${engine} 不可用:${error.message}`; }
  add('tts_cli', ttsOk, ttsNote);

  const cdp = await probeCdp();
  add('browser_cdp', cdp.value, cdp.note);

  const ocrBin = benchRoot ? path.join(benchRoot, 'bin', 'ocr') : '';
  const ocrOk = Boolean(ocrBin) && fs.existsSync(ocrBin);
  add('ocr_text', ocrOk, ocrOk ? ocrBin : (benchRoot ? `缺 ${ocrBin}(先 swiftc -O -o bin/ocr ocr.swift)` : '未配置 tools.bench_root'));

  const whisper = run('bash', ['-lc', 'command -v whisper-cli || command -v whisper-cpp || echo none']);
  const pyWhisper = run(PYTHON, ['-c', 'import whisper']);
  const asrOk = (whisper.stdout && whisper.stdout !== 'none') || pyWhisper.ok;
  add('asr', asrOk, asrOk ? 'whisper 可用' : '未安装(对标无烧录字幕时才会用到)');

  const secret = probeSecret();
  add('network_api', secret, secret ? 'ZHIPUAI_API_KEY 已配置(只验证存在性)' : '未探测到密钥变量名');

  console.log(C.bold('宿主能力实测'));
  for (const c of checks) {
    console.log(`  ${c.value ? C.green('✓') : C.red('✗')} ${c.name.padEnd(13)} ${C.dim(c.note)}`);
  }
  console.log(C.dim('  ⓘ vision / web_search 由宿主自报,脚本无法探测,不覆盖其现值。'));

  if (args.flags['dry-run']) {
    console.log(C.dim('\n(--dry-run:未写回 PROJECT_STATE.json)'));
    return 0;
  }
  const sets = checks.flatMap((c) => ['--set', `${c.name}=${c.value}`]);
  const result = stateCommand(['capabilities', statePath(root), ...sets]);
  if (!result.ok) fail(`写回能力失败:${result.stderr || result.error}`);
  ok('能力已写回 PROJECT_STATE.json');
  return 0;
}

// ---------------------------------------------------------------- bench

function extractUrl(input) {
  const match = String(input).match(/https?:\/\/[^\s]+/);
  return match ? match[0].replace(/[),。]+$/, '') : null;
}

async function resolveAwemeId(input) {
  if (/^\d{6,}$/.test(String(input).trim())) return String(input).trim();
  const url = extractUrl(input);
  if (!url) fail('给一个抖音链接(含分享文案)或直接给 aweme_id');
  if (/v\.douyin\.com|iesdouyin\.com|douyin\.com/.test(url)) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { 'User-Agent': MOBILE_UA },
        signal: AbortSignal.timeout(20000),
      });
      const finalUrl = res.url || url;
      const match = finalUrl.match(/video\/(\d{6,})/) || finalUrl.match(/aweme_id=(\d{6,})/);
      if (match) return match[1];
    } catch (err) {
      fail(`解析短链失败:${err.message}`);
    }
  }
  const direct = url.match(/video\/(\d{6,})/);
  if (direct) return direct[1];
  fail(`无法从 ${url} 里解析出 aweme_id`);
}

function benchRootOf(episode) {
  const benchRoot = episode?.tools?.bench_root;
  if (!benchRoot) {
    fail('未配置对标深看工具位置。在 episode.yaml 里补:\n  tools:\n    bench_root: douyin-autopublish');
  }
  if (!fs.existsSync(path.join(benchRoot, 'bench.cjs'))) {
    fail(`${benchRoot} 下找不到 bench.cjs(对标深看工具)`);
  }
  return benchRoot;
}

function readJsonIfExists(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function cjkCount(text) {
  return (String(text).match(/[\u4e00-\u9fff]/g) || []).length;
}

function factsFromDeepWatch(deepDir) {
  const meta = readJsonIfExists(path.join(deepDir, 'meta.json'));
  const segs = readJsonIfExists(path.join(deepDir, 'subtitle.json'));
  if (!meta || !meta.meta) return null;
  const m = meta.meta;
  const deep = m.deep || {};
  const stats = deep.stats || {};
  const script = fs.existsSync(path.join(deepDir, 'script.txt'))
    ? fs.readFileSync(path.join(deepDir, 'script.txt'), 'utf8')
    : '';
  const chinese = cjkCount(script);
  const duration = Number(m.duration || 0);
  const ratio = (a, b) => (b ? Number((a / b).toFixed(3)) : null);
  return {
    aweme_id: deep.aweme_id || path.basename(deepDir),
    desc: deep.desc || m.desc || '',
    author: deep.author?.nick || m.author || '',
    duration_s: Number(duration.toFixed(1)),
    width: m.w, height: m.h,
    create_time: deep.create_time ? new Date(deep.create_time * 1000).toISOString().replace('T', ' ').slice(0, 19) : null,
    hashtags: deep.text_extra || [],
    stats: {
      digg: stats.digg_count ?? null,
      comment: stats.comment_count ?? null,
      collect: stats.collect_count ?? null,
      share: stats.share_count ?? null,
      recommend: stats.recommend_count ?? null,
    },
    ratios: {
      share_per_digg: ratio(stats.share_count, stats.digg_count),
      collect_per_digg: ratio(stats.collect_count, stats.digg_count),
      comment_per_digg: ratio(stats.comment_count, stats.digg_count),
    },
    transcript: {
      chinese_chars: chinese,
      cues: Array.isArray(segs) ? segs.length : null,
      wpm: duration ? Number(((chinese / duration) * 60).toFixed(0)) : null,
      seconds_per_cue: Array.isArray(segs) && segs.length ? Number((duration / segs.length).toFixed(2)) : null,
      text: script,
    },
  };
}

function factsSheet(f) {
  const s = f.stats || {};
  const r = f.ratios || {};
  const t = f.transcript || {};
  return [
    `# 对标证据 — ${f.author || '未知账号'} / ${f.aweme_id}`,
    '',
    `- 抓取时间:${new Date().toISOString()}`,
    `- 证据等级:🟢 本次实测(登录态只读抓取 + 烧录字幕 OCR)`,
    `- 方法限度:OCR 逐字稿有形近字误差,结构与节奏可用,**逐字引用不可用**`,
    '',
    '## 事实',
    '',
    '| 项 | 值 |',
    '|---|---|',
    `| 时长 | ${f.duration_s}s |`,
    `| 画幅 | ${f.width}×${f.height} |`,
    `| 发布 | ${f.create_time || '—'} |`,
    `| 文案 | ${String(f.desc || '').split('\n')[0].slice(0, 80)} |`,
    `| 标签 | ${(f.hashtags || []).map((t2) => `#${t2}`).join(' ') || '—'} |`,
    `| 赞 / 评 / 藏 / 转 | ${s.digg ?? '—'} / ${s.comment ?? '—'} / ${s.collect ?? '—'} / ${s.share ?? '—'} |`,
    `| **转/赞** | **${r.share_per_digg ?? '—'}** |`,
    `| 藏/赞 | ${r.collect_per_digg ?? '—'} |`,
    `| 评/赞 | ${r.comment_per_digg ?? '—'} |`,
    `| 中文字数 | ${t.chinese_chars ?? '—'} |`,
    `| 语速 | ${t.wpm ?? '—'} 字/分 |`,
    `| 字幕段 | ${t.cues ?? '—'} 段(${t.seconds_per_cue ?? '—'} 秒/段) |`,
    '',
    '## 逐字稿(OCR,需校对后才可引用)',
    '',
    '```',
    String(t.text || '').trim(),
    '```',
    '',
  ].join('\n');
}

async function cmdBench(args) {
  const root = requireProject();
  const episode = loadEpisodeOrDie(root);
  const benchRoot = benchRootOf(episode);
  const outDir = ensureDir(path.join(root, 'benchmarks'));
  const cache = new Cache(root);

  const account = args.flags.account;
  if (account) {
    const count = Number(args.flags.count || 30);
    console.log(C.dim(`拉取「${account}」的作品面(视频搜索 ${count} 条)…`));
    const search = run('node', [path.join(benchRoot, 'read.cjs'), 'search', String(account), '--count', String(count), '--json'], { cwd: benchRoot });
    if (!search.ok) fail(`搜索失败:${search.stderr || search.error}`);
    const parsed = JSON.parse(search.stdout);
    const items = (parsed.items || []).filter((it) => (it.author || '').trim() === String(account));
    if (!items.length) fail(`搜索里没有作者名为「${account}」的作品;换关键词或改用单条深看`);
    const secs = items.map((it) => {
      const parts = String(it.duration || '00:00').split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    });
    const median = (arr) => {
      const s2 = [...arr].sort((a, b) => a - b);
      const mid = Math.floor(s2.length / 2);
      return s2.length % 2 ? s2[mid] : (s2[mid - 1] + s2[mid]) / 2;
    };
    const rows = items.map((it, i) => ({
      aweme_id: it.aweme_id,
      duration_s: secs[i],
      digg: it.digg, comment: it.comment, share: it.share,
      share_per_digg: it.digg ? Number((it.share / it.digg).toFixed(3)) : null,
      create_time: it.create_time,
      desc: (it.desc || '').split('\n')[0].slice(0, 60),
    }));
    const summary = {
      account,
      sample: rows.length,
      duration_median_s: median(rows.map((r) => r.duration_s)),
      duration_range_s: [Math.min(...rows.map((r) => r.duration_s)), Math.max(...rows.map((r) => r.duration_s))],
      digg_median: median(rows.map((r) => r.digg)),
      share_per_digg_median: median(rows.map((r) => r.share_per_digg).filter((v) => v !== null)),
      comment_per_digg_median: median(rows.map((r) => (r.digg ? r.comment / r.digg : 0))),
      rows,
    };
    const stem = `account-${sha256(String(account)).slice(0, 8)}`;
    fs.writeFileSync(path.join(outDir, `${stem}.json`), JSON.stringify(summary, null, 2));
    const md = [
      `# 账号面 — ${account}`, '',
      `- 样本 ${summary.sample} 条`,
      `- 时长 中位 ${summary.duration_median_s}s(区间 ${summary.duration_range_s.join('~')}s)`,
      `- 点赞 中位 ${summary.digg_median}`,
      `- **转/赞 中位 ${summary.share_per_digg_median}** · 评/赞 中位 ${summary.comment_per_digg_median.toFixed(4)}`,
      '',
      '| aweme_id | 秒 | 赞 | 评 | 转 | 转/赞 | 发布 | 标题 |',
      '|---|---|---|---|---|---|---|---|',
      ...rows.map((r) => `| ${r.aweme_id} | ${r.duration_s} | ${r.digg} | ${r.comment} | ${r.share} | ${r.share_per_digg} | ${r.create_time} | ${r.desc} |`),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(outDir, `${stem}.md`), md);
    ok(`账号面已落地:${display(path.join(outDir, `${stem}.md`))}`);
    console.log(`  ${summary.sample} 条 · 时长中位 ${summary.duration_median_s}s(${summary.duration_range_s.join('~')}s)· 转/赞中位 ${summary.share_per_digg_median}`);
    return 0;
  }

  const input = args.positional[0];
  if (!input) fail('用法: glm bench <抖音链接|aweme_id>  或  glm bench --account "<账号名>"');
  const awemeId = await resolveAwemeId(input);
  console.log(C.dim(`aweme_id = ${awemeId}`));

  const deepDir = path.join(benchRoot, 'out', 'deep', awemeId);
  const key = hashInputs('bench', [awemeId]);
  const force = Boolean(args.flags.force);
  if (!force && cache.hits(key, [path.join(deepDir, 'meta.json'), path.join(deepDir, 'subtitle.json')])) {
    ok(`命中缓存,跳过抓取(${awemeId})`);
  } else {
    console.log(C.dim('抓取视频(音轨+画面+抽帧)…'));
    const grab = run('node', [path.join(benchRoot, 'bench.cjs'), 'grab', awemeId, '--every', '5'], { cwd: benchRoot });
    process.stdout.write(grab.stdout ? `${grab.stdout}\n` : '');
    if (!grab.ok) fail(`抓取失败:${grab.stderr || grab.error}`);
    console.log(C.dim('读烧录字幕 → 逐字稿…'));
    const read = run('node', [path.join(benchRoot, 'bench.cjs'), 'read', awemeId, '--fps', '2'], { cwd: benchRoot });
    process.stdout.write(read.stdout ? `${read.stdout}\n` : '');
    if (!read.ok) fail(`读字幕失败:${read.stderr || read.error}`);
    cache.put(key, { aweme_id: awemeId, dir: deepDir, command: 'bench' },
      [path.join(deepDir, 'meta.json'), path.join(deepDir, 'subtitle.json')]);
  }

  const facts = factsFromDeepWatch(deepDir);
  if (!facts) fail(`没读到 ${deepDir}/meta.json,抓取可能失败`);
  fs.writeFileSync(path.join(outDir, `${awemeId}.json`), JSON.stringify(facts, null, 2));
  const sheet = path.join(outDir, `${awemeId}.md`);
  fs.writeFileSync(sheet, factsSheet(facts));

  const b = deriveBudget(episode);
  ok(`证据已落地:${display(sheet)}`);
  console.log(`  ${facts.duration_s}s · 中文 ${facts.transcript.chinese_chars} 字 · 语速 ${facts.transcript.wpm} 字/分 · 字幕 ${facts.transcript.cues} 段(${facts.transcript.seconds_per_cue}s/段)`);
  console.log(`  赞 ${facts.stats.digg} / 转 ${facts.stats.share} → 转/赞 ${facts.ratios.share_per_digg} · 藏/赞 ${facts.ratios.collect_per_digg} · 评/赞 ${facts.ratios.comment_per_digg}`);
  console.log(C.dim(`\n  本集预算对照:${b.duration_s}s / ${b.char_budget} 字(对标 ${facts.duration_s}s / ${facts.transcript.chinese_chars} 字)`));
  if (facts.transcript.wpm && Math.abs(facts.transcript.wpm - b.wpm) > 25) {
    console.log(C.yellow(`  ⚠ 对标语速 ${facts.transcript.wpm} 与本集设定的 ${b.wpm} 差距较大,考虑调整 episode.yaml 的 wpm`));
  }
  console.log(C.dim('  下一步:据此撰写 BENCHMARKS.md(判断与取舍由你写,不要直接把事实表当结论)。'));
  return 0;
}

// ---------------------------------------------------------------- advance

function cmdAdvance(args) {
  const root = requireProject();
  const to = args.flags.to;
  if (!to) fail('用法: glm advance --to <STAGE> [--closing-status 已确认] [--note "..."] [--pending "..."]');
  const cmd = ['advance', statePath(root), '--to', String(to)];
  if (args.flags['closing-status']) cmd.push('--closing-status', String(args.flags['closing-status']));
  if (args.flags.note) cmd.push('--note', String(args.flags.note));
  if (args.flags.pending) cmd.push('--pending', String(args.flags.pending));
  if (args.flags.status) cmd.push('--status', String(args.flags.status));
  const result = stateCommand(cmd);
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.error(C.red(result.stderr));
  return result.status ?? 1;
}

// ---------------------------------------------------------------- color

/**
 * `glm color <文件或目录>...` —— 逐条实测素材的色相/明度/饱和,并对着账号基线判定。
 *
 * 为什么单独一条命令(2026-10-09):`glm check` 的色域判据在**成品端**,而基线自己写的原则是
 * 「主杠杆是选材」—— 素材 CDN 实测 ~100KB/s,一条 1080 要 1~3 分钟,下完才被 check 判红 = 时间白烧。
 * 所以把同一个判据前置到选材端:图库 API 的缩略图就是这条视频的真实帧(187KB / 2.2s),
 * 由 `scripts/fetch_*.py` 在**下载前**调本命令的 `--json` 判定。
 *
 * 🔴 判据口径不在这里:窗口/阈值只有 `project.mjs::COLOR_BASELINE` 一份,
 * 测量与判定都在 `assets.mjs`,本命令只负责取数和打印。
 */
function cmdColor(args) {
  const targets = (args.positional || []).map(String);
  if (!targets.length) {
    fail('用法: glm color <素材.mp4|缩略图.jpg|目录>... [--json] [--strict]');
  }
  const files = [];
  for (const t of targets) {
    const abs = path.resolve(t);
    if (!fs.existsSync(abs)) { console.error(C.red(`✗ 找不到:${t}`)); continue; }
    if (fs.statSync(abs).isDirectory()) {
      for (const f of fs.readdirSync(abs).sort()) {
        if (/\.(mp4|mov|m4v|webm|jpe?g|png|webp)$/i.test(f)) files.push(path.join(abs, f));
      }
    } else {
      files.push(abs);
    }
  }
  const project = findProjectRoot();
  const baseline = resolveColorBaseline(project ? loadEpisode(project) : null);
  const rows = files.map((f) => {
    const m = measureColor(f);
    const v = colorVerdict(m, baseline);
    return { file: f, ...(m || {}), ok: v.ok, reasons: v.reasons };
  });
  if (args.flags.json) {
    console.log(JSON.stringify(rows));
    return args.flags.strict && rows.some((row) => !row.ok) ? 1 : 0;
  }
  const [hLo, hHi] = baseline.hue;
  console.log(C.dim(`账号色域基线:色相 ${hLo}~${hHi}° · 明度 ≥${baseline.min_value} · `
    + `饱和 ${baseline.sat[0]}~${baseline.sat[1]}(调色板 ${baseline.palette})`));
  let bad = 0;
  for (const r of rows) {
    if (r.hue === undefined) {
      bad += 1;
      console.log(`${C.red('✗')} ${display(r.file)} —— ${r.reasons.join(';')}`);
      continue;
    }
    const line = `${display(r.file)}  hue ${r.hue.toFixed(1)}°  明度 ${r.value.toFixed(2)}  饱和 ${r.sat.toFixed(2)}`;
    if (r.ok) { console.log(`${C.green('✓')} ${line}`); }
    else { bad += 1; console.log(`${C.red('✗')} ${line}\n    ${r.reasons.join('\n    ')}`); }
  }
  if (bad && args.flags.strict) fail(`${bad} 条不在账号色域基线内`);
  return 0;
}

// ---------------------------------------------------------------- 生产命令包装

/** 统一注入 root / 预算 / 日志,让 commands.mjs 只管业务。 */
function production(impl) {
  return (args) => {
    const root = requireProject();
    const episode = loadEpisode(root);
    if (!episode) fail(`找不到 episode.yaml(在 ${root})`);
    const budget = deriveBudget(episode);
    const log = {
      ok: (m) => console.log(C.green(`✓ ${m}`)),
      info: (m) => console.log(`  ${m}`),
      warn: (m) => console.log(C.yellow(`⚠ ${m}`)),
      err: (m) => console.error(C.red(`✗ ${m}`)),
      budget,
    };
    return impl(root, args, log);
  };
}

// ---------------------------------------------------------------- help

function printHelp() {
  console.log(`glm —— 音频故事视频向导 L1 执行层

用法: glm <命令> [参数]

  init <目录> --title "<标题>" [--duration 65] [--host dsh] [--no-random-bgm]
                            建项目:状态机 + episode.yaml + 目录
  status                    当前阶段、硬门控、本集预算、缓存台账
  config [--json]           打印 episode.yaml 与推导预算
  doctor [--dry-run]        逐项实测宿主能力并写回(不读密钥明文)
  bench <链接|aweme_id>     对标深看:抓视频 → OCR 烧录字幕 → 写 benchmarks/ 证据
  bench --account "<账号>"   账号面抽样:时长/点赞/转赞比分布
  advance --to <STAGE>      推进阶段(会被硬门控拦截)

  run [--to PREVIEW|FINAL_RENDER] [--dry-run] [--gate visual]
                            agent 循环层:从当前阶段一路跑到目标阶段,
                            撞到「判据在人类手里」的步骤就停下并交代需要你做什么
                            (默认停在 PREVIEW 等你看片;--dry-run 只打印计划不执行)

  script [--check|--pack-only|--force]      出 SCRIPT.md 骨架 / 自检文稿(字数·节拍·禁用项)
  voice  [--force]                  按 voice.engine 配音 + 分句时间戳(默认 VoiceStudio)
                                    --cooldown N  VoiceStudio 两次新合成之间歇 N 秒散热(默认 15,
                                    0 关闭;也可设 GLM_VOICE_COOLDOWN),不改音频与验收
  voice-accept --unit <id> --reason "<听审依据>" [--seed N] [--candidate <wav>]
                                    识别器词表外的音节(如 póu)机器判不了时,把「人已听审过的
                                    那一条原声」登记为放行(绑定单元+音频 SHA256);
                                    重跑 glm voice 生效,换音频即失效——不是免验收标记
  pool   [--pack sea] [--n 6] [--images] [--min-duration 20] [--dry-run]                                   从**素材池**取本集素材 → visual/clips/（并补全局台账）。
                                   --images 改取摄影图 → visual/images/（用于 hybrid / static）。
                                   --n = **目标总段数/总张数**（不是"再取 N 条"）：先数目标目录已有几条，
                                   再补到 N 条。可选缓存位于 assets/pool/<分类>/；新集默认运行 visual。
                                   本地缓存独立于夸克按需取料；取用后记录来源
                                   --exclude <文件名,...> 排除本集抽帧审查不合适的候选
                                   --include <文件名,...> 只在名单内取料(人审联络表终审后用;色窗与人物配额仍照跑)
  quark [list|index|search|preview|fetch]
                                   夸克目录浏览、分页索引、远程预览和精确下载。
                                   --folder <FID或名称> 指定范围；--config <本机JSON> 指定节点配置。
                                   index --kind image|video --max-pages 60 --max-items 400
                                   preview <FID> -o <预览目录>；fetch <FID> -o <候选目录>
  visual [--dry-run]              按 visual.mode 从夸克补齐缺口、验真并生成画面联系表
         [--placeholder|--api]   显式生成路线；默认摄影路线不生成文稿场景提示词
  subtitle                         中英双语字幕(中文自动重切;英文缺对照时出待译清单)
  assemble                         实拍优先合成预览:交叉溶解 + 调色 + 烧录字幕
  check  [--file <路径>]            机检断言:时长/分辨率/音轨/响度/字幕越界/魔数
  color  <素材.mp4|缩略图.jpg|目录>... [--json] [--strict]
                                   选材端色域实测:逐条报 色相/明度/饱和 并对着账号基线判定。
                                   图片也能测 → 下载前先拿缩略图筛掉偏色素材,别把带宽烧在废片上
  render                           出母片 + 抽帧 + 交付说明 + 交付审核页(delivery.html)
  deliver                          交付审核页:成片/发布面/文稿机检/BGM/素材/封面,供人工审核
                                   (assemble 出预览时已自动生成;此处为手动重出)
  caption                          从旁白自动摘发布文案(73-110字/2-6句/末句许可/不含书名)
  cover-src [--book 书名]           按书名从豆瓣抓高清书封,写入 assets/covers 最大编号格
  cover [--auto]                   自动选帧:避开书封段与全部字幕窗口,取最长空档中点
  cover [--candidates 6,6.5,8]      从当前预览生成横竖候选与缩略图，仅写review
        [--at-v 2] [--at-h 5]      横竖独立选帧；--at可同时指定，不默认选第3秒
        [--crop-v x,y,w,h] [--crop-h x,y,w,h]  源视频归一化裁切，保持目标比例
        [--src <当前母片>]         与当前预览内容一致时才可用；不额外调色或压字
        [--style book|book-focus|footage]  显式选择其他封面模式
        [--check]                 检查封面组、选帧配置和源视频指纹
  feedback [--hours 3.5] [--interventions 6] [--metrics "play=..,collect=..,completion=.."]
                                   复盘:自动采集制作事实 + 平台数据 → review/FEEDBACK.md
                                   [--metrics-file <json>] [--platform douyin|xiaohongshu]
                                   判据口径按 episode.yaml 的 publish.platform 切

  bgm list [--json]                垫底乐曲库:时长/重心/BPM/调性/定标 volume
  bgm show <id>                     单曲详情(含绝对路径与定标依据)
  bgm use  <id> | --random [--dry-run]
                                  换曲:同时写 track 与**该曲定标过的 volume**(只换 track 会让
                                    垫底乐比例跑偏,而 loudnorm 会把响度拉回 -14 LUFS 掩盖它)。
                                    纯音乐自动清掉 tail_devoice,免得削掉结尾中频
  bgm check                         清单自洽:文件缺失/未登记/缺定标/本集引用解析不到
                                    选曲机制(2026-10-24):glm bgm use --random 随机抽,排除 gain>+15dB 垫不住的曲与上一集同款

常见开关:--force 强制重跑(默认命中缓存就跳过)
环境变量:GLM_FFMPEG_THREADS=N 限制 ffmpeg 线程数(默认 = 核数/2,8 核机即 4;
         滤镜与编码是两套线程池,合计约 N×2 —— 写 N=核数-2 会超卖;
         =0 不设限。出母片赶时间时可临时调高)
         GLM_RENDER_LOCK_WAIT=N 重活排队上限秒数(默认 1800,=0 不排队)
         GLM_RENDER_LOCK=0 关掉渲染锁(逃生阀,别在产线上用)

设计纪律:幂等、可重跑、带缓存;参数集中在 episode.yaml;状态只由 project_state.py 写。`);
  return 0;
}

// ---------------------------------------------------------------- main

function cmdQuarkCli(args) {
  const root = findProjectRoot();
  const episode = root ? loadEpisode(root) : null;
  const budget = episode ? deriveBudget(episode) : null;
  const log = {
    ok: (m) => console.log(C.green(`✓ ${m}`)),
    info: (m) => console.log(`  ${m}`),
    warn: (m) => console.log(C.yellow(`⚠ ${m}`)),
    err: (m) => console.error(C.red(`✗ ${m}`)),
    budget,
  };
  return cmdQuark(root, args, log);
}

/**
 * `glm bgm` 不强制在项目内 —— 曲库是框架级资产，list / show 要能在任何目录查。
 * 只有 `use`（要写 episode.yaml）才需要项目根，缺了就由 bgm.mjs 报错。
 */
function cmdBgmCli(args) {
  const root = findProjectRoot();
  const episode = root ? loadEpisode(root) : null;
  const budget = episode ? deriveBudget(episode) : null;
  const log = {
    ok: (m) => console.log(C.green(`✓ ${m}`)),
    info: (m) => console.log(`  ${m}`),
    warn: (m) => console.log(C.yellow(`⚠ ${m}`)),
    err: (m) => console.error(C.red(`✗ ${m}`)),
    budget,
  };
  return cmdBgm(root, args, log);
}

const COMMANDS = {
  init: cmdInit,
  status: cmdStatus,
  config: cmdConfig,
  doctor: cmdDoctor,
  bench: cmdBench,
  advance: cmdAdvance,
  run: production(cmdRun),
  script: production(cmdScript),
  voice: production(cmdVoice),
  'voice-accept': production(cmdVoiceAccept),
  pool: production(cmdPool),
  quark: cmdQuarkCli,
  bgm: cmdBgmCli,
  visual: production(cmdVisual),
  subtitle: production(cmdSubtitle),
  assemble: production(cmdAssemble),
  check: production(cmdCheck),
  color: cmdColor,
  render: production(cmdRender),
  cover: production(cmdCover),
  caption: production(cmdCaption),
  'cover-src': production(cmdCoverSrc),
  feedback: production(cmdFeedback),
  deliver: production(cmdDeliver),
};

async function main() {
  const argv = process.argv.slice(2);
  const name = argv[0];
  if (!name || name === 'help' || name === '--help' || name === '-h') return printHelp();
  const handler = COMMANDS[name];
  if (!handler) fail(`未知命令:${name}(试 glm help)`);
  const args = parseArgs(argv.slice(1));
  return await handler(args);
}

main()
  .then((code) => { process.exitCode = code || 0; })
  .catch((err) => {
    console.error(C.red(`✗ ${err.message}`));
    if (process.env.GLM_DEBUG) console.error(err.stack);
    // CommandError 自带退出码:4 = 需要用户授权/确认,不能降级成普通的 1
    process.exitCode = Number.isInteger(err.code) ? err.code : 1;
  });
