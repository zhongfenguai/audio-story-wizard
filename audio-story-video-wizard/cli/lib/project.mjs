/**
 * 项目定位、episode.yaml 读写、预算推导、以及状态机的唯一入口。
 *
 * 纪律:PROJECT_STATE.json **只由 scripts/project_state.py 写**(它是单一事实源,
 * 也负责强制执行硬门控)。本模块只负责调用它,不自己改 JSON。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml, stringifyYaml } from './yaml.mjs';

export const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STATE_SCRIPT = path.join(SKILL_ROOT, 'scripts', 'project_state.py');
export const PYTHON = process.env.PYTHON || 'python3';

/**
 * edge-tts 的解释器 —— 与 PYTHON 分开,因为两者装的包不同。
 *
 * 踩坑(2026-10-01 实测):PATH 上的 python3 是**基础解释器,没有 edge_tts**,
 * 直接 run('python3', ['-m','edge_tts']) 会报 "No module named edge_tts";
 * 而 edge-tts 实际装在隔离 venv(envs/default)里。
 * 探测顺序:环境变量 TTS_PYTHON → 隔离 venv → 系统 python3 → PATH。
 */
const _ttsPython = new Map();
export function ttsPython(moduleName = '') {
  if (_ttsPython.has(moduleName)) return _ttsPython.get(moduleName);
  const home = process.env.HOME || '';
  const candidates = [
    process.env.TTS_PYTHON,
    home && path.join(home, '.workbuddy/binaries/python/envs/default/bin/python'),
    PYTHON,
    '/usr/bin/python3',
    'python3',
  ].filter(Boolean);
  for (const p of candidates) {
    if (p.includes('/') && !fs.existsSync(p)) continue;
    if (run(p, ['-c', moduleName ? `import ${moduleName}` : 'import sys']).ok) {
      _ttsPython.set(moduleName, p);
      return p;
    }
  }
  throw new Error(
    `找不到可用的 Python${moduleName ? `(需要 ${moduleName})` : ''}。\n` +
    '  用环境变量 TTS_PYTHON 指向满足所选引擎依赖的解释器。'
  );
}

export const EPISODE_FILE = 'episode.yaml';
export const STATE_FILE = 'PROJECT_STATE.json';

/** 调色板共用的统计与存量兼容阈值；具体色域由本集配置解析。 */
export const COLOR_BASELINE = {
  hue: [150, 190],        // 色相窗口(HSV，°)
  min_value: 0.30,        // 明度下限(0~1) —— 低于此整体发黑
  sat: [0.10, 0.60],      // 饱和区间 —— 下限排除近灰，上限排除荧光
  value_floor: 0.08,      // 参与统计的像素明度下限(暗帧剔除)
  min_sat_for_hue: 0.10,  // 参与色相统计的像素饱和下限(近灰像素色相无意义)
  max_spread: 25,         // 本集各素材色相最大允许跨度(°) —— 超 = 一集里混了两个场
  epoch_ep: 11,           // 基线生效集数：ep ≥ 11 阻塞，ep < 11 是存量(已出片不回改)只提醒
};

export const COLOR_PALETTES = {
  teal: {
    name: '青绿·空灵（默认）',
    hue: [150, 190],
    min_value: 0.30,
    sat: [0.10, 0.60],
  },
  warm: {
    name: '暖阳·治愈（夕阳/琥珀/暖灯）',
    hue: [15, 60],
    min_value: 0.28,
    sat: [0.12, 0.70],
  },
};

export function resolveColorBaseline(episode = null) {
  const epVisual = episode?.visual || {};
  const paletteKey = epVisual.color_palette || SKIN_PRESETS[epVisual.skin]?.color_palette || EPISODE_DEFAULTS.visual.color_palette;
  const preset = COLOR_PALETTES[paletteKey] || COLOR_PALETTES.teal;
  const customHue = epVisual.color_window || (epVisual.hue ? epVisual.hue : preset.hue);
  const customSpread = epVisual.max_spread !== undefined ? Number(epVisual.max_spread) : COLOR_BASELINE.max_spread;
  const customMinValue = epVisual.min_value !== undefined ? Number(epVisual.min_value) : preset.min_value;
  return {
    ...COLOR_BASELINE,
    ...preset,
    hue: customHue,
    max_spread: customSpread,
    min_value: customMinValue,
    palette: paletteKey,
  };
}

