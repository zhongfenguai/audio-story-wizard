/**
 * 文稿层:SCRIPT.md 的解析、校验与模板生成。
 *
 * 纪律:能机器判定的都写成断言(字数/节拍数/禁用开场句/CTA 词),
 * 不留给"Agent 记得"。
 */

import { splitChineseCue } from './media.mjs';
import { PROSE_TARGETS, buildTags, EPISODE_DEFAULTS } from './project.mjs';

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
 * 从 BENCHMARKS.md 里抽出「学 / 避 决策」小节。
 *
 * 对标从"门控"降级为"输入"之后,必须真的被写作包消费掉 ——
 * 否则它在流程里就是个占位符(之前只往包里塞了一句"已抓取 N 份证据")。
 */
export function extractBenchmarkNotes(markdown) {
  const text = String(markdown);
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,3}\s*\d*\.?\s*学\s*[/、]\s*避/.test(l));
  if (start < 0) return '';
  const out = [];
  for (let i = start; i < lines.length; i++) {
    if (i > start && /^##\s/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}

const CTA_PATTERNS = [
  { re: /点(个)?关注/, why: '喊关注' },
  { re: /双击|点赞|点个赞/, why: '喊点赞' },
  { re: /评论区|扣个?[一1]/, why: '求评论(评论用「可回答的具体问题」钩子引,不喊 —— 见 writer-rules 落点节第 7 条)' },
  // ⚠️ 必须是 `转发?给` 而不是 `转发给`:ep004~ep007 的实际写法是「把这条片子**转给她**」,
  // 老 pattern 只写「转发给」→ 四条已发/待发稿件全部漏拦(2026-10-08 补)。
  { re: /转发?给|分享给身边/, why: '喊转发(2026-10-08 永久规则:落点不许嘴上喊转发,'
      + '「把这条转给…」式句子直接拦;可转发性靠情绪落点自证,见 writer-rules 落点节第 5 条)' },
];

// 开场泛化问句 —— 2026-10-07 ep007 DOU+ 诊断实锤的流失主因:留存曲线前 8s 流失快于同类。
// 只查第 1 节拍,窄匹配,免误伤(正文偶发的假设问句不禁)。
// ⚠️ 2026-10-09 更正:旧注释写「2026-10-08 用户裁决:第 1 句是全账号固定开场句式」——**那条裁决不存在**
// (用户 10-08 只说"ep009 那一集别改了",被升格成账号铁律 + 误署用户的名,已撤)。
// 这里只拦"泛化 + 纯心情套话"的具体措辞,别扩成"第 1 句必须含专名" —— 判据的职责是点出信号,不替作者选句式。
const GENERIC_OPENER_PATTERNS = [
  { re: /你有没有过?这样的?(时刻|时候|经历)/, why: '泛化共鸣问句开场' },
  { re: /你是否也?曾经/, why: '泛化共鸣问句开场' },
  { re: /有没有那么?一刻/, why: '泛化共鸣问句开场' },
];

/**
 * 开场具体锚 —— 2026-10-09 外部调研立（证据见 `references/opening-hooks.md`）。
 *
 * 三条独立证据指向同一件事：**开场要"具体"（有时间/动作/矛盾），不能是抽象套话**。
 *   ① 外部 A/B 三组：倒叙·高潮前置 85%/52% ＞ 冲突+疑问 78%/45% ＞ 标准问候 42%/18%
 *   ② 书单视频四段结构（海螺社）：把"金句开场"列为头号错误——"金句是结论，结论没有钩子"
 *   ③ 荐书账号变量表（帆软）："这本书值得读吗" vs "工作三年后最容易误解的一个问题"→ 后者更好
 * 同源规则早就写在 `assets/writer-rules.md`「开场第 1 句」节（"第 2 句必须立刻落到本集专名"），
 * 但**一直只有文档、零判据** —— 正是 `抖音起量-框架层待办.md` 记的那个病：
 * 「规则写在文档里、没有任何判据，等于没定」。
 *
 * ⚠️ 形态是 **warning，不是 error**：判据只报「整个钩子段一个具体锚都没有」，
 * **不判"第 1 句必须含专名"** —— 它替人**点出信号**，不替人**决定用哪种句式**。
 */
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
 * 前提是化过(繁体转简体、称谓统一、删掉纯讲道理的部分)—— 见 writing-craft 第四步 b。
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

/**
 * 原文摘抄配比 —— 2026-10-08 对标 5 支实测立。
 *
 * 对标的正文**书摘+金句占 60%~100%**(《我的阿勒泰》那条几乎通篇书摘);
 * 我们 ep009 v3 只有 2 句摘抄 = 32/301 字 ≈ **11%**,差 5 倍。用户反馈"原文摘抄少了"。
 *
 * 机检口径:**摘抄必须用直角引号「」包裹**(书名号《》是书名,不参与统计)。
 * 判据:至少 2 处 + 占中文字数 ≥25%。只判 warning(配比是方法结论,不是用户裁决)。
 *
 * ⚠️ 直角引号只用来标**书里的原句**;讲书人自己的话不要用,否则配比会被算虚高。
 */
const EXCERPT_MIN_COUNT = 2;
const EXCERPT_MIN_RATIO = 0.25;

/** 对标 5 支 50 秒稿实测语速区间(2026-10-08,OCR 逐字稿 ÷ 时长)。 */
const BENCHMARK_WPM = [305, 369, 336];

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
 * 稿子 2.0 —— 三段骨架 + 槽位装配(2026-10-11 用户拍板落地,样稿 ep017 证词型 / ep018 物串型)。
 *
 * 为什么不再是"六拍":跨账号实测(拓读 6 拍 / 对标账号E 21 句 / 对标账号D流式)证明拍数从来不是
 * 约束,**转换密度**才是;六拍只是"六拍叙事型"一个预设。槽按书型装配,规则见
 * assets/writer-rules.md「稿子 2.0」节。
 *
 * 判据面(**2026-10-11 起 = 产线默认**:episode.yaml 不写 framework 也按 2.0 判;
 *   老六拍集要回退,显式写 `script: { framework: 1 }`,2.0 判据零介入):
 *   ① 认知槽 ≥1 = error —— 2026 打假危机后"真读过细节"是 AI 产线护城河,六拍老稿缺的正是这一槽;
 *      节拍标题里必须有一个标「认知」(课本重逢/年号换算/序语背书/版本史实),且要双源核实。
 *   ② 落点三选型声明 = warning —— 末拍标题必须声明**且只声明一个**:反问 / 陈述留白 / 回环。
 *      写进标题,轮换判据(③)才有据可查;标题同时留几个候选名 = 没选。
 *   ③ 落点轮换 = warning —— 同一落点型不连续 3 集(防"集集同稿"的句式指纹)。
 *      历史由 cmdScript 扫同目录各集 SCRIPT.md 收集(context.endingHistory)。
 *   ④ 拍数选配 4~7 = warning —— 槽位数按书型从模板预设选,不作硬约束。
 */
const FRAMEWORK2_ENDING_TYPES = ['反问', '陈述留白', '回环'];

/** 解析本集生效的稿子框架:本集 yaml 显式写的赢,缺省吃 EPISODE_DEFAULTS.script(2026-10-11 起 = 2)。 */
export function resolveFramework(episode) {
  return Number(episode?.script?.framework ?? EPISODE_DEFAULTS?.script?.framework ?? 1);
}

/** 末拍标题里声明的落点型;恰好一个才算声明成功(0 个 = 没声明,≥2 个 = 没选)。 */
export function endingTypeOf(title) {
  const hits = FRAMEWORK2_ENDING_TYPES.filter((t) => String(title).includes(t));
  return hits.length === 1 ? hits[0] : null;
}

/** 机器可判定的断言。errors 会导致命令非零退出。 */
export function validateScript(script, episode, budget, context = {}) {
  const errors = [];
  const warnings = [];

  if (!script.beats.length) {
    errors.push('没有解析到任何「### 节拍」段落 —— SCRIPT.md 结构不对');
    return { errors, warnings, stats: { chars: 0, beats: 0, beatsExpected: budget.beats } };
  }

  const expectedBeats = Number(episode.beats || budget.beats);
  if (script.beats.length !== expectedBeats) {
    errors.push(`节拍数 ${script.beats.length} 与 episode.yaml 的 beats=${expectedBeats} 不一致`);
  }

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
  for (const { re, why } of BANNED_PATTERNS) {
    if (re.test(fullText)) errors.push(`命中禁用项:${why}`);
  }
  // 归属语:读者素材要当感慨说,不能"有人写道/还有人写"(2026-10-08 用户裁决)
  for (const { re, why } of ATTRIBUTION_PATTERNS) {
    const m = fullText.match(re);
    if (m) {
      errors.push(`命中${why}:"${m[0]}" —— 读者素材直接化进旁白当感慨,不要引出说话人(见 writing-craft 第四步 b)`);
    }
  }
  // 开场泛化问句只判第 1 节拍(2026-10-07 新增,ep007 诊断规则闭环)
  if (script.beats.length && script.beats[0].text) {
    for (const { re, why } of GENERIC_OPENER_PATTERNS) {
      if (re.test(script.beats[0].text)) {
        errors.push(`第 1 节拍命中${why}:"${script.beats[0].text.slice(0, 24)}…" —— 开场第 1 句要"具体"(有时间/动作/矛盾),禁泛化套话;第 2 句必须立刻落到本集专名,见 writer-rules「开场第 1 句:要"具体",不要抽象套话」`);
      }
    }
    // 开场具体锚(2026-10-09 外部调研立,依据见 OPENING_ANCHOR_PATTERNS 注释 + references/opening-hooks.md)。
    // 钩子段的界 = **栏目语之前**的所有句,与 `glm check` 的钩子时间轴判据同一个界(别各划各的)。
    const slogan = String(episode?.visual?.intro_slogan ?? '今天分享的是').trim();
    // 剥掉配音标记 [+1.3]:它只切句、不进 TTS,不该被当成正文参与判锚
    const beat1 = String(script.beats[0].text).replace(/\[\+\s*[\d.]+\s*\]/g, '');
    const cut = slogan ? beat1.indexOf(slogan) : -1;
    const hookPart = cut > 0 ? beat1.slice(0, cut) : beat1;
    const anchors = OPENING_ANCHOR_PATTERNS.filter((p) => p.re.test(hookPart)).map((p) => p.why);
    if (hookPart.trim() && !anchors.length) {
      warnings.push(`开场钩子段一个具体锚都没有("${hookPart.trim().slice(0, 20)}…")`
        + ' —— 三处外部证据同指:开场要"具体"(有时间/动作/矛盾),抽象套话没有接口。'
        + '至少补一个数字/时间(如"十七年""四十岁")或书名,或把第 1 句换成具体场景'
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
  // 落点人称:最后一句要落在"你"身上,不能落在书/角色/作者身上(2026-10-08 逐拍对比立)
  const lastBeat = script.beats[script.beats.length - 1];
  if (lastBeat && lastBeat.text) {
    // 只取旁白本身:节拍正文后面常跟「> 修订注」「## 发布信息」,不剥掉会把注释当成落点末句
    const narrationOnly = lastBeat.text
      .split('\n')
      .filter((line) => line.trim() && !/^\s*(>|#{1,6}\s|-{3,}|\*)/.test(line))
      .join('\n')
      .split('>')[0]   // 节拍正文可能是单行字符串(换行被并掉),只能按 '>' 切断尾注
      .split('##')[0];
    const tail = narrationOnly.split(/[。！？\n]/).filter(Boolean).pop() || '';
    if (tail && !/[你我]/.test(tail)) {
      warnings.push(`落点末句"${tail.slice(0, 22)}…"没有「你/我」—— 结尾要把话交回听众,不是交代书的结局`);
    }
  }

  // ---- 稿子 2.0 判据(2026-10-11 起默认启用;老六拍集 yaml 写 script.framework: 1 回退)----
  if (resolveFramework(episode) === 2) {
    if (!script.beats.some((b) => b.title.includes('认知'))) {
      errors.push('稿子 2.0:全稿没有「认知槽」—— 至少 1 个节拍标题要标「认知」(课本重逢/年号换算/序语背书),'
        + '双源核实后逐条进 review/QUOTE_CHECK.md;真读过细节是打假危机后的护城河,六拍老稿缺的正是这一槽');
    }
    const declared = FRAMEWORK2_ENDING_TYPES.filter((t) => (lastBeat?.title || '').includes(t));
    if (!declared.length) {
      warnings.push('稿子 2.0:末拍标题没声明落点型 —— 三选型(反问/陈述留白/回环)选一个写进标题,'
        + '轮换判据才有据可查(写在正文里不算,机器只认标题)');
    } else if (declared.length > 1) {
      warnings.push(`稿子 2.0:末拍标题同时留着「${declared.join('/')}」—— 落点型只能留一个,把没选的从标题删掉`);
    } else {
      const prev2 = (context.endingHistory || []).filter((h) => h?.type).slice(-2);
      if (prev2.length === 2 && prev2.every((h) => h.type === declared[0])) {
        warnings.push(`落点型「${declared[0]}」到本集已连续 3 集(${prev2.map((h) => h.episode).join('/')}/本集)—— 三选型轮换,本集换一个`);
      }
    }
    if (script.beats.length < 4 || script.beats.length > 7) {
      warnings.push(`槽位数 ${script.beats.length} 超出 2.0 选配区间 4~7 —— 拍数从来不是约束(转换密度才是),`
        + '但 4 槽以下装不下认知+对举+落点,7 槽以上会散');
    }
  }
  // 低频金句句式只查超密度,不判有无 —— 依据见 PUNCHLINE_PATTERNS 的注释
  for (const { re, limit, name } of PUNCHLINE_PATTERNS) {
    const hits = (fullText.match(re) || []).length;
    if (hits > limit) {
      warnings.push(`「${name}」出现 ${hits} 次,超过对标上限 ${limit} 次 —— 它是低频金句装置,反复用就成了 AI 腔`);
    }
  }

  // ---- 素材配比(2026-10-08 对标 5 支实测立):摘抄占比 + 生活细节对举 ----
  const excerpt = excerptStats(fullText, script.chars);
  if (excerpt.count < EXCERPT_MIN_COUNT) {
    warnings.push(
      `原文摘抄只有 ${excerpt.count} 处(下限 ${EXCERPT_MIN_COUNT})—— 书里的原句要用「」标出来,`
      + '至少 2 处(节拍 3、节拍 5 各一)。对标正文摘抄+金句占 60%~100%,我们是主要差距'
    );
  } else if (excerpt.ratio < EXCERPT_MIN_RATIO) {
    warnings.push(
      `原文摘抄占比 ${(excerpt.ratio * 100).toFixed(0)}%(「」内 ${excerpt.chars}/${script.chars} 字)`
      + ` 低于下限 ${EXCERPT_MIN_RATIO * 100}% —— 多摘书里的原句,少用自己的概括`
    );
  }
  // 2.0 的对举有五种句法轮换(时间换算/身体记忆/物件换算/凡俗雅化/身份对举),
  // 下面的正例库只覆盖"物件换算"一派 —— 节拍标题声明了「对举」槽即视为"有",质量交人判(与认知槽同口径)。
  const declaredContrast = resolveFramework(episode) === 2
    && script.beats.some((b) => b.title.includes('对举'));
  const hasContrast = declaredContrast || DETAIL_CONTRAST_PATTERNS.some(({ re }) => re.test(fullText));
  if (!hasContrast) {
    warnings.push('全片没有生活细节对举(物件换算/反差)—— 对标最强记忆点,如「一杯奶茶能买 10 个鸡蛋,可烦躁时总不能吞 10 个鸡蛋」');
  }

  // 文笔体检:与时长/字数同等对待,不达标就提醒(不阻塞,文笔有合理波动)
  const prose = analyzeProse(script.narration, Number(episode.subtitle?.max_chars || 12));
  // 只对人称密度与数字密度判定 —— 这两个直接来自文本,不受断句器影响;
  // 节奏/对偶/文采无法在不解析语义的前提下机检,交给人判。
  const targets = PROSE_TARGETS;
  const person = prose.you_per_k + prose.wo_per_k;
  if (person < targets.person_per_k[0]) {
    warnings.push(`你+我 人称密度 ${person.toFixed(1)}/千字 低于对标下限 ${targets.person_per_k[0]} —— 太像旁白,不像对一个人说话`);
  }
  if (prose.digit_per_k < targets.digit_per_k[0]) {
    warnings.push(`数字密度 ${prose.digit_per_k}/千字 低于对标下限 ${targets.digit_per_k[0]} —— 多用具体数字替代形容词`);
  }

  const wpm = Number(episode.wpm || budget.wpm);
  const estimated = (script.chars / wpm) * 60;
  if (enforceBudget && Math.abs(estimated - budget.duration_s) > budget.duration_s * 0.15) {
    warnings.push(`按 ${wpm} 字/分估算时长 ${estimated.toFixed(1)}s,与计划值 ${budget.duration_s}s 差超过 15%(参考值,不是硬限制)`);
  }
  // 对标语速实测 305~369(中位 336)字/分;低于 305 说明同样的字数我们要多花十几秒。
  // 只提示不改 —— 语速是音色与剪辑节奏的共同结果,改 wpm 要连配音一起验收。
  if (wpm < BENCHMARK_WPM[0]) {
    warnings.push(`语速 ${wpm} 字/分低于对标实测下限 ${BENCHMARK_WPM[0]}(对标 ${BENCHMARK_WPM[0]}~${BENCHMARK_WPM[1]},中位 ${BENCHMARK_WPM[2]})—— 同样的字数我们要多说十几秒`);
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
      has_detail_contrast: hasContrast,
    },
  };
}

/** 生成 SCRIPT.md 骨架 —— 节拍来自对标实测的 6 拍结构。 */
export function renderScriptTemplate(episode, budget, benchmarkNotes = '') {
  // 六拍素材配比 —— 2026-10-08 对标 5 支 50 秒稿实测重排(见 writing-craft §三·七)。
  // 与旧骨架最大的两处差别:①节拍 3 从「拔高议论」改成「原文摘抄」;②新增节拍 4「生活细节对举」。
  // 目标配比:故事 20% + 摘抄 30% + 细节 15% + 落点/感慨 18% + 钩子 12%。
  const sixBeatPlan = [
    ['开场钩子', '处境句,对"你"说;前 2 句里必须有"你"(画面接快闪蒙太奇)'],
    ['书锚·故事', '书里发生了什么 —— 只写**一个场景**,有人物有动作,一句一镜头;情节概述全片 ≤1 句'],
    ['原文摘抄①', '书里最有名/最贴题的那句,**用「」包裹**直接念,不改写'],
    ['生活细节对举', '把书拉到今天:两个具体物件的换算或反差(对标最强记忆点)'],
    ['摘抄②+金句连发', '第二处「」摘抄打底,接自己的对偶/排比短句'],
    ['情绪落点', '读者感慨化进旁白(不带归属语)+ 短句或回环,末句主语必须是"你"'],
  ];

  // 稿子 2.0(2026-10-11 拍板,**当天起为产线默认**):三段骨架 + 槽位装配。episode.yaml 不写
  // framework 也按 2.0 出槽位骨架;`script.template` 选预设(six-beat|testimony|object-chain),
  // 缺省 six-beat;老六拍集回退写 `script: { framework: 1 }`(出旧六拍骨架,2.0 判据不查)。
  // 每个预设都自带「认知槽」拍(判据 ① 是 error)和末拍三选型占位(选一个,把其余从标题删掉)。
  const slotPresets2 = {
    // 六拍叙事型 —— 叙事小说主力;六拍的 2.0 版,认知槽并进摘抄拍。
    'six-beat': [
      ['开场钩子', '钩型轮换(结果前置/生涯切面/金句前置);第 2 句落到本集专名(书名/人名/物件)'],
      ['书锚·故事', '只写**一个场景**,有人物有动作,一句一镜头;情节概述全片 ≤1 句'],
      ['原文摘抄①+认知槽', '「」原句直接念;同拍给认知增量(课本重逢/年号换算/序语背书),双源核实并进 review/QUOTE_CHECK.md'],
      ['生活细节对举', '句法轮换:时间换算/身体记忆/物件换算/凡俗雅化/身份对举 —— 翻近三集 SCRIPT.md 别撞指纹'],
      ['摘抄②+金句连发', '第二处「」打底;金句长在物上、指向具体人事(防拼好句)'],
      ['情绪落点(三选型:反问/陈述留白/回环,选一留名)', '可转给某个人的话;禁升华禁CTA;同一落点型不连续 3 集'],
    ],
    // 证词型 —— 小说/回忆录;书是作者留给听众的证词(ep017 样稿)。
    testimony: [
      ['开场钩子·结果前置', '先亮不可逆的结局(她再没回过……);第 2 句落本集专名'],
      ['书锚·证物', '一个场景/一件证物,课本重逢优先;一句一镜头'],
      ['认知槽', '真读过证据:主人已不在/序语/年表 —— 双源核实,逐条进 review/QUOTE_CHECK.md'],
      ['对举', '身体记忆或身份对举(破"三秒钟"时间换算指纹)'],
      ['摘抄+金句连发', '「」原句打底;大句子长在物上'],
      ['情绪落点(三选型:反问/陈述留白/回环,选一留名)', '陈述留白优先(破反问连发);末句把话交回"你"'],
    ],
    // 物串型 —— 散文集,无情节主线:**撤书锚,物 1/物 2 代之**(ep018 样稿)。
    'object-chain': [
      ['开场钩子·金句前置', '全书最硬的那句原话开场;第 2 句说"写这句话的人"'],
      ['认知槽', '年号倒计时/课文没讲的下半截/作者处境 —— 双源核实,逐条进 review/QUOTE_CHECK.md'],
      ['物 1', '全书第一记忆物:「」原句 + 一句一镜头'],
      ['物 2', '第二记忆物,与物 1 调性对照(雪/月、灯/戏)'],
      ['对举', '把"癖/物"拉到听众身上:你肯不肯 / 你还剩几件'],
      ['情绪落点(三选型:反问/陈述留白/回环,选一留名)', '回环优先:回到钩子那个字/那个物'],
    ],
  };

  const isV2 = resolveFramework(episode) === 2;
  const beatPlan = isV2
    ? (slotPresets2[episode?.script?.template ?? EPISODE_DEFAULTS?.script?.template] || slotPresets2['six-beat'])
    : sixBeatPlan;
  const beats = Array.from({ length: Number(episode.beats || budget.beats) }, (_, i) => {
    const [name, hint] = beatPlan[i] || [`节拍 ${i + 1}`, '按骨架推进'];
    return [
      `### 节拍 ${i + 1} · ${name}`,
      `<!-- ${hint} -->`,
      '',
      '',
    ].join('\n');
  });

  return [
    `# SCRIPT — ${episode.title || episode.episode || '未命名'}`,
    '',
    '## 发布信息(不进旁白)',
    '',
    `- 标题:${episode.book?.name ? `今天我们读《${episode.book.name}》 —— {一句钩子}` : '{标题:另取一条金句原文}'}`,
    `- 标签:${buildTags(episode).join(' ')}`,
    `- 建议时段:${episode.publish?.window || '12:00-14:30'}`,
    '',
    '## 旁白',
    '',
    `<!-- 预算:${budget.char_budget} 字(±10% → ${Math.round(budget.char_budget * 0.9)}~${Math.round(budget.char_budget * 1.1)}),${budget.beats} 个节拍,目标 ${budget.duration_s}s @ ${episode.wpm} 字/分 -->`,
    '<!-- 素材配比(对标实测):故事 20% + 原文摘抄 ≥25%(用「」标记,至少 2 处) + 生活细节对举 15% + 感慨/落点 18% -->',
    '<!-- 禁用:开场泛化问句/对标账号的开场标识句;禁订阅类喊话,评论用钩子问题引(writer-rules 三A与落点节) -->',
    isV2 ? '<!-- 稿子 2.0:认知槽≥1(error)+ 末拍标题声明落点三选型(选一个留名)+ 同一落点型不连续 3 集;槽位按书型装配,见 writer-rules「稿子 2.0」节 -->' : null,
    benchmarkNotes ? `<!-- 对标侧重:${benchmarkNotes} -->` : null,
    '',
    ...beats,
    '',
  ].filter((line) => line !== null).join('\n');
}

/** 写作包清单 —— 让写手不接触原始对话也能开工。 */
export function renderPackManifest(episode, budget, benchmark) {
  return [
    `# 写作包 — ${episode.title || episode.episode}`,
    '',
    `- pack_version: v1`,
    `- 生成时间:${new Date().toISOString()}`,
    '',
    '## 1. 写手规则',
    '',
    '见 `assets/writer-rules.md`(拓读ToDo 范式默认版)',
    '',
    '## 2. 本集任务',
    '',
    `- 时长:${budget.duration_s}s(区间 50~59)`,
    `- 语速:${episode.wpm} 字/分`,
    `- 中文字数预算:${budget.char_budget} 字(±10%)`,
    `- 节拍数:${budget.beats}(每拍 ${budget.beat_seconds}s)`,
    `- 底图:${budget.images} 张(每张 ${budget.image_seconds}s)`,
    `- 挂靠:${episode.book?.name ? `《${episode.book.name}》 ${episode.book.author || ''}` : '(待定)'}`,
    '',
    '## 3. 对标侧重(证据见 benchmarks/)',
    '',
    benchmark ? benchmark : '_尚未运行 `glm bench`_',
    '',
    '## 4. 交付要求',
    '',
    '- 返回完整一稿,写进 `SCRIPT.md` 的 `## 旁白` 下,按 `### 节拍 N · 名称` 分段',
    '- 存疑事实标注,不编造引文',
    '- 落点句必须能回答"读者会想转给谁"',
    '',
  ].join('\n');
}
