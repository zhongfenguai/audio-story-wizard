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
  // 2026-11-04 用户裁决：绿不是硬指标；窗口放宽到暖/绿/蓝 [20,240]。
  // 旧青绿 [150,190] 只保留在 faded-film-teal 皮肤预设里,供存量集回看。
  hue: [20, 240],         // 色相窗口(HSV，°)：暖 20–60 + 绿 60–160 + 蓝 160–240
  min_value: 0.28,        // 明度下限(0~1) —— 低于此整体发黑
  sat: [0.10, 0.70],      // 饱和区间 —— 下限排除近灰，上限排除荧光
  value_floor: 0.08,      // 参与统计的像素明度下限(暗帧剔除)
  min_sat_for_hue: 0.10,  // 参与色相统计的像素饱和下限(近灰像素色相无意义)
  max_spread: 220,        // 暖绿蓝大窗的最大跨度(°)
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

/**
 * C5 包装参数 allowlist（2026-10-26 对标账号A对照收尾,对照方案 §5-C）。
 *
 * 对标账号A的护城河是 **100% 恒定包装**：同账号连续两条的画布/快闪/水印/字幕/响度参数必须完全一致，
 * 任何分叉都是「观众看得出换了制作方」的破绽。这里枚举的是**包装键**；
 * 故意排除的是内容与制作键（bgm/sfx 曲目、voice 声口、素材量与色板、书目）——
 * 它们逐集变化是设计使然，不是分叉。
 *
 * 🔴 `flash_hold_s`（识别段书封停住时长）**故意排除**（2026-10-26 用户裁决「快闪时间固定就好，
 * 没那么复杂」）：它由本集**书名念白的长度**决定 —— 书名 7 字的集（ep035《不完满才是人生》
 * 念白 3.25–4.87s）比 4 字的集长 0.7s，强行拉平只会让书名念白溢出识别段、压到正文画面上。
 * **快闪本身的四把尺子仍锁死**：`flash_covers`（本数）/`flash_slot_s`（刀距）/
 * `flash_xfade_s`（转场）/`flash_black_s`（黑场）；这四项分叉才是"换了节奏"，C5 照拦。
 */
export const PACKAGING_KEYS = {
  visual: [
    'skin', 'size', 'canvas', 'content_ratio', 'motion', 'zoom', 'zoom_supersample',
    'dissolve_s', 'intro_dissolve_s', 'montage_s', 'intro_lead_s', 'intro_slogan', 'intro_slogan_s',
    'intro_word_s', 'intro_card_linger_s', 'intro_card_fade_s', 'flash_slot_s', 'flash_covers', 'flash_xfade_s',
    'flash_black_s', 'intro_style', 'flash_slots', 'flash_land_s',
    'grade', 'particles', 'particles_opacity',
    'bookplate', 'bookplate_mode', 'grain', 'vignette', 'intro_cover', 'intro_flash',
    'watermark', 'watermark_name', 'watermark_en', 'watermark_zh',
  ],
  subtitle: ['bilingual', 'max_chars', 'max_lines', 'progressive_char_s', 'progressive_fade_ms'],
  audio: ['target_lufs', 'tail_silence_s', 'tail_s'],
  publish: ['tags_classify'],
};

/**
 * 按 allowlist 抽出本集的**生效包装参数**：显式配置优先，缺键取 EPISODE_DEFAULTS。
 *
 * 缺键不是"没有这个参数"，而是"用默认值" —— 只比显式键会让「ep033 没写 "
 * intro_card_fade_s"、新集写了默认 1.05」这类同值配置误判成分叉(C5 假红)。
 */
export function packagingParams(episode = null) {
  const out = {};
  for (const [section, keys] of Object.entries(PACKAGING_KEYS)) {
    const src = episode?.[section] || {};
    const fallback = EPISODE_DEFAULTS[section] || {};
    for (const key of keys) {
      const value = src[key] !== undefined ? src[key] : fallback[key];
      if (value !== undefined) out[`${section}.${key}`] = value;
    }
  }
  return out;
}

/** 纯函数：两张包装参数表的差异清单（"key: a → b"），同参返回空数组。 */
export function packagingDiff(prev = {}, curr = {}) {
  const keys = [...new Set([...Object.keys(prev), ...Object.keys(curr)])].sort();
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return keys.filter((key) => !same(prev[key], curr[key]))
    .map((key) => `${key}: ${JSON.stringify(prev[key] ?? null)} → ${JSON.stringify(curr[key] ?? null)}`);
}

