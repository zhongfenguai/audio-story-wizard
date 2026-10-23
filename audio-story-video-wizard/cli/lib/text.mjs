/**
 * 文稿层:SCRIPT.md 的解析、校验与模板生成。
 *
 * 纪律:能机器判定的都写成断言(字数/节拍数/禁用开场句/CTA 词),
 * 不留给"Agent 记得"。
 */

import { splitChineseCue, bookEmotionHookCues } from './media.mjs';
import { buildTags, EPISODE_DEFAULTS } from './project.mjs';

export function cjkCount(text) {
  return (String(text).match(/[\u4e00-\u9fff]/g) || []).length;
}

/** 去掉 markdown 装饰,得到可以直接喂 TTS 的纯旁白。 */
export function plainText(text) {
  return String(text)
    // 🔴 HTML 注释不是旁白(2026-10-10 ep014 踩坑)。
    //    注释写在 `### 节拍 N` **段内**时,旧实现只会剥 markdown 装饰,注释正文被原样喂给 TTS ——
    //    静默、不报错,那一轮 356 字 → 444 字 / 26 句 → 32 句 / 79.6s → 117.8s,配音白跑 5 分钟。
    //    正解是注释写在第一个 `### 节拍` 之前(与骨架自带的「预算」注释同位置);这里兜底剥离。
    //    必须放在最前:多行注释要整块吃掉,后面的 `^#{1,6}` 等按行规则才不会被注释里的内容干扰。
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*]\s+/gm, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('');
}

/**
 * 解析 SCRIPT.md。
 * 结构约定:
 *   ## 发布信息 (不进旁白)
 *   ## 旁白
 *   ### 节拍 N · 标题
 *   <正文>
 */
export function parseScript(markdown) {
  const lines = String(markdown).replace(/\r/g, '').split('\n');
  const meta = {};
  const beats = [];
  let section = null;
  let current = null;

  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      section = h2[1];
      current = null;
      continue;
    }
    const h3 = line.match(/^###\s+(.+?)\s*$/);
    if (h3 && section && section.includes('旁白')) {
      current = { title: h3[1], lines: [] };
      beats.push(current);
      continue;
    }
    if (section && section.includes('发布信息')) {
      const bullet = line.match(/^[-*]\s*(.+?)\s*[:：]\s*(.+?)\s*$/);
      if (bullet) meta[bullet[1]] = bullet[2];
      continue;
    }
    if (current) current.lines.push(line);
  }

  const parsed = beats.map((beat, index) => {
    const raw = beat.lines.join('\n').trim();
    const text = plainText(raw);
    return { index: index + 1, title: beat.title, raw, text, chars: cjkCount(text) };
  });

  return {
    meta,
    beats: parsed,
    narration: parsed.map((b) => b.text).join(''),
    chars: parsed.reduce((sum, b) => sum + b.chars, 0),
  };
}

/**
 * 文笔体检 —— 把"说书感"变成可机检的数,而不是靠感觉。
 *
 * 单位用的是**字幕行**(复用与 SUBTITLE 相同的断句器预测观众实际会看到的行),
 * 因为对标字幕几乎不带标点,按标点切句切不开,指标会失真。
 *
 * 阈值来自 5 条对标逐字稿实测(剔除开场快闪段)。
 */
export function analyzeProse(narration, maxChars = 12) {
  const text = String(narration);
  const sentences = text.split(/[。！？!?]/).map((s) => s.trim()).filter(Boolean);
  const lines = [];
  for (const sentence of sentences) lines.push(...splitChineseCue(sentence, maxChars));
  const joined = lines.join('');
  const chars = cjkCount(joined);
  const perK = chars > 0 ? chars / 1000 : 1;

  // 行长均匀度:相邻两行长度接近的比例。对标正文实测中位 60.5%。
  //
  // ⚠️ 这个数**只作参考,不当判据** —— 实测发现它主要反映的是断句器而不是写作者:
  // 断句器会贪心合并短碎片,天然把行长拉均匀,所以参差的输入也能拿到 0.6+。
  // 试过拿它当门,结果为一条"故意写得很参差"的样本也判合格 —— 那是自欺,已撤下。
  let balanced = 0;
  for (let i = 1; i < lines.length; i++) {
    const a = cjkCount(lines[i - 1]);
    const b = cjkCount(lines[i]);
    if (a >= 4 && b >= 4 && a <= 20 && b <= 20 && Math.abs(a - b) <= Math.max(a, b) * 0.35) {
      balanced += 1;
    }
  }
  const denom = Math.max(lines.length - 1, 1);
  const count = (re) => (joined.match(re) || []).length;

  return {
    lines: lines.length,
    chars,
    avg_line_chars: lines.length ? Number((chars / lines.length).toFixed(1)) : 0,
    balance_rate: Number((balanced / denom).toFixed(3)),
    you_per_k: Number((count(/你/g) / perK).toFixed(1)),
    wo_per_k: Number((count(/我/g) / perK).toFixed(1)),
    digit_per_k: Number((count(/[0-9一二三四五六七八九十百千万]/g) / perK).toFixed(1)),
  };
}