/** 本地缓存分类仅用于检索，不决定书目、色域或整集画面范围。 */
export const MOTIF_PACKS = {
  sea: { label: '海·水' }, river: { label: '江·河·溪' }, water: { label: '水·冰' },
  mist: { label: '雾·雨·露' }, bamboo: { label: '竹·叶' }, meadow: { label: '草·丘·谷' },
  forest: { label: '林·树冠' }, tea: { label: '茶园·青苗' }, cozy: { label: '书房·暖光' },
  sunset: { label: '夕阳·余晖' }, autumn: { label: '秋叶·林光' },
  solitude: { label: '独处·内省' }, wander: { label: '漫步·奔赴' },
  urban: { label: '城市·生活' }, rural: { label: '乡土·自然' },
  example_pack: { label: '示例素材·实况（暖调日常）' },
};

/** 本范式的默认生产参数。所有字段都能在 episode.yaml 里覆盖。 */
export const EPISODE_DEFAULTS = {
  format: 'tuodu',
  duration_s: 65,
  wpm: 248,
  beats: 5,
  // 语录稿：书做封面/tag/原句钉，“你”的判断句链做正文；旧模板只读兼容。
  script: { framework: 2, template: 'book-label', enforce_budget: true },
  // 停顿在单元处理后插入，时间轴以实际PCM样本装配。
  voice: {
    name: 'zh-CN-XiaoxiaoNeural', rate: '+4%',
    engine: 'voicestudio',
    profile_id: 'a7d55d25',
    mode: 'semantic',
    clause_gap: 0.30,
    speed: 0.9,
    guidance: 2.0,
    seed: 3,
    num_step: 32,
    gap: 0.18,
    tone: 'radio',
    pause_threshold: 0.5,
    pause_target: 0.30,
    pace: 0.85,
    sentence_overrides: [],
    pronunciation_overrides: [],
    unit_overrides: [],
    group_gap_pad: 0.34,
    min_sentence_gap: 0.45,
    max_per_group: 3,
    isolate_quotes: true,
  },
  // 模式与图片预算独立于文稿段数，候选不能触发自动切换。
  visual: {
    mode: 'hybrid',
    images: 8,
    min_image_count: 8,
    skin: 'faded-film-teal',
    color_palette: 'teal',
    material_source: 'pool',
    motif_pack: 'sunset',
    material_max_pages: 60,
    material_max_candidates: 400,
    material_max_seconds: 180,
    material_max_bytes: 320 * 1024 * 1024,
    min_clip_duration_s: 0,
    size: '1080x1920',
    canvas: '1080x1920',
    content_ratio: '3:4',
    motion: 'kenburns',
    zoom: [1.00, 1.04],
    zoom_supersample: 3,
    dissolve_s: 1.2,
    intro_dissolve_s: 1.0,
    montage_s: 'auto',
    intro_hook_s: 1.0,
    intro_lead_s: 0,
    intro_slogan: '今天分享的是',
    intro_slogan_s: 'auto',
    intro_word_s: 0,
    hook_text: [],
    hook_hold_s: null,
    flash_slot_s: 0.22,
    flash_xfade_s: 0.11,
    flash_black_s: 0,
    flash_hold_s: 1.3,
    grade: 'film-faded-teal',
    particles: true,
    particles_opacity: 0.38,
    bookplate: true,
    bookplate_mode: 'vinyl',
    grain: 3,
    vignette: 'PI/9',
    intro_cover: true,
    intro_flash: null,
    watermark: true,
    watermark_name: '示例账号',
    watermark_en: '— SAMPLE READS BOOKS —',
    watermark_zh: '内容书评感悟 ｜ 示例账号',
  },
  // BGM淡出铺满留白，不额外生成纯静音尾窗。
  audio: {
    target_lufs: -14,
    tail_silence_s: 0,
    tail_s: 3.2,
    sfx: {
      // 片头音效默认关：riser 轰鸣会压在治愈系钢琴前奏和人声起音上(2026-10-23 ep033
      // 实案，0–2s 发闷发脏的根因)。要片头音效的集在 episode.yaml 显式配。
      intro: null,
      cover: 'movie-projector-1441.mp3',
      cover_volume: 1.3,
      tick: 'camera-click-1434.mp3',
      tick_volume: 2.0,
      card: 'page-turn-single-1104.mp3',
      volume: 0.7,
    },
    bgm: {
      track: 'old-old-love-1038.mp3',
      volume: 1.0,
      // 素材级预增益(dB)：曲库里电平差最大 18dB，volume 夹在 [0.01,1] 补不回来。
      // 不要手填 —— `glm bgm use <id>` 会从 assets/bgm/manifest.json 带入定标值。
      gain_db: 0,
      tail_devoice: [300, 3000],
      tail_devoice_xf: 0.5,
      tail_fade_lead: 0.0,
      tail_fade_dur: 3.0,
    },
  },
  subtitle: {
    bilingual: true,
    max_chars: 12,
    max_lines: 2,
    progressive_char_s: 0.09,
    progressive_fade_ms: 90,
  },
  publish: {
    platform: 'douyin',
    tags_classify: ['好书分享', '情感共鸣'],
    tags_exp: ['治愈'],
    // 固定发布时段：两边统一 18:00（17:00–20:00 时段内）
    channels_window: '18:00',
    window: '18:00',
    cover_style: 'video-frame',
    cover_source: '',
    cover_frames: { vertical:{at:null,crop:null}, horizontal:{at:null,crop:null} },
  },
  tools: { bench_root: '' },
};
/**
 * 标签三槽 → 最终发布标签(2026-10-10 框架,槽位说明见 EPISODE_DEFAULTS.publish)。
 * 单一口径:`glm check` 判据、SCRIPT.md 模板、交付说明、发布命令示例全部经此函数,
 * 不许任何一处再手拼标签串。
 * 兼容:yaml 里手写整串 `publish.tags`(老格式/想完全自控)→ 原样返回不重排。
 */
