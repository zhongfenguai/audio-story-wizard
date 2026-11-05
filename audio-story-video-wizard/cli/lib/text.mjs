/**
 * 文稿层:SCRIPT.md 的解析、校验与模板生成。
 *
 * 纪律:能机器判定的都写成断言(字数/节拍数/禁用开场句/CTA 词),
 * 不留给"Agent 记得"。
 */

import { splitChineseCue, bookLabelHookCues } from './media.mjs';
import { buildTags, EPISODE_DEFAULTS } from './project.mjs';
import { assignHookFamily, HOOK_FAMILIES } from './hook-family.mjs';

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

/**
 * 声口层 —— 2026-10-24 立,依据 benchmark/yixi/对标账号A声口与稿法-2026-10-24.md(61 条对标语料)。
 * 过来人 vs 辩护者:全部 warning,替人点出信号,不替人定稿(与教育感判据同一分层)。
 * 词表刻意收窄,宁可漏报:误报几次就没人再看它了。
 */
// 首句对抗场景:“别人说你孤僻…”式 —— 现在进行时的被评价场景,声口应是完成时的人生结论。
const VOICE_ADVERSARIAL_OPEN_RE = /^(别人|他们|人们都?说|都说|旁人)/;
// 生活实事锚:做饭/回家/深夜级具体(与关系场景词表部分重叠,只判“有没有”)。
// 辩护句式:替听众怼回去 —— 改成叹息式规律句(说完就停,不站队)。
const VOICE_DEFENSE_RE = /(他们只是|他们没(有)?见过|他们不懂|他们凭什么|(凭|怪)什么(他们|别人))/;
// 生活实事锚:做饭/回家/深夜级具体(与关系场景词表部分重叠,只判“有没有”)。
const VOICE_LIFE_ANCHOR_RE = /(做饭|吃饭|买菜|回家|到家|深夜|半夜|厨房|朋友圈|下班|地铁|睡觉|手机屏幕)/;

/** 发布文案 = 旁白摘录(2026-10-24 立,依据 benchmark/yixi/对标账号A标题与正文写法-2026-10-24.md)。 */
const CAPTION_PLACEHOLDER_PREFIX = '（待摘';
// 文案只用逗号句号;作者名/《》/「」/CTA/报名句不进文案。
const CAPTION_FORBIDDEN_CHECKS = [
  { test: (t) => /《[^》]*》/.test(t), why: '《》书名号(书名识别靠封面书卡与压轴话题)' },
  { test: (t) => /[「」]/.test(t), why: '「」引文（不进文案）' },
  { test: (t) => CTA_PATTERNS.some(({ re }) => re.test(t)), why: 'CTA' },
  { test: (t) => /今天分享的是/.test(t), why: '报名句' },
];
// 发布端退役词(与 autopublish/copy.cjs 的 DOUYIN_RETIRED_TAGS 同源;那边是发布时剔除,这里是写稿期提示)。
// 2026-10-24 晚对齐对标账号A:固定三词退役、情感共鸣回归固定词。
const CAPTION_RETIRED_TAGS = ['好书分享', '情感疗愈', '治愈系文字分享', '治愈', '文字的力量'];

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

const SCRIPT_TEMPLATES = ['mainline', 'book-label', 'literary-note'];
// 旧模板只读兼容：旧集仍可检查，但不再作为新集选项。
const LEGACY_TEMPLATES = ['six-beat', 'testimony', 'object-chain'];