/**
 * 单集对标里常见的画面选材要求 —— 写作包不承接。
 *
 * 2026-10-20 ep031 实案：BENCHMARKS 的「学/避」里写了“本集素材优先选火、手、
 * 背影、驯鹿”，`script --pack-only` 原样抄进写作包，后续阶段又把它当成选材
 * 条件，最后报“匹配度低、要换料”。画面只按 style-pack 第 3 层判，不按书中
 * 元素或逐句旁白匹配；这里在抽取边界直接剔除。
 */
const VISUAL_SELECTION_RE = /(本集|全片|正文).{0,6}(素材|镜头).{0,8}(必须|优先|只能|需要|禁用|不用)|视觉母题|素材锚点|(素材|画面|镜头|影像).{0,10}匹配度|匹配度.{0,10}(素材|画面|镜头|影像)|(画面|素材).{0,6}(必须|优先).{0,8}(出现|选|用)/;

/**
 * 从 BENCHMARKS.md 里抽出「学 / 避 决策」小节。
 *
 * 对标从"门控"降级为"输入"之后,必须真的被写作包消费掉 ——
 * 否则它在流程里就是个占位符(之前只往包里塞了一句"已抓取 N 份证据")。
 *
 * 只承接写作、结构与发布结论；命中 `VISUAL_SELECTION_RE` 的画面选材条件
 * 会被剔除，并通过 `onVisualSelection` 交给调用方提示。
 */
export function extractBenchmarkNotes(markdown, { onVisualSelection } = {}) {
  const text = String(markdown);
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,3}\s*\d*\.?\s*学\s*[/、]\s*避/.test(l));
  if (start < 0) return '';
  const out = [];
  for (let i = start; i < lines.length; i++) {
    if (i > start && /^##\s/.test(lines[i])) break;
    out.push(lines[i]);
  }
  const kept = [];
  const dropped = [];
  for (const line of out) {
    if (VISUAL_SELECTION_RE.test(line)) dropped.push(line);
    else kept.push(line);
  }
  if (dropped.length && onVisualSelection) onVisualSelection(dropped);
  return kept.join('\n').trim();
}

const CTA_PATTERNS = [
  { re: /点(个)?关注/, why: '喊关注' },
  { re: /双击|点赞|点个赞/, why: '喊点赞' },
  { re: /评论区|扣个?[一1]/, why: '求评论(见写手规则的口播禁用项)' },
  // 同时覆盖“转给”和“转发给”，避免漏掉口语CTA。
  { re: /转发?给|分享给身边/, why: '喊转发(见写手规则的口播禁用项)' },
];

// 只拦开场的具体套话，不把正常提问或原句开场一并禁用。
const GENERIC_OPENER_PATTERNS = [
  { re: /你有没有过?这样的?(时刻|时候|经历)/, why: '泛化共鸣问句开场' },
  { re: /你是否也?曾经/, why: '泛化共鸣问句开场' },
  { re: /有没有那么?一刻/, why: '泛化共鸣问句开场' },
];

/** 开场数字、时间与书名仅作具体锚的参考信号，见 references/opening-hooks.md。 */
const OPENING_ANCHOR_PATTERNS = [
  // 数字/时间：十七年、四十岁、三天、晚上十一点 —— 外部证据里最省力的"接口"。
  // ⚠️ 量词只留**时间/长度**类,刻意排掉「句/个/次/张/间」。实测踩过两轮:
  //   ① 首版把「句」收进来 → 「一句话」被判成具体锚,而它恰恰是海螺社点名的那类抽象套话,判据当场失效;
  //   ② 「点」是后补的 → 漏掉「晚上十一点」这种**本身就是具体场景**的钩子(ep003 被误报)。
  // 收窄的代价是漏报(如「一顶帽子」「一间旅馆」不被算锚),方向是对的:
  //   这条只判 warning,宁可少报也不能乱报 —— 误报几次就没人再看它了。
  { re: /[一二三四五六七八九十百千万两\d]+(年|岁|天|夜|月|点|分钟|小时|公里|块钱)/, why: '数字/时间' },
  { re: /《[^》]{1,24}》/, why: '书名' },
];