export function buildTags(episode) {
  const p = episode?.publish || {};
  if (Array.isArray(p.tags) && p.tags.length > 0) return [...new Set(p.tags)];
  const classify = p.tags_classify ?? EPISODE_DEFAULTS.publish.tags_classify;
  const exp = p.tags_exp ?? EPISODE_DEFAULTS.publish.tags_exp;
  const book = episode?.book || {};
  return [...new Set(
    [...(classify || []), ...(exp || []), book.author, book.name].filter(Boolean),
  )];
}

/** 对标实测得到的已验证区间 —— 超出去要明说代价,不是硬拦。 */
export const MEASURED_BAND = {
  duration_s: [50, 90],       // 对标正文段 50~90s(拓读 54s 短片, 对标账号A 77~87s 深度治愈爆款带)
  // 两个对标、两种语速档,落在任一档即可(见 SKILL.md「两个对标,两种语速档,别混用」)
  wpm_bands: [
    { name: '电台播音档', lo: 240, hi: 285 },   // 「对标账号E」书评 251 · ep003 实测 269
    { name: '解说档', lo: 286, hi: 330 },       // 拓读ToDo 中位 300(293~328)
  ],
  wpm: [240, 330],
  chars: [210, 380],          // 210~290 为短片档,320~380 为深度治愈档
  beats: [3, 8],
  images: [4, 15],            // 4~15 段素材轮播图/切片
};

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    cwd: options.cwd,
    env: { ...process.env, ...(options.env || {}) },
    timeout: options.timeout,
    stdio: options.liveOutput ? ['ignore', 'inherit', 'pipe'] : undefined,
  });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    error: result.error ? result.error.message : null,
  };
}