/** 只用于写稿机检：去掉停顿标记后按中文句末标点切句；分号也是换气点(误解三连靠它分拍)。 */
function splitNarrationSentences(text) {
  return String(text)
    .replace(/\[\+\s*[\d.]+\s*\]/g, '')
    .split(/[。！？!?；;]/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** book-label 的正文钩子：报名句之后的第一句；报名/钩子解析与合成层共用同一函数。 */
function bookLabelHookSentence(script, episode) {
  // 先把「」引文整段摘掉：引文不是钩子，带引文切句会切碎。
  const sentences = script.beats
    .flatMap((beat) => splitNarrationSentences(beat.text.replace(/「[^」]*」/g, '。')));
  const epNo = Number(String(episode?.episode || '').match(/^ep0*(\d+)$/)?.[1] || 0);
  // ep046+ 是 hook-first：节拍1 就是钩子，不能再按旧布局去报名段之后取。
  if (epNo >= 46) return sentences[0] || '';
  const cues = sentences.map((text, index) => ({ start: index, end: index + 1, text, zh: text }));
  const { hook } = bookLabelHookCues(episode, cues, { maxHookCues: 1, maxHookChars: 100 });
  return hook.map((cue) => cue.text || cue.zh).join('。');
}

/**
 * 发布面单一「文案」工件的判据(2026-10-24 立,依据 benchmark/yixi/对标账号A标题与正文写法-2026-10-24.md)。
 * 文案 = 旁白摘录;「标题」「建议时段」行已废止。validateScript 与 cmdCheck 共用,别各写一份。
 * strict(glm check 用):缺文案/占位从 warning 升为 error —— 发布验收时工件必须在场。
 */
export function validateCaptionArtifact(script, episode, { strict = false } = {}) {
  const errors = [];
  const warnings = [];
  const epNo = Number(String(episode?.episode || '').match(/^ep0*(\d+)$/)?.[1] || 0);
  const strictCopy = epNo >= 45 && epNo < 46;   // 旧内容门只冻结在 ep045；ep046 起文案长度只提示
  if (script.meta['标题'] || script.meta['建议时段']) {
    warnings.push('发布信息仍有「标题:」或「建议时段:」行 —— 两行已废止(2026-10-24):时段口径在 episode.publish,标题=《书名》(2026-10-26 裁决,写手规则 §五)');
  }
  const caption = String(script.meta['文案'] || '').trim();
  const missing = !caption || caption.startsWith(CAPTION_PLACEHOLDER_PREFIX);
  if (missing) {
    (strict ? errors : warnings).push('发布信息缺「文案:」行' + (strict ? ' —— 发布面单一工件,发布验收必须在场' : '')
      + (epNo >= 46
        ? ':定稿时从旁白摘最强发现段，2–6 句、73–110 字仅作参考(写手规则 §六)'
        : ':定稿时从旁白摘 2–6 句、73–110 字,首句最强、末句许可(旧集口径)'));
  } else {
    // 🔴 error:文案每句必须逐字来自旁白(顿号/逗号/空白容差) —— 这是“文案=旁白摘录、不另写”的防漂移断言。
    const normalize = (s) => String(s).replace(/「[^」]*」/g, '').replace(/[，、,；;。！？!?\s]/g, '');
    const narrationNorm = normalize(script.narration);
    const captionSentences = caption.split(/[。！？!?]/).map((s) => s.trim()).filter(Boolean);
    const notExcerpt = captionSentences.filter((s) => !narrationNorm.includes(normalize(s)));
    if (notExcerpt.length) {
      errors.push(`发布文案有 ${notExcerpt.length} 句不是旁白摘录(如“${notExcerpt[0].slice(0, 18)}…”) —— 文案=旁白摘录,不另写(写手规则 §五)`);
    }
    const author = String(episode?.book?.author || '').trim();
    const forbiddenWhy = CAPTION_FORBIDDEN_CHECKS.filter(({ test }) => test(caption)).map(({ why }) => why);
    if (author && caption.includes(author)) forbiddenWhy.push('作者名');
    if (forbiddenWhy.length) {
      errors.push(`发布文案含禁项:${forbiddenWhy.join('、')} —— 文案只用逗号句号的自撰判断句(写手规则 §五)`);
    }
    const captionChars = cjkCount(caption);
    const pushCopy = (msg) => (strictCopy ? errors : warnings).push(msg);
    if (captionChars < 73 || captionChars > 110) {
      pushCopy(`发布文案 ${captionChars} 字,${strictCopy ? '要求' : '参考'} 73–110 字${epNo >= 46 ? '(仅编辑参考，不为凑字数截断发现)' : '(对标中位 88,旧集口径)'}`);
    }
    if (captionSentences.length < 2 || captionSentences.length > 6) {
      pushCopy(`发布文案 ${captionSentences.length} 句,${strictCopy ? '要求' : '参考'} 2–6 句(写手规则 §五)`);
    }
    if (captionSentences.length
      && epNo < 46
      && !/(不必|不用|不需要|别怕|你本就|你值得|本来就该|还给自己|就好|就够了)/.test(captionSentences[captionSentences.length - 1])) {
      warnings.push('发布文案末句不是许可/身份收尾(不必…/你本就…/…就好) —— 旧集口径，ep046 起只摘最强发现段');
    }
  }
  const tagsLine = String(script.meta['标签'] || '').trim();
  if (!tagsLine) {
    warnings.push('发布信息缺「标签:」行 —— 默认值由 buildTags 派生(固定四词+书名压轴)');
  } else {
    const tags = tagsLine.split(/[\s,，#]+/).filter(Boolean);
    const bookTag = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
    if (bookTag && !tags.includes(bookTag)) {
      warnings.push(`标签行缺书名「${bookTag}」 —— 书名搜索入口由标签与封面承担(写手规则 §五)`);
    }
    const retiredHit = tags.filter((t) => CAPTION_RETIRED_TAGS.includes(t));
    if (retiredHit.length) {
      warnings.push(`标签行含退役词:${retiredHit.join('、')} —— 发布端会剔除,写稿期就别写(写手规则 §五)`);
    }
    const derived = buildTags(episode);
    // 一致性 = 标签行 ⊇ buildTags 派生值(剔退役词;旧集 yaml 可能仍带退役词,不计入)。
    const missingDerived = derived.filter((t) => !CAPTION_RETIRED_TAGS.includes(t) && !tags.includes(t));
    if (missingDerived.length) {
      warnings.push(`标签行与 buildTags 派生值不一致,缺:${missingDerived.join('、')} —— 标签行是人工确认位,确认后与派生默认对齐(写手规则 §五)`);
    }
  }
  return { errors, warnings, caption };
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
  const isBookLabel = template === 'book-label' || template === 'literary-note';
  const isSupported = SCRIPT_TEMPLATES.includes(template);
  const isLegacy = LEGACY_TEMPLATES.includes(template);
  if (!isSupported && !isLegacy) {
    errors.push(`未知文稿模板:${template} —— 新集只支持 ${SCRIPT_TEMPLATES.join(' / ')}；旧模板只读`);
  } else if (isContentV2(episode) && !['book-label', 'literary-note'].includes(template)) {
    errors.push(`ep046+ 不允许旧稿型 ${template}；旧模板只读兼容，新集用 book-label 或 literary-note`);
  } else if (isLegacy) {
    warnings.push(`旧模板 ${template} 只读兼容；新集请用 ${SCRIPT_TEMPLATES.join(' / ')}`);
  } else if (template === 'mainline') {
    // 新集统一 book-label；mainline 只读兼容。
    warnings.push('mainline 不再用于新集 —— 现行开场是报名段(栏目语+书名)→快闪→识别段→正文钩子，新集直接用 book-label 即可'
      + '（机检走语录稿口径，见 references/intro-template.md）');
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
    const openerText = isBookLabel ? bookLabelHookSentence(script, episode) : script.beats[0].text;
    for (const { re, why } of GENERIC_OPENER_PATTERNS) {
      if (re.test(openerText)) {
        warnings.push(`第 1 节拍提示${why}:"${openerText.slice(0, 24)}…" —— 建议结合心理概念、情感痛点或精炼原句，避免空洞泛化`);
      }
    }
    // 开场具体锚(2026-10-09 外部调研立,依据见 OPENING_ANCHOR_PATTERNS 注释 + references/opening-hooks.md)。
    // 钩子段的界 = **栏目语之前**的所有句,与 `glm check` 的钩子时间轴判据同一个界(别各划各的)。
    const candidateSlogans = [
      String(episode?.visual?.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim(),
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
    const hookPart = isBookLabel
      ? bookLabelHookSentence(script, episode)
      : cut > 0 ? beat1.slice(0, cut) : beat1;
    const anchors = OPENING_ANCHOR_PATTERNS.filter((p) => p.re.test(hookPart)).map((p) => p.why);
    // book-label 的钩子是具体动作/断言，不要求数字或书名当锚；旧模板仍保留这条提示。
    if (!isBookLabel && hookPart.trim() && !anchors.length) {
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
  if (!isBookLabel && tailPlain && !endsWithExcerpt) {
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
  if (!isBookLabel && excerpt.ratio < EXCERPT_TARGET_RATIO) {
    warnings.push(`原文摘抄占比 ${(excerpt.ratio * 100).toFixed(1)}%(「」内 ${excerpt.chars}/${script.chars} 字)`
      + `，写作目标为 ${EXCERPT_TARGET_RATIO * 100}% 以上，仅作编辑建议；不为凑比例拆引文或删必要背景`);
  }
    // 2026-10-29：语录稿为纯语录体，不再要求原句钉 / 书中引文；书只做封面、tag、报名书名。
  // ep046 起允许有出处的书中事实/短引，证据门在 validateScript 中按稿型执行。

  if (isBookLabel) {
    // 2026-11-04 inkflow（用户裁决）：节拍1 钩子 → 节拍2 栏目语 → 节拍3 书名 → 正文。
    // 报名段拆两处（栏目语在钩子后、书名在栏目语后）；作者名仍不念。
    // 查前三拍，避免把“钩子在前”误判为缺报名段。
    const introSentences = script.beats.slice(0, 3)
      .flatMap((b) => splitNarrationSentences(String(b?.text || '').replace(/「[^」]*」/g, '。')));
    const slogan = String(episode?.visual?.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim();
    const bookName = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
    const hasSloganLine = introSentences.some((s) => slogan && s.includes(slogan));
    const hasBookLine = introSentences.some((s) => bookName && s.includes(bookName));
    if (!hasSloganLine || !hasBookLine) {
      warnings.push('开场前三拍缺报名段(栏目语「今天分享的是」+书名,无作者名) —— '
        + 'inkflow 顺序:节拍1 钩子、节拍2 栏目语、节拍3 书名(念但不给字幕)');
    }
    if (introSentences.some((s) => {
      const author = String(episode?.book?.author || '').trim();
      return author && s.includes(author);
    })) {
      warnings.push('报名段出现作者名 —— 对标账号A两句开场实测都只念书名不念作者,删掉「X的」');
    }

    // 首句兜底:节拍1 的前置钩子。2026-11-02 补上缺失定义 ——
    // 此前只有 voiceHook 引用它,validateScript 一跑到声口层就 ReferenceError。
    const firstBeatSentences = splitNarrationSentences(
      String(script.beats[0]?.text || '').replace(/「[^」]*」/g, '。'));
    const hookSentence = bookLabelHookSentence(script, episode);
    const hookChars = cjkCount(hookSentence);
    if (hookChars > 20) {
      warnings.push(`第一句断言钩 ${hookChars} 字，超过 20 字 —— 断言钩要一口说完，先给判断不给铺垫`);
    }

    const withoutQuotes = fullText.replace(/「[^」]*」/g, '。');
    const epContentNo = Number(String(episode?.episode || '').match(/^ep0*(\d+)$/)?.[1] || 0);
    const sentences = splitNarrationSentences(withoutQuotes);
    const longSentences = sentences
      .map((sentence) => ({ sentence, chars: cjkCount(sentence) }))
      .filter(({ chars }) => chars > 22);
    if (longSentences.length) {
      const longest = Math.max(...longSentences.map(({ chars }) => chars));
      warnings.push(`语录稿有 ${longSentences.length} 句超过 22 字(引文除外)，最长 ${longest} 字 —— 先拆句再配音`);
    }

    const lastSentence = sentences[sentences.length - 1] || '';
    const lastChars = cjkCount(lastSentence);
    if (lastChars > 15) {
      warnings.push(`最后一句 ${lastChars} 字，超过 15 字 —— ${epContentNo >= 46 ? '口播参考，检查落点是否简洁' : '许可/身份收尾要能截图'}`);
    }

    // ep046 起取消人称、时间纵深、反转次数和许可收尾配额；只查机械重复。
    const redefineCount = (withoutQuotes.match(/不(是|再|用|必)[^。！？]{0,18}?(是|才|而在于|而是)/g) || []).length;
    if (epContentNo < 46 && redefineCount === 0) {
      warnings.push('没有检测到「不是 A，是 B」式重新定义 —— 旧集语录稿主引擎，参考 2–3 次');
    } else if (redefineCount > (epContentNo >= 46 ? 1 : 3)) {
      warnings.push(`重新定义 ${redefineCount} 次，${epContentNo >= 46 ? '超过一次关键转弯' : '超过 3 次'} —— 同形重复会稀释信息增量`);
    }
    const redefineRuns = sentences
      .map((s) => /不(是|再|用|必)[^。！？]{0,18}?(是|才|而在于|而是)/.test(s));
    for (let i = 0; i + 2 < redefineRuns.length; i += 1) {
      if (redefineRuns[i] && redefineRuns[i + 1] && redefineRuns[i + 2]) {
        warnings.push('连续三句同形「不是…是…」排比 —— 第三次请换句式');
        break;
      }
    }

    // 许可/身份收尾：末 3 句里要有一句许可(不必/不用/可以)或身份确认(你本就/你值得/别怕)。
    const tail3 = sentences.slice(-3).join('');
    if (epContentNo < 46 && !/(不必|不用|不需要|别怕|你本就|你值得|本来就该|没有人可以)/.test(tail3)) {
      warnings.push('末 3 句没有检测到许可/身份收尾(不必…/你本就…) —— 旧集口径，ep046 起按内容自然落点');
      warnings.push('末 3 句没有检测到许可/身份收尾(不必…/你本就…) —— 不给任务清单，给允许');
    }

    const youCount = (withoutQuotes.match(/你/g) || []).length;
    const taCount = (withoutQuotes.match(/(?<!其)[他她]/g) || []).length;
    if (youCount < 4 && epContentNo < 46) {
      warnings.push(`“你”出现 ${youCount} 次，语录稿参考 ≥4 次(“你”是主语)`);
    }
    if (taCount > 8 && (epContentNo < 46 || template !== 'literary-note')) {
      warnings.push(`“他/她”出现 ${taCount} 次，语录稿参考 ≤8 次(不要写成第三人称讲书)`);
    }

    // 声口层(2026-10-24 立):过来人,不是辩护者 —— 全部 warning,依据见 VOICE_* 注释。
    // 首句判据用**报名段之后的第一句正文**(不是栏目语,也不是旧钩子白字)。
    // 2026-11-05(ep047 三轮返工后):三项反向提醒恢复对 ep046+ 生效 —— 当时取消槽位配额时
    // 把提醒也一起关了,结果声口问题只能靠用户人耳发现。恢复的是"别犯已知错误"的提醒,
    // 不是"必须有排比/第二人称"式配额;首句类型/时间纵深仍归人工对照声口表。
    const voiceHook = hookSentence || firstBeatSentences[0] || '';
    if (VOICE_ADVERSARIAL_OPEN_RE.test(voiceHook)) {
      warnings.push(`声口:首句是“${voiceHook.slice(0, 6)}…”式对抗场景 —— 检查能否改成可认领的处境或具体事，不强制完成时人生结论(写手规则 §四)`);
    }
    if (VOICE_DEFENSE_RE.test(withoutQuotes)) {
      const m = withoutQuotes.match(VOICE_DEFENSE_RE);
      warnings.push(`声口:出现辩护句“${m[0]}” —— 改成叹息式规律(“懂事的人,并没有因为懂事而过得更好”式),说完就停不站队(写手规则 §四)`);
    }
    if (!VOICE_LIFE_ANCHOR_RE.test(withoutQuotes)) {
      warnings.push('声口:全稿没有生活实事锚(做饭/回家/深夜级具体) —— 先事后理,人工优先判(写手规则 §四)');
    }
  }

  // ep046 起仍锁开场结构、完整钩子和受害者判决；问句与具体材料改由人工结合语境判断。
  const epNo = Number(String(episode?.episode || '').match(/^ep0*(\d+)$/)?.[1] || 0);
  if (isBookLabel && epNo >= 46) {
    const firstBeatText = String(script.beats[0]?.text || '')
      .replace(/「[^」]*」/g, '。').trim();
    const slogan = String(episode?.visual?.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim();
    const bookName = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
    if (slogan && firstBeatText.includes(slogan)) {
      errors.push('内容标准:开场顺序错了 —— 节拍1 必须是钩子，栏目语在节拍2');
    }
    if (bookName && firstBeatText.includes(bookName)) {
      errors.push('内容标准:开场顺序错了 —— 节拍1 是钩子，书名在节拍3');
    }
    if (/^(你有没有|你是否|你是不是|你是不是也有|有没有过)/.test(firstBeatText)) {
      warnings.push('开场是泛化水问 —— 改成有明确对象与立场的命题，不用“你有没有过”替代处境');
    }
    if (cjkCount(firstBeatText) > 20) {
      warnings.push(`内容标准:钩子 ${cjkCount(firstBeatText)} 字，超过 20 字 —— 一口说完，先给判断`);
    }
    if (firstBeatText && !/[。！？!?]$/.test(firstBeatText)) {
      errors.push('内容标准:钩子不是完整命题 —— 首句要能独立成立，不把句子劈到报名语后面');
    }
    const victim = fullText.match(/(最|往往|都是|全是)[^。！？]{0,12}(没被|不被|没人|没有人)[^。！？]{0,10}(好好对待|善待|珍惜|在乎|爱过)|(都是|全是)别人的错|别人都对不起你/);
    if (victim) errors.push(`内容标准:受害者判决「${victim[0]}」—— 改成可解释的机制或视角`);
    const concrete = VOICE_LIFE_ANCHOR_RE.test(fullText)
      || /(聊天|消息|短信|输入框|标点|微信|电话|会议|邮件|工位|地铁)/.test(fullText)
      || /(书中|书里|作者|主人公|人物|这一章|那一章|故事|意象|概念|「[^」]+」)/.test(fullText);
    if (!concrete) {
      warnings.push('正文没有可识别的生活细节或书中材料 —— 人工检查证据锚是否真实、具体且支持独有发现');
    }
    if (template === 'literary-note' && /(全书|作者生平|一生经历|这本书讲了)/.test(fullText)) {
      warnings.push('文学微解读出现全书概述/作者生平倾向 —— 只保留一个人物、意象或概念');
    }
  }

  if (isBookLabel && epNo >= 45 && epNo < 46) {
    const firstBeatText = String(script.beats[0]?.text || '')
      .replace(/「[^」]*」/g, '。').trim();
    const slogan = String(episode?.visual?.intro_slogan ?? EPISODE_DEFAULTS.visual.intro_slogan).trim();
    const bookName = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
    if (slogan && firstBeatText.includes(slogan)) {
      errors.push('内容标准:开场顺序错了 —— 节拍1 必须是钩子，栏目语「今天分享的是」在节拍2');
    }
    if (bookName && firstBeatText.includes(bookName)) {
      errors.push('内容标准:开场顺序错了 —— 节拍1 是钩子，书名在节拍3');
    }
    if (/[？?]/.test(firstBeatText)) {
      errors.push('内容标准:钩子不能用问句 —— 首句要是完整断言（对标 0/61 问句开场）');
    }
    if (cjkCount(firstBeatText) > 20) {
      errors.push(`内容标准:钩子 ${cjkCount(firstBeatText)} 字，超过 20 字 —— 一口说完，先给判断`);
    }
    if (firstBeatText && !/[。！？!?]$/.test(firstBeatText)) {
      errors.push('内容标准:钩子不是完整命题 —— 首句要能独立成立，不把句子劈到报名语后面');
    }
    const victimRe = /(最|往往|都是|全是)[^。！？]{0,12}(没被|不被|没人|没有人)[^。！？]{0,10}(好好对待|善待|珍惜|在乎|爱过)|(都是|全是)别人的错|别人都对不起你/;
    const victim = fullText.match(victimRe);
    if (victim) {
      errors.push(`内容标准:受害者判决「${victim[0]}」—— 不可验证、也不还他清白；改成机制句/人生坐标`);
    }
    const bodyText = script.beats.slice(3).map((b) => b.text).join('');
    if (bookName && bodyText.includes(bookName)) {
      errors.push('内容标准:书名进了正文 —— book-label 只让书做封面/标签/报名书名');
    }
    if (bodyText.includes('《')) {
      errors.push('内容标准:正文出现书名号 —— 书名只进标题/标签/封面');
    }
    if (!VOICE_LIFE_ANCHOR_RE.test(fullText)) {
      errors.push('内容标准:缺少生活实事锚（吃饭/回家/深夜级具体）—— 先事后理');
    }
  }

  // 发布面单一「文案」工件(2026-10-24 立):文案=旁白摘录;「标题」「建议时段」行已废止。
  if (isBookLabel) {
    const captionVerdict = validateCaptionArtifact(script, episode);
    errors.push(...captionVerdict.errors);
    warnings.push(...captionVerdict.warnings);
  }

  // 人称、数字与对举仅作描述，不能据此要求向原文硬塞句子。
  const hasContrast = script.beats.some((beat) => beat.title.includes('对举'))
    || DETAIL_CONTRAST_PATTERNS.some(({ re }) => re.test(fullText));
  const prose = analyzeProse(script.narration, Number(episode.subtitle?.max_chars ?? EPISODE_DEFAULTS.subtitle.max_chars));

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
/** ep046 起新内容规则的集数边界；旧稿按既有口径检查，不回填。 */
export function isContentV2(episode) {
  return Number(String(episode?.episode || '').match(/^ep0*(\d+)$/)?.[1] || 0) >= 46;
}

/** 新集 BRIEF 除种子外，还必须有独有发现与证据锚。 */
export function briefContentGaps(seed) {
  const gaps = [];
  if (!seed?.finding) gaps.push('独有发现');
  if (!seed?.evidence) gaps.push('证据锚');
  if (!seed?.bookReason) gaps.push('选书理由');
  return gaps;
}

/** 书中引文或事实必须有版本/章节/分类明确的证据工件；纯生活材料不强制。 */
export function validateEvidenceArtifact(script, episode, markdown = '') {
  if (!isContentV2(episode)) return { errors: [], warnings: [] };
  const errors = [];
  const warnings = [];
  const bookName = String(episode?.book?.name || '').replace(/[《》]/g, '').trim();
  let foundBookSignup = false;
  const bodyBeats = script.beats.filter((beat) => {
    if (foundBookSignup) return true;
    const sentences = splitNarrationSentences(String(beat.text || ''));
    for (const sentence of sentences) {
      if (bookName && sentence.replace(/[《》]/g, '').includes(bookName)) {
        foundBookSignup = true;
        const after = sentence.split(/《[^》]+》/).slice(1).join('');
        if (/[\u4e00-\u9fffA-Za-z0-9]/.test(after)) return true;
        return false;
      }
    }
    return false;
  });
  const usesBookEvidence = /「[^」]+」/.test(script.narration)
    || /(书中|书里|作者|主人公|这一章|那一章|这一节|人物|情节|意象|概念)/.test(script.narration)
    || bodyBeats.some((beat) => /《[^》]+》/.test(beat.text));
  const template = resolveScriptTemplate(episode);
  if (!usesBookEvidence && template !== 'literary-note') return { errors, warnings };
  const source = String(markdown || '').trim();
  if (!source) {
    errors.push('证据门:使用书中事实/引文，但缺 review/QUOTE_CHECK.md —— 先登记版本、章节/上下文和原文/转述/自撰分类');
    return { errors, warnings };
  }
  if (/证据状态\s*[:：]\s*(待核|未核|缺)/.test(source) || /版本\s*[:：]\s*(待核|未知|未核)/.test(source)) {
    errors.push('证据门:QUOTE_CHECK 仍是待核状态 —— 不可核内容不进正式旁白');
  }
  for (const [label, pattern] of [
    ['书目/版本', /(版本|书名)\s*[:：]\s*\S+/],
    ['章节/上下文', /(章节|上下文)\s*[:：]\s*\S+/],
    ['内容分类', /(分类\s*[（(]?\s*(原文|转述|自撰)|(原文|转述|自撰)\s*[:：])/],
  ]) {
    if (!pattern.test(source)) errors.push(`证据门:QUOTE_CHECK 缺${label}`);
  }
  if (!/证据状态\s*[:：]\s*(已核|已确认)/.test(source)) {
    errors.push('证据门:必须明确“证据状态:已核”—— 模板、待核或未标状态不能进入正式旁白');
  }
  return { errors, warnings };
}

export function renderScriptTemplate(episode, budget, benchmarkNotes = '') {
  const presets = {
    'book-label': [
      ['钩子', '一句独立成立、有明确对象与牵引力的话；按内容选，不套集数句式'],
      ['报名', '节拍2=今天分享的是。[+X]；节拍3=《书名》。[+0.5]；念但不给字幕，不念作者'],
      ['处境', '具体读者处境；不堆“你有没有过”、误解三连或泛化共情'],
      ['证据', '一个生活细节或可核验的书中材料，必须支撑本集独有发现'],
      ['理解或陪伴', '按主任务给有限理解、见证或新视角；被理解/陪伴不强制机制，解释型稿交代条件与边界'],
      ['落点', '许可/领悟/意象/轻行动/反问择一，自然收，不派任务清单，不宣布听众已完成改变'],
    ],
    'literary-note': [
      ['文学命题', '一句书中人物、意象或概念能支撑的具体命题，不先报作者生平'],
      ['报名', '节拍2=今天分享的是。[+X]；节拍3=《书名》。[+0.5]；念但不给字幕，不念作者'],
      ['书中材料', '只选一个人物/意象/概念，少量转述或短引，证据见 QUOTE_CHECK'],
      ['当代处境', '把书中材料翻成读者能认领的具体处境，不写成全书梗概'],
      ['新理解', '从材料长出一个新机制/视角，不用名句堆叠替代解释'],
      ['落点', '领悟/意象/轻行动/反问/许可择一，不强行“愿你”'],
    ],
    // 旧模板只读兼容，新集不再使用。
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
  const isBookLabel = template === 'book-label' || template === 'literary-note';
  return [
    `# SCRIPT — ${episode.title || episode.episode || '未命名'}`,
    '', '## 发布信息(不进旁白)', '',
    // 发布面单一「文案」工件(2026-10-24):标题/建议时段行已废止;定稿时把占位换成旁白摘录。
    `- 文案:${CAPTION_PLACEHOLDER_PREFIX}：从旁白摘最强发现段；2–6 句、73–110 字仅作参考，不强求许可收尾——写手规则 §六）`,
    `- 标签:${buildTags(episode).join(' ')}`,
    '', '## 旁白', '',
    `<!-- 字数参考:${budget.char_budget} 字，计划 ${budget.duration_s}s @ ${episode.wpm} 字/分；不为凑预算增删内容 -->`,
    isBookLabel
      ? `<!-- ${template === 'literary-note' ? '文学微解读：一个人物/意象/概念 + 一个当代处境 + 一个新理解；书中事实与引文须见 QUOTE_CHECK' : '共鸣语录：处境 + 证据锚 + 按主任务需要的理解或陪伴；允许听众仍然说不清，不强制机制、时间纵深或许可收尾'} -->`
      : '<!-- 原文占比目标50%以上，仅作建议；段数可调整，认知、对举按需，原句优先收尾 -->',
    '<!-- 如引用原书原句，用「」标记；改写与自撰不加；引文及事实逐条核对出处 -->',
    benchmarkNotes ? `<!-- 对标侧重:${benchmarkNotes} -->` : null,
    '<!-- 写作提示(本块不进旁白;成稿时整块保留在节拍之外):',
    ...presets[template].map(([name, hint], i) => `  ${i + 1}. ${name}: ${hint}`),
    '-->',
    ...presets[template].flatMap(([name], i) => [`### 节拍 ${i + 1} · ${name}`, '', '']),
  ].filter((line) => line !== null).join('\n');
}

/**
 * 从 BRIEF.md 的选题卡解析本集种子（种子ID/欲望/冲突/规律）。
 * 返回 null 表示未登记、或还是模板占位（{...}）—— 都按"没取种子"处理。
 */
export function parseBriefSeed(md) {
  if (!md) return null;
  const cell = (label) => {
    const m = md.match(new RegExp(`\\|\\s*${label}\\s*\\|([^\\n]*)\\|`));
    return m ? m[1].trim() : '';
  };
  const clean = (s) => (s && !/^\{.*\}$/.test(s) ? s : '');
  const id = clean(cell('种子ID'));
  const desire = clean(cell('欲望'));
  const conflict = clean(cell('冲突'));
  const law = clean(cell('规律'));
  if (!id || !desire || !conflict || !law) return null;
  return {
    id, desire, conflict, law,
    task: clean(cell('心理任务')),
    misconception: clean(cell('表层误因')),
    finding: clean(cell('独有发现')),
    evidence: clean(cell('证据锚')),
    evidenceFile: clean(cell('证据工件')),
    readerSource: clean(cell('读者来源')),
    bookReason: clean(cell('选书理由')),
    ending: clean(cell('落点类型')),
  };
}

/** 写作包清单 —— 让写手不接触原始对话也能开工。 */
export function renderPackManifest(episode, budget, benchmark, seed = null) {
  const isBookLabel = ['book-label', 'literary-note'].includes(resolveScriptTemplate(episode));
  const task = seed?.task || '';
  const taskGuidance = /被理解/.test(task)
    ? '被理解：处境→可感知动作/物件→有限理解或陪伴；不强制误因推翻、机制讲解或证明听众已改变'
    : /陪伴|时间感/.test(task)
      ? '陪伴/时间感：此刻或前后对照→真实细节→时间/陪伴余味；不强制解决问题'
      : /重新解释/.test(task)
        ? '重新解释：处境与表层解释→证据→新视角及边界→轻落点；不把听众写成有缺陷、已被矫正的人'
        : /找到出口/.test(task)
          ? '找到出口：卡住处→材料→一个可信方向及边界；不派任务清单、不承诺疗效'
          : /文学/.test(task)
            ? '借文学看自己：一处已核人物/意象/概念→当代理解；不写全书课或空泛大词'
            : '按 BRIEF 主任务选择最短组织线；没有明确主任务时不自行升级成机制教学';
  return [
    `# 写作包 — ${episode.title || episode.episode}`,
    '',
    `- pack_version: v5`,
    `- 生成时间:${new Date().toISOString()}`,
    '',
    '## 0. 本集种子（必须用它写稿）',
    '',
    seed
      ? [
          `- 种子ID：${seed.id}`,
          `- 欲望：${seed.desire}`,
          `- 冲突：${seed.conflict}`,
          `- 规律：${seed.law}`,
          ...(seed.task ? [`- 心理任务：${seed.task}`] : []),
          ...(seed.misconception ? [`- 表层误因：${seed.misconception}`] : []),
          ...(seed.finding ? [`- 独有发现：${seed.finding}`] : []),
          ...(seed.evidence ? [`- 证据锚：${seed.evidence}`] : []),
          ...(seed.evidenceFile ? [`- 证据工件：${seed.evidenceFile}`] : []),
          ...(seed.readerSource ? [`- 读者来源：${seed.readerSource}`] : []),
          ...(seed.bookReason ? [`- 选书理由：${seed.bookReason}`] : []),
          '',
          '> 正文必须由这颗种子长出来；禁止把某条对标的结论 / 案例 / 金句换词搬进来（写手规则 §〇.5）。种子库见 [seed-bank.md](seed-bank.md)。',
        ].join('\n')
      : (isBookLabel
          ? '> ⚠️ 本集 BRIEF 未登记种子（种子ID / 欲望 / 冲突 / 规律）。2026-10-29 起每集必须先取种子再写稿——去 `seeds/seed-bank.md` 取一颗并填回 BRIEF，再来打包。'
          : ''),
    '',
    '## 0.5 钩子按内容选择（A/B/C 仅作描述）',
    '',
    (() => {
      const epNumber = Number(String(episode.episode || '').replace(/[^0-9]/g, '')) || 0;
      const id = assignHookFamily(epNumber, episode.visual?.hook_family);
      const fam = HOOK_FAMILIES[id];
      return epNumber >= 46
        ? '- 默认按本集独有发现与证据锚选择钩子：处境命题、生活细节、人物结果、文学命题或反常识机制。\n- A/B/C 只用于描述句式与检查近期重复，不由集数决定；显式指定时才按指定族核对。'
        : `- 旧集轮换：${id} ${fam.name} —— ${fam.template}\n- ${fam.note}`;
    })(),
    '',
    '## 1. 写手规则',
    '',
    isBookLabel
      ? '见 [写手规则](writer-rules.md)、[写稿审稿清单](script-review-checklist.md) 与 [选题与选书](selection.md)：生活材料独立支撑发现，选书理由另行成立；本文件为生成时快照，规则修改后重新打包'
      : '见 [写手规则](writer-rules.md)，以原文为主线，先读选句与审核要求；本文件为生成时快照，规则修改后重新打包',
    '本集方向见 [BRIEF](../BRIEF.md)',
    '',
    '## 1.5 主任务、认领与语言工艺',
    '',
    '> 规则见 [写手规则](writer-rules.md) 与 [口播审阅·语言工艺](narration-craft.md)；本节是执行摘要，不替代原文。',
    '',
    `- 本集主任务：${task || '见 BRIEF；不得默认把所有稿写成机制教学'}`,
    `- 最短组织线：${taskGuidance}`,
    '',
    '**认领而非指认（人工验收）**：',
    '1. 可观察动作与补写内心分开；没有材料时，不替“你”指定动机、缺陷或心理结果',
    '2. 允许听众只认同一部分、仍然说不清、暂时没有进步；不靠“你总/你还没/你终于”制造被点名感',
    '3. 若结尾确认听众发生变化，只写前文支持的微小变化，不宣布“终于说出/终于明白/终于讲清”；余味和陪伴收尾不要求变化',
    '4. 主线与温柔分别验收；结构清楚、机检通过不代表有共鸣或适合口播',
    '',
    '**工艺按需，不设配额**：首句立场、共同经验、叹息规律、重新命名、时间纵深、词锋、回环均按材料选。',
    '至少一处真实具体材料是底线；解释型稿检查条件与句间因果，共鸣/陪伴稿保留画面与呼吸。',
    '不大词连发，不多比喻拼盘，不伪名言，不疗效承诺。',
    '',
    '## 2. 本集任务',
    '',
    `- 计划时长:${budget.duration_s}s，仅作预算；不为凑时长删改必要内容`,
    `- 语速预算:${episode.wpm} 字/分；成片以音频实测为准`,
    `- 中文字数预算:${budget.char_budget} 字(±10%)`,
    `- 起稿段数参考:${budget.beats}；允许合并、删减和重排，不要求槽位齐全`,
    ...(isBookLabel ? ['- 结构：钩子 → 报名 → 处境/命题 → 材料 → 按主任务需要的理解或陪伴 → 落点；不强求机制、造词、排比、时间纵深或许可收尾'] : []),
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
    ...(isBookLabel ? [
      '- 动笔前写一句主任务最短组织线（旁白之外）；被理解/陪伴不强制误因推翻或机制教学，解释型稿交代条件与边界',
      '- 按 script-review-template.md 写 review/SCRIPT-REVIEW.md：认领/指认、来源与选书关联、阻塞项和复核结论必须明确；未关闭阻塞项不交终稿',
      '- 共鸣/陪伴稿保留画面与呼吸；解释型稿检查举例/解释/转折/因果/收束，不用回环或漂亮插句遮断口',
    ] : []),
    '- 存疑事实标注,不编造引文',
    isBookLabel
      ? '- 证据锚支持独有发现，选书理由独立成立；不得先定流行痛点再拿未核简介贴书。使用书中事实/引文时写 review/QUOTE_CHECK.md，无法核验就不进正式旁白'
      : '- 原文占比目标50%以上，仅作编辑建议；不规定引文处数，不为凑比例拆引文',
    isBookLabel
      ? '- 落点由前文自然走到；许可/领悟/意象/轻行动/反问择一，不派任务清单'
      : '- 优先用承接全文的原书原句收尾；认知、对举按需，不强加人称和回问',
    '- 引用原书原句不是必需项（2026-10-29 起默认不引书）；如确要引用，自行用「」标记并逐字核对、写入 review/QUOTE_CHECK.md，待核内容不进旁白',
    '- 选句同时检查单句是否有力量、上下文是否连贯；删掉某段更顺，就删除该段',
    '',
  ].join('\n');
}