const BANNED_PATTERNS = [
  { re: /这得是多.{0,8}的灵魂/, why: '对标账号的账号标识句(禁用原句与近似变体)' },
  // 升华式/预告式收尾。三重独立依据:①对标 5 条实测 0 次命中;
  // ②外部方法论(oh-story-claudecode 的 check-ai-patterns)把它列为 blocking 的 AI 结尾腔;
  // ③对标实际用的是回环(如「你好吗 / 我很好」),不是升华。
  { re: /终于(明白|懂得|知道|醒悟)/, why: '升华式收尾(章末总结体)' },
  { re: /才(刚刚)?开始[。!！]?$/, why: '预告式收尾(「……才刚刚开始」)' },
  { re: /命运的(齿轮|齿轮开始|獠牙)/, why: '抽象命运收束(AI 结尾腔)' },
  { re: /注定(无人入眠|不凡|不平凡)/, why: '升华式收尾(章末总结体)' },
];

/**
 * 低频金句句式 —— **限密度,不禁用**。
 *
 * 外部方法论(网文)把「不是A,而是B」列为最毒的 AI 句式;但对标实测它在 50 秒里
 * 最多出现 2 次,是全片最有力的落点装置。两者都对:**频次决定性质** ——
 * 几十万字里反复出现 = AI 指纹;50 秒里出现一两次 = 金句。
 * 所以判据取「超过对标上限才提醒」,而不是禁用。
 */
const PUNCHLINE_PATTERNS = [
  // ⚠️ 用**懒惰**量词,不能用贪婪:贪婪会把两次吞成一次(踩过 —— 3 次只数出 1 次);
  // 也不能把逗号排除在跨度外,因为对标那句本身就是「不是更大的房子,而是……」。
  { re: /不是[^。！？]{1,20}?而是/g, limit: 2, name: '不是A,而是B' },
  { re: /[^不]是[^。！？]{2,16}?不是/g, limit: 2, name: '是A,不是B' },
];

/**
 * 🔴 归属语 —— 2026-10-08 用户裁决,直接判 error。
 *
 * ep009 v1 写「有人读完写道:白塔倒了…」,v2 又加了「还有人写:爱若赌气…」。
 * 三处归属语连着出现,听感变成**在念评论区**,用户原话:
 * 「不需要讲有人、还有人什么的,你就当感慨去做」。
 *
 * 读者素材一律化进旁白当讲书人自己的感慨说,不带任何归属语。
 * 前提是化过(繁体转简体、称谓统一、删掉纯讲道理的部分)—— 见 writing-craft.md 的选原文部分。
 */
const ATTRIBUTION_PATTERNS = [
  { re: /有人[^。！？\n]{0,12}(读完|读后|看完)?(写道|写到|说过|留下|评论|留言)/, why: '归属语(「有人读完写道…」)' },
  { re: /(还有人|另有人|另一位读者|别的读者|另一条评论)[^。！？\n]{0,8}(写|说|留)/, why: '归属语(「还有人写…」)' },
  { re: /(有读者|有网友|有书友|有条评论|有段评论)[^。！？\n]{0,8}(写|说|留|评)/, why: '归属语(引出某条评论)' },
  { re: /(评论区|书评区|短评区|豆瓣|书底下|底下有)[^。！？\n]{0,6}(有人|的评论|的留言)/, why: '归属语(引出评论区)' },
];

/**
 * 教育感 —— 2026-10-08 立,**只判 warning**(不是 error)。
 *
 * 依据:ep007 / ep008 / ep009 逐拍对比得出。凡出现「人生就是 / 我们要学会 / 你应该 /
 * 其实,」这类替听众下结论的概括句,听众的身份就从**当事人**变成**被教育的人** ——
 * 这是共鸣的反向指标,比字数、时长都更影响"有没有被说中"。
 *
 * 只判这四条高频说教腔,**不泛化到所有议论**:正常的叙述与感慨必须放行,
 * 否则会把"沈从文写的不是爱情"这类本集骨架误伤掉。
 */