/** 对标账号A对照 C6b:人物素材配额。声明 color_window 的集默认 3(对照方案阈值);未声明的存量集 = 0(关)。 */
export function resolveMinPeople(episode = null) {
  const declared = episode?.visual?.min_people;
  if (declared !== undefined && declared !== null) return Math.max(0, Number(declared) || 0);
  return episode?.visual?.color_window ? 3 : 0;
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
  // 语录稿：书做封面/tag/报名书名（不引书中原句），“你”的判断句链做正文；旧模板只读兼容。
  script: { framework: 2, template: 'book-label', enforce_budget: true },
  // 停顿在单元处理后插入，时间轴以实际PCM样本装配。
  voice: {
    name: 'zh-CN-XiaoxiaoNeural', rate: '+4%',
    engine: 'voicestudio',
    profile_id: 'a7d55d25',
    mode: 'semantic',
    // 合成单元粒度:整句一单元(≤max_unit_chars 字);过长才按逗号打包
    max_unit_chars: 40,
    clause_gap: 0.18,
    speed: 0.9,
    guidance: 2.0,
    seed: 3,
    num_step: 32,
    gap: 0.12,
    tone: 'radio',
    pause_threshold: 0.45,
    pause_target: 0.25,
    pace: 0.85,
    sentence_overrides: [],
    pronunciation_overrides: [],
    unit_overrides: [],
    group_gap_pad: 0.20,
    min_sentence_gap: 0.30,
    max_per_group: 3,
    isolate_quotes: true,
  },
  // 模式与图片预算独立于文稿段数，候选不能触发自动切换。
  visual: {
    // 2026-10-30 用户口径:一个作品 = 1 条品牌开场视频 + 多张图 -> 正文默认纯图(static),不再掺实拍段
    mode: 'static',
    // ep033/ep034 定版:10 张正文摄影图 → 单镜停留 ≈5.8s,进对标账号A 4–8s 带。
    images: 10,
    min_image_count: 10,
    skin: 'faded-film-warm',
    color_palette: 'warm',
    // 对标账号A对齐(ep033/ep034):选料窗口 = 绿 70–160 + 蓝 160–240;C6 绿系闸独立按 [70,160] 判。
    // 2026-11-04 用户裁决：绿不是硬指标；窗口放宽到暖/绿/蓝，干净治愈由逐图明度/饱和 + 人工验收把关。
    color_window: [20, 240],
    max_spread: 220,
    min_people: 3,
    // 识别段"水墨浮现"淡入(2026-10-26 对标账号A逐帧对齐:其黑场后书封 ~1.1s 缓升,字先亮画面后清)
    intro_card_fade_s: 1.05,
    material_source: 'pool',
    motif_pack: 'river',
    // 图片包与视频包分工(2026-10-25 显式化):glm visual 视频取 motif_pack、图片取 image_pack。
    image_pack: 'example_pack',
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
    // legacy(旁白含报名段)不用;ritual(旁白无报名段)时=无声栏目卡时长。
    intro_lead_s: 1.4,
    intro_slogan: '今天分享的是',
    intro_slogan_s: 'auto',
    // 2026-10-25 对齐对标账号A节奏:栏目语说完后栏目卡多停的呼吸时长(对标账号A人声止于 1.1s、卡到 1.5s 才切)。
    intro_card_linger_s: 0.45,
    intro_word_s: 0,
    hook_text: [],
    hook_hold_s: null,
    // 2026-11-04 inkflow v3：全库统一开场（钩子 → 报名语 → 快闪 → 墨+书名字 → 书名卡 → 正文同镜）。
    // classic/drop 只读兼容；新集默认 inkflow，分集不再有开场配置权。
    flash_slot_s: 0.10,
    flash_covers: 11,
    flash_xfade_s: 0,
    flash_black_s: 0,
    flash_hold_s: 1.8,
    intro_style: 'inkflow',      // inkflow=统一开场;classic/drop 仅存量兼容
    flash_slots: null,           // drop 模式每张别人的书时长;inkflow 固定走 flash_slot_s
    flash_land_s: 1.00,          // inkflow/drop 墨段时长(秒)
    grade: 'film-faded-warm',
    particles: true,
    particles_opacity: 0.38,
    bookplate: true,
    // 固定开场**不在分集配置里**:它由 assets/brand/opening.json 统一规定(见 cli/lib/brand.mjs)。
    // 分集要覆盖品牌开场,必须显式 brand_override: true,否则管线忽略并告警。
    brand_override: false,
    // 2026-10-29 起默认「书封卡」(3D 书封 + 书名/作者),与参考图对齐;vinyl 黑胶保留为可选
    bookplate_mode: 'book3d',
    // 开场钩子族:A 评价式 / B 假设式 / C 断言式;auto = 按集数 A→B→C 轮换(2026-10-29 用户裁决)
    hook_family: 'auto',
    grain: 3,
    vignette: 'PI/9',
    // 开场调色/质感与正文分开(2026-11-02 用户反馈「开场比原片暗」):
    // 正文的 film-faded-* 是给静图做的「抬黑 + 压对比」,品牌实拍开场套上再叠亮度偏移
    // 就是净压暗。'auto' = 品牌固定开场用 none,没有品牌开场时才继承正文 grade。
    intro_grade: 'auto',
    // 正文的 vignette/grain 不再作用开场;要开场也有质感,显式写 'PI/12' / 3。
    intro_vignette: false,
    intro_grain: false,
    intro_cover: true,
    intro_flash: 'after_hook',
    watermark: true,
    watermark_name: '示例账号',
    watermark_en: '— SAMPLE READS BOOKS —',
    watermark_zh: '内容书评感悟 ｜ 示例账号',
  },
  // BGM淡出铺满留白，不额外生成纯静音尾窗。
  audio: {
    // ep033/034 实测 -14.88 / -15.21 LUFS:目标从旧 -14 收到 -15。
    target_lufs: -15,
    // 末级峰值压限阈值(dBFS):BGM 增益大的集可下调(ep034 +11dB → -6.5);默认 -4。
    peak_tamer_threshold_db: -4,
    tail_silence_s: 0,
    tail_s: 3.2,
    sfx: {
      // 片头音效默认关：riser 轰鸣会压在治愈系钢琴前奏和人声起音上(2026-10-23 ep033
      // 实案，0–2s 发闷发脏的根因)。要片头音效的集在 episode.yaml 显式配。
      intro: null,
      // 2026-11-04 v3：快闪保留逐刀 camera tick（用户 AB：比连续马达好）；
      // 墨散落点水滴默认关（用户判定“快闪结束那个特效声”难听的就是它）。
      // 连续马达 synth-yixi-match 只作备选，不再进默认。
      cover: null,
      cover_volume: 0.6,
      cover_mode: 'per-slot',
      cover_tail_s: 0,
      cover_fade_out_s: 0.25,
      tick: 'camera-click-1434.mp3',
      tick_volume: 0.8,
      card: null,
      card_volume: 1.0,
      volume: 0.7,
    },
    bgm: {
      track: 'old-old-love-1038.mp3',
      // 默认曲 old-old-love 的当前定标值（manifest 0.60，2026-10-26 全库目标比例
      // 压到 -17.0dB 后重算）；--no-random-bgm 也走这里。改定标后必须同步这一处，
      // 否则新集起手就与清单分叉、`glm bgm check` 会报 volume 不一致。
      volume: 0.60,
      // 素材级预增益(dB)：曲库里电平差最大 18dB，volume 夹在 [0.01,1] 补不回来。
      // 不要手填 —— `glm bgm use <id>` 会从 assets/bgm/manifest.json 带入定标值。
      gain_db: 0,
      // 2026-10-26 用户裁决：BGM 全程平稳，快闪/书名段不再抬升。
      // 旧集 ep033/034 的 8/3、5/2 保留在原 yaml；新集与 bgm use 默认 0/0，逐集可覆盖。
      ritual_swell_db: 0,
      ritual_flash_boost_db: 0,
      tail_devoice: [300, 3000],
      tail_devoice_xf: 0.5,
      tail_fade_lead: 0.0,
      tail_fade_dur: 3.0,
    },
  },
  subtitle: {
    // ep033/034 成片为中文单语(EN 轨只有 Style,无 Dialogue);双语需本集显式打开。
    bilingual: false,
    max_chars: 12,
    // 2026-11-03 用户裁决：全库统一**单行**字幕（单幕最多一行，超长按标点拆条）。
    // 旧默认 2 行会让 13~24 字的整句单元两行硬塞；单行后这些句子走标点拆句，每条 ≤12 字。
    max_lines: 1,
    progressive_char_s: 0.09,
    progressive_fade_ms: 90,
  },
  publish: {
    platform: 'douyin',
    // 与 autopublish/copy.cjs 的 DOUYIN_PINNED_TAGS 同源(2026-10-24 晚二次对齐):固定四词=对标账号A
    // 61 条高频槽(读书分享 96%/文字共鸣 86%/文学 81%/情感共鸣 63%);作者名撤出话题(对标 0/61)。
    tags_classify: ['读书分享', '文字共鸣', '文学', '情感共鸣'],
    tags_exp: [],
    // 固定发布时段：两边统一 18:00（17:00–20:00 时段内）
    channels_window: '18:00',
    window: '18:00',
    cover_style: 'video-frame',
    cover_source: '',
    // ep033/034 定版:标准品牌常驻帧 = 6.5s(书名卡+水印在场、书封段已结束)。
    // 开场参数变动后以 `cover --candidates` 打印的 bookCoverEnd 为准;落进书封段会被硬拦。
    cover_frames: { vertical:{at:6.5,crop:null}, horizontal:{at:6.5,crop:null} },
  },
  tools: { bench_root: '' },
};
/**
 * 标签三槽 → 最终发布标签(2026-10-10 框架,槽位说明见 EPISODE_DEFAULTS.publish;
 * 2026-10-24 对齐对标账号A:固定四词 + 书名压轴,作者名撤出话题)。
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
    [...(classify || []), ...(exp || []), book.name].filter(Boolean),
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
    visual: structuredClone(EPISODE_DEFAULTS.visual),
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
