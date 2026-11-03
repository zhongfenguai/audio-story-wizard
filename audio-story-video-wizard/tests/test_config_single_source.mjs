/**
 * 配置单一真源 + 开场文字/切句判据的护栏(2026-10-11 立)。
 *
 * 跑法:node audio-story-video-wizard/tests/test_config_single_source.mjs
 *
 * ── 为什么要有这个文件 ──────────────────────────────────────────────
 * `glm init` 写 `episode.yaml` 的来源是 `defaultEpisode()` → `EPISODE_DEFAULTS`
 * (cli/lib/project.mjs);而 `assets/episode-template.yaml` **代码从不读**
 * (只在 `saveEpisode` 的表头注释里被提到)。于是"模板里写的键"与"init 真写出来的键"
 * 是两套清单,**没有任何东西查它们是否一致** —— 同一道缝一天内放跑三次功能:
 *
 *   · `voice.engine` 不在 DEFAULTS  ⇒ ep017/ep018 静默走 edge-tts(音色与已发布三集完全不同);
 *   · `visual.hook_text` 不在 DEFAULTS ⇒ ep017/018/019 开场钩子白字**整段不画**;
 *   · `audio` 块**整个**不在 `defaultEpisode` ⇒ 新集没有 bgm/sfx/tail(全片死寂、句间没垫乐)。
 *
 * 三次都**不报错**:`glm voice`/`glm assemble` 照样成功。所以这里用 node 直接调
 * `defaultEpisode()` 拿真值,把"模板 ⊇?"变成可执行的判据。
 *
 * ⚠️ 护栏盯**结论 + 具体值**(既有的两次实案证明:把错值钉进护栏反而改不动)——
 *    所以既查"键在不在",也查几个刚修过的值别被改回去。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../cli/lib/yaml.mjs';
import { defaultEpisode, EPISODE_DEFAULTS, PACKAGING_KEYS, deriveBudget } from '../cli/lib/project.mjs';
import { productionSpeechMode } from '../cli/lib/speech-plan.mjs';
import { voiceGenerationInputs } from '../cli/lib/voice-artifact.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const TEMPLATE = path.join(ROOT, 'assets', 'episode-template.yaml');
const CLI = fs.readFileSync(path.join(ROOT, 'cli', 'lib', 'commands.mjs'), 'utf8');
const MEDIA = fs.readFileSync(path.join(ROOT, 'cli', 'lib', 'media.mjs'), 'utf8');
const SCRIPT = fs.readFileSync(path.join(ROOT, 'scripts', 'voicestudio_tts.py'), 'utf8');
const RUNBOOK = fs.readFileSync(path.join(ROOT, 'references', 'production-runbook.md'), 'utf8');

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}

// 模板里**故意**不进 DEFAULTS 的键:每条都必须写清理由,空着就说明该补进 DEFAULTS。
const TEMPLATE_ONLY = {
  'publish.cover': '发布封面目前只走 `glm cover` 命令行,尚未接入 episode.yaml 读取',
  'publish.tags': '老格式别名(现役是 tags_classify/tags_exp),buildTags 兼容读取',
};

function flatten(obj, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...flatten(v, key));
    else out.push(key);
  }
  return out;
}

const tpl = parseYaml(fs.readFileSync(TEMPLATE, 'utf8'));
const def = defaultEpisode('ep999', '标题占位');

// ── 1. 模板里的键,defaultEpisode 都得写出来(否则新集静默少一块配置)──────
{
  const allowed = (key) => Object.keys(TEMPLATE_ONLY)
    .some((p) => key === p || key.startsWith(`${p}.`));
  const missing = [];
  for (const key of flatten(tpl)) {
    const val = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), def);
    if (val === undefined && !allowed(key)) missing.push(key);
  }
  check('模板的每个键,glm init 都写得出', missing.length === 0,
    `缺:${missing.join(', ')} —— 这些键写进模板但 init 不写,新集等于没有`);
}

// ── 1b. 模板值 = glm init 真值(防"键在、值漂")────────────────────────
{
  const EXAMPLE_ONLY = new Set(['episode', 'title', 'voice.profile_id']);
  const drift = [];
  const walk = (a, b, prefix = '') => {
    for (const [k, av] of Object.entries(a || {})) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (EXAMPLE_ONLY.has(key)) continue;
      const bv = key.split('.').reduce((o, part) => (o == null ? undefined : o[part]), def);
      if (av && typeof av === 'object' && !Array.isArray(av)) walk(av, bv, key);
      else if (JSON.stringify(av) !== JSON.stringify(bv)) {
        drift.push(`${key}: 模板 ${JSON.stringify(av)} ≠ 默认 ${JSON.stringify(bv)}`);
      }
    }
  };
  walk(tpl, def);
  check('模板值与 EPISODE_DEFAULTS 一致(除刻意示例字段)', drift.length === 0,
    `${drift.join('; ')} —— 模板与 init 两套值又分叉了`);
}

// ── 2. 三个"静默丢过"的值/键,别再被改回去 ────────────────────────────
{
  check('DEFAULTS.visual.hook_text 存在(空数组 = 代码按旁白首句推导)',
    Array.isArray(EPISODE_DEFAULTS.visual.hook_text) && EPISODE_DEFAULTS.visual.hook_text.length === 0,
    'hook_text 不在 DEFAULTS ⇒ glm init 写不出 ⇒ 开场白字整段不画(ep017/018/019 实案)');
  check('DEFAULTS.visual.hook_hold_s === null(= 自动取第一句实测时长)',
    EPISODE_DEFAULTS.visual.hook_hold_s === null,
    '写死数字会在第一句变长/变短后错位(字比声音早消失)');
  check('defaultEpisode 带 audio 块', def.audio && Object.keys(def.audio).length > 0,
    'audio 块不在 defaultEpisode ⇒ 新集没有 bgm/sfx/tail(全片死寂,旧 check 只漏出下游症状)');
  check('audio.tail_s 进 DEFAULTS', Number(EPISODE_DEFAULTS.audio.tail_s) > 0,
    '只在模板里 ⇒ init 写不出 ⇒ 新集只吃代码里硬编码的 1.5s,而现役集都是 3.2s');
  check('bgm.track 与模板同源(old-old-love-1038)',
    EPISODE_DEFAULTS.audio.bgm.track === 'old-old-love-1038.mp3',
    'DEFAULTS 落后于模板 ⇒ init 出来的新集拿错曲子');
  check('sfx.intro 默认关闭(ep033 实案:riser 撞治愈系前奏)',
    EPISODE_DEFAULTS.audio.sfx.intro === null,
    '默认开片头音效 ⇒ 每个新集都会复刻 ep033 的 0–2s 发闷问题;要音效的集显式配');
  check('bgm 自带去人声三项(模板已定为默认)',
    Array.isArray(EPISODE_DEFAULTS.audio.bgm.tail_devoice)
    && EPISODE_DEFAULTS.audio.bgm.tail_fade_lead === 0,
    '新集不带 tail_devoice ⇒ 结尾 BGM 人声哼唱会露出来');
  check('script.enforce_budget 进 DEFAULTS', EPISODE_DEFAULTS.script.enforce_budget === true);
  check('inkflow 快闪保留逐刀 tick，落点水滴默认关',
    EPISODE_DEFAULTS.audio.sfx.cover === null
    && EPISODE_DEFAULTS.audio.sfx.cover_mode === 'per-slot'
    && EPISODE_DEFAULTS.audio.sfx.tick === 'camera-click-1434.mp3'
    && EPISODE_DEFAULTS.audio.sfx.card === null,
    '用户 AB：逐刀 tick 保留；连续马达不如它；水滴落点是“难听”的那一下，默认关');
  check('inkflow 墨层不再读分集配置（ink_transparent/ink_blackout_s 已退休）',
    !('ink_transparent' in EPISODE_DEFAULTS.visual)
    && !('ink_blackout_s' in EPISODE_DEFAULTS.visual)
    && !PACKAGING_KEYS.visual.includes('ink_transparent')
    && !PACKAGING_KEYS.visual.includes('ink_blackout_s'),
    '墨层渲染完全由 inkCloudFieldClip/drop fog 固定参数决定；分集写这两个键也不会生效，只会误导');
  check('快闪书封亮度归一（coverYAvg + lutyuv 目标 90）',
    CLI.includes('function coverYAvg(')
    && CLI.includes("lutyuv=y='clip(val*"),
    '书封 YAVG 65↔170 会爆闪；必须逐本把 Y 拉到 90 附近，本数/刀距不变');
  check('旧放映机床缺声部会失败(存量兼容)', CLI.includes('function requireFlashVoices(')
    && CLI.includes('快闪三声部不完整'));
  check('visual.watermark 进 DEFAULTS 且默认为 true',
    EPISODE_DEFAULTS.visual.watermark === true
    && EPISODE_DEFAULTS.visual.watermark_name === '示例账号'
    && EPISODE_DEFAULTS.visual.watermark_en === '— SAMPLE READS BOOKS —'
    && EPISODE_DEFAULTS.visual.watermark_zh === '内容书评感悟 ｜ 示例账号',
    'watermark 配置未进 DEFAULTS 导致新集无法继承底座品牌水印');
  check('media.mjs 有 WATERMARK_STYLE 且 buildAss 生成水印样式',
    MEDIA.includes('export const WATERMARK_STYLE')
    && MEDIA.includes('Style: WM_EN,')
    && MEDIA.includes('Style: WM_ZH,'));
  check('发布时段固定为视频号 18:00 / 抖音 18:00',
    EPISODE_DEFAULTS.publish.channels_window === '18:00'
    && EPISODE_DEFAULTS.publish.window === '18:00',
    '发布时段改回旧值会与实际排期不一致');
}

// ── 2b. ep033/ep034 黄金口径:新集默认必须复刻终品 ─────────────────────
{
  const v = EPISODE_DEFAULTS.visual;
  check('画面: 10 图 / 暖皮 / 绿蓝窗 / 人物 3 / 视频与图片包分工',
    v.images === 10 && v.min_image_count === 10
    && v.skin === 'faded-film-warm' && v.grade === 'film-faded-warm'
    && v.color_palette === 'warm'
    && JSON.stringify(v.color_window) === JSON.stringify([20, 240])
    && v.max_spread === 220 && v.min_people === 3
    && v.motif_pack === 'river' && v.image_pack === 'example_pack',
    'ep033/034 的素材口径没进 DEFAULTS ⇒ 新集又回到 8 图/青绿/暖金');
  check('开场: inkflow 11 本 / 0.10s 刀 / 无黑场 / 墨 1.0s',
    v.intro_style === 'inkflow'
    && v.flash_covers === 11 && v.flash_slot_s === 0.10
    && v.flash_xfade_s === 0 && v.flash_black_s === 0
    && v.flash_land_s === 1.0
    && v.flash_hold_s === 1.8 && v.intro_card_fade_s === 1.05
    && v.intro_card_linger_s === 0.45
    && v.intro_lead_s === 1.4 && v.intro_flash === 'after_hook',
    '开场参数没跟 inkflow 标准 ⇒ C1/C3/C4/C7 直接红');
  check('音频: target_lufs -15 / 峰值压限在 audio 顶层',
    EPISODE_DEFAULTS.audio.target_lufs === -15
    && EPISODE_DEFAULTS.audio.peak_tamer_threshold_db === -4
    && EPISODE_DEFAULTS.audio.bgm.peak_tamer_threshold_db === undefined,
    'ep034 把 peak_tamer_threshold_db 写在 audio 顶层,代码也读顶层;留在 bgm 下等于静默失效');
  check('BGM 仪式动态进 DEFAULTS',
    EPISODE_DEFAULTS.audio.bgm.ritual_swell_db === 0
    && EPISODE_DEFAULTS.audio.bgm.ritual_flash_boost_db === 0,
    '新集 BGM 默认不是 0/0 ⇒ 会重新抬快闪/书名段；新标准是全程平稳');
  check('字幕默认中文单语',
    EPISODE_DEFAULTS.subtitle.bilingual === false,
    'ep033/034 是中文单语;默认 true 会让新集无声卡在双语待译');
  check('封面标准品牌帧 6.5s',
    EPISODE_DEFAULTS.publish.cover_frames.vertical.at === 6.5
    && EPISODE_DEFAULTS.publish.cover_frames.horizontal.at === 6.5,
    'ep033/034 封面都取 6.5s;默认 null 会让批量出片卡在人工选帧');
  check('发布标签四词 + 书名压轴',
    JSON.stringify(EPISODE_DEFAULTS.publish.tags_classify)
      === JSON.stringify(['读书分享', '文字共鸣', '文学', '情感共鸣'])
    && EPISODE_DEFAULTS.publish.tags_exp.length === 0,
    '旧三词/作者名话题已在 2026-10-24 退役');
}

// ── 3. 开场白字:推导兜底必须在,且是"画面字 = 旁白字" ──────────────────
{
  check('commands.mjs 有 hookTextOf(缺省从旁白首句推导)', CLI.includes('function hookTextOf('));
  check('推导函数被渲染处调用(不是只定义不用)',
    CLI.includes('hookTextOf(episode, leadTiming)'), '铺垫段还在直接读 episode.visual?.hook_text');
  check('白字时长走 hookHoldOf(不再写死 2.6)',
    CLI.includes('function hookHoldOf(') && !CLI.includes('hook_hold_s ?? 2.6'),
    '又写死兜底 ⇒ 第一句变长/变短后字比声音早消失');
}

// ── 4. 字幕屏蔽窗口:只盖"画面上已有大字"的三段 ────────────────────────
{
  check('media.mjs buildAss 支持 suppress 窗口', MEDIA.includes('suppress = null'),
    '又退回单一 subtitleFrom 标量 ⇒ 没法只屏蔽大字那几秒');
  check('commands.mjs 有字幕屏蔽窗口的唯一口径函数',
    CLI.includes('function subtitleSuppressWindows('));
  check('屏蔽窗口 = 开场/报名段(inkflow 从 0s 起,classic 从报名起)',
    CLI.includes('const signupEnd = Math.max(')
      && CLI.includes('const suppressFrom = layout.inkflowMode ? 0 : layout.leadS')
      && CLI.includes('windows.push([suppressFrom, signupEnd])')
      && !CLI.includes('const hookFrom = 0; // 钩子先行:白字从 0s 画起'),
    '屏蔽范围改成整个片头或只盖栏目语 ⇒ 报名段书名会露出底边字幕/或正文钩子被误伤');
  // 2026-11-04 hook-first:inkflow 钩子走视频层，底边字幕整体从 0s 让位；
  // 不再额外把 [0, leadS) 切成另一个独立窗口（那是 2026-10-30 旧设计）。
  check('不额外把前置钩子段切成独立屏蔽窗',
    !CLI.includes('windows.push([0, Math.max(0, Number(layout.leadS) - 0.05)])'),
    '钩子段被切成独立窗口 ⇒ 与 inkflow 整体 0s 让位重复/口径漂移');
  check('开场无字判据不再豁免前置钩子段',
    !CLI.includes('isPreRollGap'),
    '钩子段豁免复活 ⇒ 字幕没烧到钩子上也判不出来');
  check('字幕框架默认单行(max_lines: 1)',
    EPISODE_DEFAULTS.subtitle.max_lines === 1,
    '默认两行 ⇒ 13~24 字整句又被两行硬塞(2026-11-03 用户裁决统一单行)');
  check('cmdSubtitle 传的是窗口而不是整个片头',
    !CLI.includes('subtitleFrom: introHeadS') && CLI.includes('suppress,'),
    'subtitleFrom: introHeadS = 一刀切整个开场');

  // ── 4b. 开场只此一套:报名段先行(2026-10-26 ep033/034 定版)──
  check('开场只此一套:报名先行分支(book_emotion_intro)已删',
    !CLI.includes('book_emotion_intro'),
    '报名先行分支复活 ⇒ 又出现两套开场范式');
  check('显式关快闪时不要求书封(intro_flash:false 可用)',
    CLI.includes('flashWanted && realCovers.length < 2'),
    '关掉快闪的集仍被书封硬门槛拦住');
  check('正文钩子按报名段之后解析(与 script 共用 bookLabelHookCues)',
    CLI.includes('bookLabelHookCues(episode, voiceTiming')
      && CLI.includes('signupFirst'),
    'check 又按"钩子=前两句"算 ⇒ 报名段会被误报成钩子慢');
}

// ── 5. 切句边界:全局最优分配(不再是逐边界掷硬币)────────────────────
{
  check('split_whole 用 DP 全局分配', SCRIPT.includes('def _dp_bounds('));
  check('DP 逐边界窗口约束(防候选少时硬塞远静音)', SCRIPT.includes('allowed = [[')
    && SCRIPT.includes('_dp_bounds(cand, est, min_gap, allowed)'));
  check('DP 无解时有贪心兜底', SCRIPT.includes('def _greedy_bounds(')
    && SCRIPT.includes('if chosen is None:'));
  check('吸附窗仍 ≥ 0.8(别缩回去)', /def split_whole\([^)]*win=([\d.]+)/.test(SCRIPT)
    && Number(SCRIPT.match(/def split_whole\([^)]*win=([\d.]+)/)[1]) >= 0.8);
  check('切句偏差被打印出来(可复听定位)', SCRIPT.includes('分配误差'));
}

// ── 6. 新增的两条 check 判据必须在场 ──────────────────────────────────
{
  check('开场无字窗口判据在场', CLI.includes('开场文字覆盖 最长空档')
    && CLI.includes('一个字都没有'), '开场黑屏无字只能靠人眼发现(ep017/018/019 实案)');
  check('句级净语速/碎停判据在场', CLI.includes('句级净语速中位')
    && CLI.includes('碎停偏密'), '单句忽快忽慢、短停磕绊都没有判据');
}

// ── 7. 组内句边界的最小停顿(2026-10-11 立,用户「偶尔说话被连读」)─────────
{
  check('常量 MIN_SENTENCE_GAP_S 在场(= 0.45)',
    /MIN_SENTENCE_GAP_S = 0\.45/.test(SCRIPT), '下限没了 ⇒ 83.3s 那类"只剩 gap"会复发');
  check('split_whole 带出每刀吸到的静音时长(report)',
    SCRIPT.includes('report=None') && SCRIPT.includes('report.extend(sil)'),
    '报告缺失 ⇒ 装配层不知道缺多少,补不出下限');
  check('装配按 max(gap, 下限 − 实际静音) 补量',
    /g_gap = max\(a\.gap, a\.min_sentence_gap - s_len\)/.test(SCRIPT));
  check('min_sentence_gap 进 EPISODE_DEFAULTS',
    Number(EPISODE_DEFAULTS.voice.min_sentence_gap) > 0,
    '只在某一集 yaml 里 = ep010 intro_dissolve_s 的坑,新集照样没有');
  check('cmdVoice 传参 + 进 cache key',
    CLI.includes("'--min-sentence-gap'") && /hashInputs\('voice',[\s\S]{0,700}minSentenceGap/.test(CLI),
    '不进 cache key = 改了却命中旧产物 = 白改');
  check('句边界配置变化使配音生成指纹失效',
    voiceGenerationInputs({ min_sentence_gap: 0.45 }) !== voiceGenerationInputs({ min_sentence_gap: 0.6 }),
    '停顿配置必须绑定实际生成版本');
  check('判据与口径同源(下限失效会报)',
    CLI.includes('低于组内句边界下限') && /floorS > 0 && min < floorS \* 0\.9/.test(CLI),
    '判据不读 min_sentence_gap ⇒ 把它关掉/失效了没人报,等于又靠人耳');
}

// ── 8. 本集覆盖不能反向改写框架默认 ────────────────────────────────────
{
  const first = defaultEpisode('example-a', '示例');
  first.duration_s = 80;
  first.subtitle.bilingual = true;
  const next = defaultEpisode('example-b', '示例');
  check('本集覆盖不污染后续新集默认', next.duration_s === EPISODE_DEFAULTS.duration_s && next.subtitle.bilingual === EPISODE_DEFAULTS.subtitle.bilingual);
  check('图片预算独立于段数', deriveBudget({ ...next, beats: 3 }).images === EPISODE_DEFAULTS.visual.images);
}

// ── 9. `glm voice` 幂等:重跑不能反复变速(2026-10-11 实案)──────────────
// `Cache` 只存元数据、**不存产物**;命中时磁盘上的 mp3 是上一轮**已经变速过**的那份。
// 而 `applyVoicePace` 原来写在 if/else **外面** ⇒ 每重跑一次 `glm voice` 就再 atempo 一次:
// ep019 实测 87.5s → 103.0s → 121.2s(每次 ×1.176),日志还一路打"命中缓存",完全看不出来。
{
  const iPut = CLI.indexOf('cache.put(key, { mp3');
  // 带分号 = 只匹配**调用点**(函数定义那行没有分号,`indexOf` 会先撞上它)
  const iPace = CLI.indexOf('applyVoicePace(mp3, srt, timing, pace, log);');
  check('缓存只在变速与时间轴同步完成后提交', iPut > iPace && iPace > 0,
    '缓存早于完整产物提交会把失败的后处理当成成功');
  check('命中缓存时明确跳过变速', CLI.includes('语速沉淀已在上一轮应用'),
    '命中支没有"跳过变速"的说明 ⇒ 下一个人会以为该补一次');
}

// ── 10. 摘抄句单独成组(2026-10-11 实证:组内串读)──────────────────────
// 同一句「馍分三等:「白、黄、黑,…」」:**3 句一组**合成 → ASR 听成"白黑黄黑"(多一个音节,用户听感
// "不流畅");**单独成组** → 正确读出"白黄黑"。同参数同模型,只差"组里/单独"。
{
  check('plan_groups 有"摘抄单独成组"', SCRIPT.includes('def plan_groups(sents, gaps, max_per_group=3, isolate_quotes=True)')
    && SCRIPT.includes("isolate_quotes and ('「' in sents[i] or '」' in sents[i])"),
    '规则没了 ⇒ 摘抄句又会被塞进多句组里串读');
  check('脚本有回滚开关', SCRIPT.includes("'--no-isolate-quotes'"));
  check('命令默认开启 + 传参', CLI.includes('EPISODE_DEFAULTS.voice.isolate_quotes')
    && CLI.includes("pyArgs.push('--no-isolate-quotes')"));
  check('进 DEFAULTS + cache key', Number(EPISODE_DEFAULTS.voice.isolate_quotes === true)
    && /hashInputs\('voice',[\s\S]{0,700}isolateQuotes/.test(CLI),
    '不进 cache key = 改了分组却命中旧产物(还是串读那版)');
  check('分组/切句变了 ⇒ 缓存代际 bump 到 v6', CLI.includes("'split-v6'"));
}

// ── 11. 短素材回绕要真的循环(2026-10-12 实案:视频流被静默截断)──────────
// 素材比"正文段长"短时,`takeClip` 只是逻辑上回绕到 0,而 `-ss 0 -i file -t dur` **不循环**
// ⇒ 那一段只有素材那么长 ⇒ 等步长 xfade 链后面每一刀落空 ⇒ 视频流断在第一个短段处
// (ep017:934 帧/31.1s 的画面 + 97.4s 的容器 ⇒ 整片 71% 冻帧)。
{
  check('takeClip 把 wrapped 带出来', /return \{ file, start, wrapped \};/.test(CLI),
    'wrapped 被丢掉 ⇒ 调用处不知道要循环');
  check('wrapped 的输入加 -stream_loop -1',
    CLI.includes('const clipInput = (p) => (p.wrapped ?')
    && CLI.includes("['-stream_loop', '-1']"),
    '回绕没生效 ⇒ 段会短 ⇒ 视频流被截断');
  check('只有一个取素材入口(就是 clipInput 自己)',
    (CLI.match(/\.start\.toFixed\(3\)/g) || []).length === 1,
    '还有裸 `-ss p.start -i p.file` 的入口(没循环 ⇒ 短素材那段会短)');
  check('判据能报"视频流被截断"', CLI.includes('视频流被截断')
    && MEDIA.includes('tail_s: Number(tailS.toFixed(2))'),
    'freezeStats 不带 tail_s / check 没有这条 ⇒ 截断只能靠 71% 冻帧那条歪打正着');
  check('runbook 记了成因与修法', RUNBOOK.includes('视频流被截断') && RUNBOOK.includes('stream_loop'),
    'runbook 没记 ⇒ 下一个人还会往 Ken Burns 上找');
}

// ── 12. 破折号必须断开(2026-10-12 实案:「一个都没有——闹钟关了」一口气读完)──
{
  check('split_sentences 把破折号当句末',
    /re\.split\(r'\(\?<=\[。！？!\?\.\.\.；;—–―\]\)/.test(SCRIPT)
      || SCRIPT.includes('—–―])'),
    '破折号不在切句集里 ⇒ 整句一口气读完,而字幕侧早就断了(两边口径不一致)');
  check('runbook 以统一计划定义破折号边界',
    RUNBOOK.includes('破折号') && RUNBOOK.includes('speech-plan.json'),
    '配音和字幕必须共享朗读计划');
}

// ── 13. 跨层切句口径一致(2026-10-12 立,破折号实案的通用化)──────────────
// 同一份稿子有**两条切分链**:配音(`voicestudio_tts.split_sentences`)与字幕
// (`media.mjs::splitChineseCue` 的 BREAK_AFTER)。它们对"哪些标点算句末"的答案
// **必须一致** —— 否则会出现「配音在这里停了、字幕那一行却没断」(ep017 破折号实案:
// 配音一口气读完、字幕只把破折号换成了空格 —— 看着像断,其实两边都没断)。
// 反向不要求:字幕还会按 maxChars 断,那是显示层的自由。
{
  const tts = SCRIPT.match(/\(\?<=\[([^\]]+)\]\)/);
  const sub = MEDIA.match(/const BREAK_AFTER = \/\[([^\]]+)\]\//);
  check('能从两边源码里取到切句集', Boolean(tts && sub),
    '取值正则失效(切句集被改写法?)');
  if (tts && sub) {
    const missing = [...tts[1]].filter((ch) => !sub[1].includes(ch));
    check('配音会断的地方,字幕也必须断', missing.length === 0,
      `字幕的 BREAK_AFTER 里缺这些:${JSON.stringify(missing.join(''))}`
      + ' —— 会出现"配音停了、字幕没断"的跨层不一致');
  }
}

// ── 14. 开场保真 + 母带色彩标签(2026-11-02 立)─────────────────────────
// ep043 实案:开场在 grade 后又叠 eq=brightness=-0.06,全片暗角再作用到开场,
// 成片平均亮度 83 vs 原片 105(-21%)。钉住三件事,防止下次改画面时又叠回去:
//   ① 开场默认不套正文 grade/暗角/颗粒;② 开场实拍不做 4.2x 超采样;
//   ③ 母带必须 bt709/tv,且 VUI 三件套写实。
{
  const v = EPISODE_DEFAULTS.visual;
  check('开场调色默认 auto(品牌实拍→none)', v.intro_grade === 'auto',
    '开场又会继承正文的 film-faded-* ⇒ 品牌实拍被抬黑压对比');
  check('开场默认不叠暗角/颗粒', v.intro_vignette === false && v.intro_grain === false,
    '正文的 vignette/grain 会重新压到开场');
  check('开场不再叠额外亮度偏移', !/eq=brightness=-0\.0[68]:saturation=0\.9[02]/.test(CLI),
    '开场又出现 -0.06/-0.08 压暗');
  check('实拍开场不做超采样', CLI.includes('introIsVideoSrc') && CLI.includes('cardIsVideoSrc'),
    '开场/书名开窗又把 1080 源放大到 4536 宽');
  check('母带输入归一到 bt709/tv',
    CLI.includes('out_range=tv:in_color_matrix=auto:out_color_matrix=bt709'),
    '母带会退回 pc/bt601');
  check('母带 VUI 写实 primaries/transfer',
    CLI.includes('colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv'),
    'ffprobe 会再显示 unknown');
  // 2026-11-02 用户拍板:母带最后一级统一提亮(三档小样取中)。两个分支(end_card 有无)
  // 都必须过 MASTER_LIFT,值也钉死 —— 要改档位先过用户。
  check('母带统一提亮挂在最后一级',
    CLI.includes('${colorNorm},${MASTER_LIFT}[vout]'),
    '母带又会退回未提亮的暗版');
  check('提亮档位钉在 gamma=1.12(用户拍板的中档)',
    MEDIA.includes("MASTER_LIFT = 'eq=gamma=1.12:saturation=1.02'"),
    '档位被人动了 —— 要改先过用户');
  check('模板暴露开场调色键',
    fs.readFileSync(TEMPLATE, 'utf8').includes('intro_grade'),
    '新集看不到这个开关');
}

console.log(failed ? `\n${failed} 项未过` : '\n全部通过');
process.exit(failed ? 1 : 0);