/**
 * 生活细节对举 —— 2026-10-08 立,**只判"有没有",不判质量**。
 *
 * 依据:对标 5 支 50 秒稿实测,**零情节**,最抓人的记忆点全部是"具体物件的对举":
 *   「一杯奶茶能买 10 个鸡蛋,可烦躁时总不能吞 10 个鸡蛋」
 *   「有些钱看似挥霍,实则是救赎」
 * 我们 ep009 v3 这一项是 0 —— v2 的情节被砍成一个镜头后,没补细节对举,两头都空了。
 *
 * 机器只判"全片有没有这类句式"(宽松匹配,宁可放过),质量交给人判。
 */
const DETAIL_CONTRAST_PATTERNS = [
  { re: /能(买|换|顶|抵)[^。！？]{0,12}(个|块|杯|斤|桶|年|天|次)/, why: '物件换算对举(「一杯奶茶能买 10 个鸡蛋」)' },
  { re: /总不能|又不能/, why: '物件对举后半句(「总不能吞 10 个鸡蛋」)' },
  { re: /看似[^。！？]{0,10}实则/, why: '反差对举(「看似挥霍,实则是救赎」)' },
  // 数量对举:一个具体数量(三秒钟/三年/一辈子)之后接转折 —— 允许跨句号,因为对标的对举常常是两句。
  { re: /[0-9一二三四五六七八九十百千万]+\s*(个字|秒钟|秒|分钟|小时|年|天|夜|杯|封|次|块|块钱|斤|个|句)[^！？]{0,24}(可|却|但|而|总不能|又不能)/, why: '数量对举(「说出口只要三秒钟,可她压了一辈子」)' },
];

/** 引文占比是编辑目标，不能替代引文真伪与主线审核。 */
const EXCERPT_TARGET_RATIO = 0.5;

/** 统计「」包裹的原文摘抄:处数、字数、占比。 */
export function excerptStats(narration, totalChars) {
  const items = narration.match(/「[^」]+」/g) || [];
  const chars = items.reduce((sum, m) => sum + cjkCount(m), 0);
  return {
    count: items.length,
    chars,
    ratio: totalChars > 0 ? chars / totalChars : 0,
    items,
  };
}

const SERMON_PATTERNS = [
  { re: /人生(就是|本就|无非)/, why: '教育感(替听众总结人生)' },
  { re: /(我们|你)(都)?(要|该)学会/, why: '教育感(教听众做事)' },
  { re: /你应该/, why: '教育感(直接下指令)' },
  { re: /其实[,，]/, why: '教育感(「其实」开头的转折说教)' },
];

/** 兼容存量配置的框架标记；不据此恢复固定槽位或引文配比门槛。 */
export function resolveFramework(episode) {
  return Number(episode?.script?.framework ?? EPISODE_DEFAULTS.script.framework);
}

/** 文稿模板：显式 template 永远优先；未写时才按 framework 回退，避免旧集被新默认改写。 */
export function resolveScriptTemplate(episode) {
  const explicit = episode?.script?.template;
  if (explicit) return explicit;
  return resolveFramework(episode) === 1 ? 'six-beat' : 'mainline';
}

const SCRIPT_TEMPLATES = ['book-emotion', 'mainline', 'six-beat', 'testimony', 'object-chain'];