/** 从 cwd 向上找带 PROJECT_STATE.json 的目录。 */
export function findProjectRoot(startDir = process.cwd()) {
  let dir = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, STATE_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function statePath(root) {
  return path.join(root, STATE_FILE);
}

export function readState(root) {
  const file = statePath(root);
  if (!fs.existsSync(file)) throw new Error(`找不到 ${STATE_FILE}(在 ${root})`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 每阶段只认最后一次状态；返工后历史确认不再有效。 */
export function confirmedStages(state) {
  const latest = new Map((state.stage_history || []).map((entry) => [entry.stage, entry.status]));
  if (state.stage_status === '需要返工') latest.set(state.current_stage, '需要返工');
  return new Set([...latest].filter(([, status]) => ['已确认', '已跳过'].includes(status)).map(([stage]) => stage));
}

/** 调用状态机脚本。所有写状态的动作都必须走这里。 */
export function stateCommand(args, options = {}) {
  const result = run(PYTHON, [STATE_SCRIPT, ...args], options);
  return result;
}

export function stageTable() {
  const result = stateCommand(['stages']);
  if (!result.ok) throw new Error(`读阶段表失败: ${result.stderr || result.error}`);
  return JSON.parse(result.stdout);
}

export function episodePath(root) {
  return path.join(root, EPISODE_FILE);
}

export function defaultEpisode(name, title) {
  return {
    episode: name,
    title: title || '',
    format: EPISODE_DEFAULTS.format,
    duration_s: EPISODE_DEFAULTS.duration_s,
    wpm: EPISODE_DEFAULTS.wpm,
    beats: EPISODE_DEFAULTS.beats,
    book: { name: '', author: '' },
    script: { ...EPISODE_DEFAULTS.script },
    voice: { ...EPISODE_DEFAULTS.voice, sentence_overrides: [], pronunciation_overrides: [], unit_overrides: [] },
    visual: { skin: EPISODE_DEFAULTS.visual.skin, ...EPISODE_DEFAULTS.visual, zoom: [...EPISODE_DEFAULTS.visual.zoom] },
    // 🔴 `audio` 块此前**整个不在 defaultEpisode 里** —— `glm init` 出来的 yaml 没有 audio:,
    //    ⇒ 垫底乐(audio.bgm)/ 开场音效(audio.sfx)/ 片尾留白(audio.tail_s)全部静默失效
    //    (代码 `episode.audio?.bgm || {}` → 空 → 本片没有垫底乐,且不报错),
    //    只能靠人从 assets/episode-template.yaml 手抄回来 —— 手抄就是漏键的源头
    //    (voice.engine 漏过、visual.hook_text 漏过)。这里一次性补全,消掉"手抄"这道工序。
    audio: JSON.parse(JSON.stringify(EPISODE_DEFAULTS.audio)),
    subtitle: { ...EPISODE_DEFAULTS.subtitle },
    publish: {
      platform: EPISODE_DEFAULTS.publish.platform,
      tags_classify: [...EPISODE_DEFAULTS.publish.tags_classify],
      tags_exp: [...EPISODE_DEFAULTS.publish.tags_exp],
      channels_window: EPISODE_DEFAULTS.publish.channels_window,
      window: EPISODE_DEFAULTS.publish.window,
      cover_style: EPISODE_DEFAULTS.publish.cover_style,
      cover_source: EPISODE_DEFAULTS.publish.cover_source,
      cover_frames: structuredClone(EPISODE_DEFAULTS.publish.cover_frames),
    },
    tools: { bench_root: EPISODE_DEFAULTS.tools.bench_root },
  };
}

export function loadEpisode(root) {
  const file = episodePath(root);
  if (!fs.existsSync(file)) return null;
  const ep = parseYaml(fs.readFileSync(file, 'utf8'));
  return expandSkin(ep);
}

/** 皮肤只提供参数预设，本集显式 visual 字段优先，不自动覆盖已确认选择。 */
export const SKIN_PRESETS = {
  'faded-film': {
    grade: 'film-faded', particles: true, grain: 3, vignette: 'PI/9',
    dissolve_s: 1.2, zoom: [1.00, 1.04], motion: 'kenburns',
  },
  // 城市/世情题材（《围城》那类雨夜街景）：饱和再压一档、亮部收一点，让字幕成为画面最亮元素
  'faded-film-dark': {
    grade: 'film-faded-dark', particles: true, grain: 3, vignette: 'PI/9',
    dissolve_s: 1.0, zoom: [1.00, 1.04], motion: 'kenburns',
  },
  // 🔴 账号基线皮肤(2026-10-09 用户拍板「以后账号都按青绿的海做」):EPISODE_DEFAULTS.visual.skin 指它。
  //    与 faded-film 的差别**只有色相**(grade 换成 film-faded-teal),质感七项完全一致 ——
  //    这样换皮肤不会顺手动到节奏/运动那些与色无关的参数。
  'faded-film-teal': {
    grade: 'film-faded-teal', particles: true, grain: 3, vignette: 'PI/9',
    dissolve_s: 1.2, zoom: [1.00, 1.04], motion: 'kenburns',
  },
  // 温暖治愈名著质感（对标「对标账号A」高赞暖调色相 25°~35°，金色暖阳与老书胶片感）
  'faded-film-warm': {
    color_palette: 'warm', grade: 'film-faded-warm', particles: true, grain: 3, vignette: 'PI/9',
    dissolve_s: 1.2, zoom: [1.00, 1.04], motion: 'kenburns',
  },
};

export function expandSkin(episode) {
  const name = episode?.visual?.skin;
  if (!name) return episode;
  const preset = SKIN_PRESETS[name];
  if (!preset) {
    throw new Error(`visual.skin="${name}" 没有这个皮肤预设（可选：${Object.keys(SKIN_PRESETS).join(' / ')}）`);
  }
  episode.visual = { ...preset, ...episode.visual };
  return episode;
}

export function saveEpisode(root, episode) {
  const header = [
    '# 本集生产参数 —— glm 的所有命令都从这里读参数,不要散在对话里。',
    '# 完整字段说明见 assets/episode-template.yaml。',
    '',
  ].join('\n');
  fs.writeFileSync(episodePath(root), header + stringifyYaml(episode) + '\n', 'utf8');
}

/** 由 duration_s / wpm / beats 推导字数与节奏预算。 */
export function deriveBudget(episode) {
  const duration = Number(episode?.duration_s ?? EPISODE_DEFAULTS.duration_s);
  const wpm = Number(episode?.wpm ?? EPISODE_DEFAULTS.wpm);
  const beats = Number(episode?.beats ?? EPISODE_DEFAULTS.beats);
  const chars = Math.round((duration / 60) * wpm);
  // 图片张数默认跟节拍走,但允许单独指定 —— 对标正文实测是 4 张,与叙事节拍不是 1:1
  const images = Number(episode?.visual?.images) > 0 ? Number(episode.visual.images) : EPISODE_DEFAULTS.visual.images;
  const warnings = [];
  const [dLo, dHi] = MEASURED_BAND.duration_s;
  if (duration < dLo) warnings.push(`时长 ${duration}s 低于已验证下限 ${dLo}s:短于既有样本，仅供参考；按实际主线安排内容`);
  // 🔴 2026-10-08 用户裁决:**没有时长硬限制**。旧文案"超出该赛道已验证的形态"是把 54s 当上限在拦,
  //    与裁决冲突(ep009 v4 就是 85s)。改成只说代价 + 提醒联动项。
  if (duration > dHi) {
    warnings.push(
      `时长 ${duration}s 高于对标实测区间上限 ${dHi}s(对标爆款 50~90s)—— `
      + '超长视频完播率可能承压,'
      + '请按本集素材模式复核正文素材数量与信息密度，避免单镜头停留过长。'
    );
  }
  const hit = MEASURED_BAND.wpm_bands.find((b) => wpm >= b.lo && wpm <= b.hi);
  if (!hit) {
    const desc = MEASURED_BAND.wpm_bands.map((b) => `${b.name} ${b.lo}~${b.hi}`).join(' / ');
    warnings.push(`语速 ${wpm} 字/分不在任何已验证档位(${desc})`);
  }
  return {
    duration_s: duration,
    wpm,
    beats,
    images,
    char_budget: chars,
    beat_seconds: Number((duration / beats).toFixed(1)),
    image_seconds: Number((duration / images).toFixed(1)),
    subtitle_cues_estimate: Math.round(duration / 2.1),
    warnings,
  };
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 找对标深看工具(bench.cjs)的位置。显式配置优先,其次是常见路径与环境变量。
 * 找不到就返回空串,由调用方给出清晰的补救指引 —— 不猜。
 */
export function detectBenchRoot(explicit) {
  const candidates = [
    explicit,
    process.env.GLM_BENCH_ROOT,
    path.join(SKILL_ROOT, '..', 'douyin-autopublish'),
    path.join(process.env.HOME || '', 'glm', 'douyin-autopublish'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'bench.cjs'))) return candidate;
  }
  return '';
}

export function projectDirs(root, table) {
  return (table?.project_dirs || []).map((rel) => path.join(root, rel));
}

function isFlagToken(str) {
  if (typeof str !== 'string') return false;
  if (str === '--') return true;
  if (str.startsWith('--') && str.length > 2) return true;
  if (str.startsWith('-') && str.length > 1 && !/^-?\d+(\.\d+)?%?$/.test(str)) return true;
  return false;
}

/** 极简 argv 解析:支持 --key value / --key=value / --flag / 位置参数。 */
export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const body = token.slice(2);
      if (body.includes('=')) {
        const [key, value] = body.split(/=(.*)/s);
        flags[key] = value;
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !isFlagToken(next)) {
          flags[body] = next;
          i += 1;
        } else {
          flags[body] = true;
        }
      }
    } else if (isFlagToken(token)) {
      const body = token.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !isFlagToken(next)) {
        flags[body] = next;
        i += 1;
      } else {
        flags[body] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}