/** 只用于写稿机检：去掉停顿标记后按中文句末标点切句。 */
function splitNarrationSentences(text) {
  return String(text)
    .replace(/\[\+\s*[\d.]+\s*\]/g, '')
    .split(/[。！？!?]/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** book-emotion 的正文钩子：报名句之后的第一句；报名/钩子解析与合成层共用同一函数。 */
function bookEmotionHookSentence(script, episode) {
  const sentences = script.beats.flatMap((beat) => splitNarrationSentences(beat.text));
  const cues = sentences.map((text, index) => ({ start: index, end: index + 1, text, zh: text }));
  const { hook } = bookEmotionHookCues(episode, cues, { maxHookCues: 1, maxHookChars: 100 });
  return hook.map((cue) => cue.text || cue.zh).join('。');
}

/** 机器可判定的断言。errors 会导致命令非零退出。 */
export function validateScript(script, episode, budget) {
  const errors = [];
  const warnings = [];

  if (!script.beats.length) {
    errors.push('没有解析到任何旁白段落 —— 在「## 旁白」下用三级标题分段');
    return { errors, warnings, stats: { chars: 0, beats: 0, beatsExpected: budget.beats } };
  }

  const expectedBeats = Number(episode.beats || budget.beats);
  const empty = script.beats.filter((b) => b.chars === 0).map((b) => b.index);
  if (empty.length) errors.push(`第 ${empty.join('、')} 个节拍是空的`);

  // 🔴 2026-10-10 ep014 踩坑的判据面:注释写在 `### 节拍` 段内 = 会被当旁白读出来。
  //    plainText() 已兜底剥离这层,所以这里只提醒 —— 但必须提醒,否则作者永远不知道注释没生效,
  //    下次往注释里写「临时工笔记」就会被悄悄读给听众。
  const commented = script.beats.filter((b) => /<!--/.test(b.raw)).map((b) => b.index);
  if (commented.length) {
    warnings.push(`第 ${commented.join('、')} 个节拍段内有 HTML 注释 —— 注释不是旁白`
      + '(本次已自动剥离、不影响成片);下次把注释挪到第一个 `### 节拍` 之前,和骨架自带的「预算」注释放一起');
  }

  // 🔴 2026-10-08 用户裁决:**没有时长硬限制**。字数/时长只做参考提示,不再阻塞,
  // 也不再区分 ±25%「严重偏离」—— 那条会逼人为了凑时长去删读者素材,正是被否决的做法。
  // 想连提示都不要:episode.yaml 写 `script: { enforce_budget: false }`。
  const enforceBudget = episode?.script?.enforce_budget !== false;
  const target = budget.char_budget;
  const low = Math.round(target * 0.9);
  const high = Math.round(target * 1.1);
  if (enforceBudget && (script.chars < low || script.chars > high)) {
    warnings.push(`中文字数 ${script.chars} 超出预算区间 ${low}~${high}(参考值,不是硬限制;不许为凑数删素材)`);
  }

  const fullText = script.narration;
  const template = resolveScriptTemplate(episode);
  const isBookEmotion = template === 'book-emotion';
  if (!SCRIPT_TEMPLATES.includes(template)) {
    errors.push(`未知文稿模板:${template} —— 可选 ${SCRIPT_TEMPLATES.join(' / ')}`);
  }
  for (const { re, why } of BANNED_PATTERNS) {
    if (re.test(fullText)) errors.push(`命中禁用项:${why}`);
  }
  // 归属语:读者素材要当感慨说,不能"有人写道/还有人写"(2026-10-08 用户裁决)
  for (const { re, why } of ATTRIBUTION_PATTERNS) {
    const m = fullText.match(re);
    if (m) {
      errors.push(`命中${why}:"${m[0]}" —— 读者素材直接化进旁白当感慨,不要引出说话人(见 writing-craft.md 的选原文部分)`);
    }
  }
  // 开场共鸣问句与概念钩子只做提示(2026-10-16 放开限制，允许心理概念/群体共鸣起手)
  if (script.beats.length && script.beats[0].text) {
    const openerText = isBookEmotion ? bookEmotionHookSentence(script, episode) : script.beats[0].text;
    for (const { re, why } of GENERIC_OPENER_PATTERNS) {
      if (re.test(openerText)) {
        warnings.push(`第 1 节拍提示${why}:"${openerText.slice(0, 24)}…" —— 建议结合心理概念、情感痛点或精炼原句，避免空洞泛化`);
      }
    }
    // 开场具体锚(2026-10-09 外部调研立,依据见 OPENING_ANCHOR_PATTERNS 注释 + references/opening-hooks.md)。
    // 钩子段的界 = **栏目语之前**的所有句,与 `glm check` 的钩子时间轴判据同一个界(别各划各的)。
    const candidateSlogans = [
      String(episode?.visual?.intro_slogan || '').trim(),
      '今天读这一页',
      '今天分享的是',
    ].filter(Boolean);
    // 剥掉配音标记 [+1.3]:它只切句、不进 TTS,不该被当成正文参与判锚
    const beat1 = String(script.beats[0].text).replace(/\[\+\s*[\d.]+\s*\]/g, '');
    let cut = -1;
    for (const s of candidateSlogans) {
      const idx = beat1.indexOf(s);
      if (idx > 0) { cut = idx; break; }
    }
    const hookPart = isBookEmotion
      ? bookEmotionHookSentence(script, episode)
      : cut > 0 ? beat1.slice(0, cut) : beat1;
    const anchors = OPENING_ANCHOR_PATTERNS.filter((p) => p.re.test(hookPart)).map((p) => p.why);
    // book-emotion 的钩子是具体动作/断言，不要求数字或书名当锚；旧模板仍保留这条提示。
    if (!isBookEmotion && hookPart.trim() && !anchors.length) {
      warnings.push(`开场钩子段一个具体锚都没有("${hookPart.trim().slice(0, 20)}…")`
        + ' —— 数字和书名只提供结构参考，未命中不代表开场无效。'
        + '请人工检查是否已经建立明确处境，不为统计硬补数字或人名'
        + '(范式和证据见 references/opening-hooks.md)');
    }
  }
  for (const { re, why } of CTA_PATTERNS) {
    if (re.test(fullText)) errors.push(`命中 CTA 词:${why}(本赛道全片不要 CTA,用情绪落点收尾)`);
  }
  // 教育感:替听众下结论/教人做事,听众会从当事人变成旁听者(2026-10-08 逐拍对比立)
  for (const { re, why } of SERMON_PATTERNS) {
    const m = fullText.match(re);
    if (m) warnings.push(`命中${why}:"${m[0]}" —— 换成具体场景或后果,别替听众总结`);
  }
  // 只统计旁白末句，稿尾编辑备注不参与收尾判断。
  const lastBeat = script.beats[script.beats.length - 1];
  const lastBeatText = lastBeat && lastBeat.text
    ? lastBeat.text
      .split('\n')
      .filter((line) => line.trim() && !/^\s*(>|#{1,6}\s|-{3,}|\*)/.test(line))
      .join('\n')
      .split('>')[0]
      .split('##')[0]
    : '';
  const tailSource = lastBeatText ? plainText(lastBeatText) : String(fullText);
  const tailPlain = tailSource.replace(/\[\+\s*[\d.]+\s*\]/g, '').replace(/\s+/g, '');
  const endsWithExcerpt = /」[。！？…~～·、,，"'）)]*$/.test(tailPlain);
  if (!isBookEmotion && tailPlain && !endsWithExcerpt) {
    warnings.push('结尾可优先选用承接全文的原书原句；自撰收尾请人工确认是否自然，不为收原句硬接');
  }
  let quoteDepth = 0;
  for (const char of fullText) {
    if (char === '「') quoteDepth += 1;
    if (char === '」') quoteDepth -= 1;
    if (quoteDepth < 0 || quoteDepth > 1) break;
  }
  if (quoteDepth !== 0) errors.push('引文标记「」未正确配对；原书原句与自撰必须明确区分');

  // 低频金句句式只查超密度,不判有无 —— 依据见 PUNCHLINE_PATTERNS 的注释
  for (const { re, limit, name } of PUNCHLINE_PATTERNS) {
    const hits = (fullText.match(re) || []).length;
    if (hits > limit) {
      warnings.push(`「${name}」出现 ${hits} 次,超过对标上限 ${limit} 次 —— 它是低频金句装置,反复用就成了 AI 腔`);
    }
  }

  const excerpt = excerptStats(fullText, script.chars);
  if (!isBookEmotion && excerpt.ratio < EXCERPT_TARGET_RATIO) {
    warnings.push(`原文摘抄占比 ${(excerpt.ratio * 100).toFixed(1)}%(「」内 ${excerpt.chars}/${script.chars} 字)`
      + `，写作目标为 ${EXCERPT_TARGET_RATIO * 100}% 以上，仅作编辑建议；不为凑比例拆引文或删必要背景`);
  }
  if (isBookEmotion && excerpt.count === 0) {
    warnings.push('book-emotion 至少保留 1 句可核原句 —— 书是证据，不是主角');
  }

  if (isBookEmotion) {
    const firstBeatText = String(script.beats[0]?.text || '');
    const slogan = String(episode?.visual?.intro_slogan || '今天分享的是').trim();
    const bookName = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
    const announced = Boolean((slogan && firstBeatText.includes(slogan))
      || (bookName && firstBeatText.includes(bookName)));
    if (!announced) {
      warnings.push('book-emotion 第一段没有报名语或书名 —— 固定开场是报名 + 书名卡');
    }

    const hookSentence = bookEmotionHookSentence(script, episode);
    const hookChars = cjkCount(hookSentence);
    if (hookChars > 20) {
      warnings.push(`4s 后第一句正文 ${hookChars} 字，超过 20 字 —— 先给具体动作/断言，别先讲书名由来`);
    }

    const withoutQuotes = fullText.replace(/「[^」]*」/g, '。');
    const sentences = splitNarrationSentences(withoutQuotes);
    const longSentences = sentences
      .map((sentence) => ({ sentence, chars: cjkCount(sentence) }))
      .filter(({ chars }) => chars > 22);
    if (longSentences.length) {
      const longest = Math.max(...longSentences.map(({ chars }) => chars));
      warnings.push(`book-emotion 有 ${longSentences.length} 句超过 22 字(引文除外)，最长 ${longest} 字 —— 先拆句再配音`);
    }

    if (endsWithExcerpt) {
      warnings.push('book-emotion 末句是引文 —— 请确认后面还有一句许可/落点，不要把书句当收尾');
    } else {
      const lastSentence = sentences[sentences.length - 1] || '';
      const lastChars = cjkCount(lastSentence);
      if (lastChars > 15) {
        warnings.push(`最后一句 ${lastChars} 字，超过 15 字 —— 许可/落点要能截图`);
      }
    }

    const youCount = (withoutQuotes.match(/你/g) || []).length;
    const taCount = (withoutQuotes.match(/(?<!其)[他她]/g) || []).length;
    if (youCount < 5 || youCount > 8) {
      warnings.push(`“你”出现 ${youCount} 次，book-emotion 参考 5~8 次(不硬插)`);
    }
    if (taCount > 8) {
      warnings.push(`“他/她”出现 ${taCount} 次，book-emotion 参考 ≤8 次(书线不要压过你线)`);
    }
  }

  // 人称、数字与对举仅作描述，不能据此要求向原文硬塞句子。
  const hasContrast = script.beats.some((beat) => beat.title.includes('对举'))
    || DETAIL_CONTRAST_PATTERNS.some(({ re }) => re.test(fullText));
  const prose = analyzeProse(script.narration, Number(episode.subtitle?.max_chars || 12));

  const wpm = Number(episode.wpm || budget.wpm);
  const estimated = (script.chars / wpm) * 60;
  if (enforceBudget && Math.abs(estimated - budget.duration_s) > budget.duration_s * 0.15) {
    warnings.push(`按 ${wpm} 字/分估算时长 ${estimated.toFixed(1)}s,与计划值 ${budget.duration_s}s 差超过 15%(参考值,不是硬限制)`);
  }

  return {
    errors,
    warnings,
    prose,
    excerpt,
    stats: {
      chars: script.chars,
      beats: script.beats.length,
      beatsExpected: expectedBeats,
      estimated_s: Number(estimated.toFixed(1)),
      target_s: budget.duration_s,
      wpm,
      excerpt_count: excerpt.count,
      excerpt_ratio: Number(excerpt.ratio.toFixed(3)),
      ends_with_excerpt: endsWithExcerpt,
      has_detail_contrast: hasContrast,
    },
  };
}

/** 起稿模板只提供组织参考；完稿可以合并、删减或重排段落。 */
export function renderScriptTemplate(episode, budget, benchmarkNotes = '') {
  const presets = {
    'book-emotion': [
      ['开场', '0-4s 报名 + 书名卡；4s 第一句正文给具体动作/断言，不先讲书名由来'],
      ['场景', '一个书中场景：谁 + 做了什么 + 结果；不讲全书'],
      ['证据', '1 句可核原句 + 1 个生活细节/类比；原文是证据，不是主角'],
      ['镜像', '“你可能也……”2 个具体场景；不写抽象名词'],
      ['重新定义与许可', '不是 A，是 B；最后一句 ≤15 字，无 CTA'],
    ],
    mainline: [
      ['开场', '用具体场景、反常问题或有力原句进入本集核心处境'],
      ['正文', '先选能连续推进的原文；背景、认知细节和生活连接有需要才加'],
      ['收尾', '优先用承接全文的原书原句结束，不硬接回问、安慰或 CTA'],
    ],
    'six-beat': [
      ['开场', '进入一个核心处境'], ['场景', '必要背景与人物动作'],
      ['原文推进', '原句之间有情绪与因果联系'], ['转折', '故事需要才保留，可与前后段合并'],
      ['原文承接', '原文推进到本集要留下的那句话'], ['收尾', '承接全文，原句优先'],
    ],
    testimony: [
      ['开场', '先呈现人物处境'], ['证物与原文', '用一个场景或证物串起原文'],
      ['收尾', '让选择与后果自然落地'],
    ],
    'object-chain': [
      ['开场', '一个有牵引力的物件或原句'], ['物与原文', '物件随原文推进，有关联才引入第二件物'],
      ['收尾', '回到物或处境，不额外解释寓意'],
    ],
  };
  const template = resolveScriptTemplate(episode);
  if (!Object.hasOwn(presets, template)) throw new Error(`未知文稿模板:${template}`);
  const isBookEmotion = template === 'book-emotion';
  return [
    `# SCRIPT — ${episode.title || episode.episode || '未命名'}`,
    '', '## 发布信息(不进旁白)', '',
    `- 标题:${episode.book?.name ? `{本集钩子}｜《${episode.book.name}》` : '{本集标题与书名}'}`,
    `- 标签:${buildTags(episode).join(' ')}`,
    `- 建议时段:视频号 ${episode.publish?.channels_window || '18:00'} / 抖音 ${episode.publish?.window || '18:00'}`,
    '', '## 旁白', '',
    `<!-- 字数参考:${budget.char_budget} 字，计划 ${budget.duration_s}s @ ${episode.wpm} 字/分；不为凑预算增删内容 -->`,
    isBookEmotion
      ? '<!-- 原文是证据：至少 1 个书中场景 + 1 句可核原句；占比仅作建议，不追求 50% -->'
      : '<!-- 原文占比目标50%以上，仅作建议；段数可调整，认知、对举按需，原句优先收尾 -->',
    '<!-- 原书原句用「」标记，改写与自撰不加；引文及事实逐条核对出处 -->',
    benchmarkNotes ? `<!-- 对标侧重:${benchmarkNotes} -->` : null,
    ...presets[template].flatMap(([name, hint], i) => [`### 节拍 ${i + 1} · ${name}`, `<!-- ${hint} -->`, '', '']),
  ].filter((line) => line !== null).join('\n');
}

/** 写作包清单 —— 让写手不接触原始对话也能开工。 */
export function renderPackManifest(episode, budget, benchmark) {
  const isBookEmotion = resolveScriptTemplate(episode) === 'book-emotion';
  return [
    `# 写作包 — ${episode.title || episode.episode}`,
    '',
    `- pack_version: v2`,
    `- 生成时间:${new Date().toISOString()}`,
    '',
    '## 1. 写手规则',
    '',
    isBookEmotion
      ? '见 [写手规则](writer-rules.md) 与 [写稿审稿清单](script-review-checklist.md)：书做证据、“你”做主语；本文件为生成时快照，规则修改后重新打包'
      : '见 [写手规则](writer-rules.md)，以原文为主线，先读选句与审核要求；本文件为生成时快照，规则修改后重新打包',
    '本集方向见 [BRIEF](../BRIEF.md)，引用与事实见 [QUOTE_CHECK](../review/QUOTE_CHECK.md)',
    '',
    '## 2. 本集任务',
    '',
    `- 计划时长:${budget.duration_s}s，仅作预算；不为凑时长删改必要内容`,
    `- 语速预算:${episode.wpm} 字/分；成片以音频实测为准`,
    `- 中文字数预算:${budget.char_budget} 字(±10%)`,
    `- 起稿段数参考:${budget.beats}；允许合并、删减和重排，不要求槽位齐全`,
    ...(isBookEmotion ? ['- 结构：报名 → 钩子 → 书中场景 → 证据 → 镜像 → 转折/许可；不固定拍数'] : []),
    `- 画面预算:${budget.images} 张或段；独立于最终文稿段数，以素材模式和音频实测安排`,
    `- 挂靠:${episode.book?.name ? `《${episode.book.name}》 ${episode.book.author || ''}` : '(待定)'}`,
    '',
    '## 3. 对标侧重(证据见 benchmarks/)',
    '',
    '> 只用于文稿、结构与发布；视觉母题、素材锚点不构成选材判据。VISUAL 只按 style-pack 第 3 层执行。',
    '',
    benchmark ? benchmark : '_尚未运行 `glm bench`_',
    '',
    '## 4. 交付要求',
    '',
    '- 返回完整一稿，写进 `SCRIPT.md` 的 `## 旁白` 下，用三级标题分段；标题名称和段数按内容决定',
    '- 存疑事实标注,不编造引文',
    isBookEmotion
      ? '- 原文是证据：至少 1 个书中场景 + 1 句可核原句；不规定引文处数，不为凑比例拆引文'
      : '- 原文占比目标50%以上，仅作编辑建议；不规定引文处数，不为凑比例拆引文',
    isBookEmotion
      ? '- 结尾用重新定义 + 许可；原句不是硬要求，最后一句 ≤15 字'
      : '- 优先用承接全文的原书原句收尾；认知、对举按需，不强加人称和回问',
    '- 原句用「」标记，改写与自撰明确区分；引用和事实逐条写入 review/QUOTE_CHECK.md，待核内容不进旁白',
    '- 选句同时检查单句是否有力量、上下文是否连贯；删掉某段更顺，就删除该段',
    '',
  ].join('\n');
}
