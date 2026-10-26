/**
 * 正文结构口径 —— 对齐「对标账号A」（57 条实测）。
 *
 * 2026-10-26 用户裁决：正文一律按对标账号A结构写，不再走「旁白全文 + 书锚」那套叙事体。
 *
 * 对标账号A实测参数（n=57，已剥话题标签）：
 *   长度中位 88 字（p25–p75 = 73–110）
 *   句数中位 3 句（p25–p75 = 2–3）
 *   单句中位 27 字（p25–p75 = 20–38），总平均 33.1 字/句
 *   开头：陈述 50/57、祈使 7/57、**问句 0/57**
 *   引号引用 0/57、书名号 0/57
 *   收尾：得出式（「你终会明白…」「能拯救你的，永远…」），不说教不发问
 *
 * 注意：对标账号A正文**不带书名号**，书名只活在话题标签里。这是该口径的明确组成，
 * 不是遗漏 —— 所以 BOOK_TITLE_MISSING 这条校验在本口径下必须停用。
 */

/** 结构阈值。超出即判不达标，用于写作与发布前校验。 */
const DESC_RULES = {
  minChars: 40,          // 对标账号A p10 约 40 字，低于此信息量不足
  maxChars: 160,         // 对标账号A p90 约 160 字，高于此开始回到叙事体
  targetChars: [73, 110],// p25–p75，主区间
  minSentences: 2,
  maxSentences: 6,       // 对标账号A句数分布 p50=3 / p75=4 / p90=6，≤5 句占 84%
  maxSentenceChars: 60,  // 单句不超 60 字（对标账号A p90）
  allowQuestionOpening: false,
  allowQuotes: true,     // 允许「」引用金句（对标账号A 0/57，但不禁止，属加分项）
};

/** 按句末标点切句，保留标点。 */
function splitSentences(text) {
  return String(text || '')
    .replace(/\s+/g, '')
    .split(/(?<=[。！？])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 正文结构体检：返回错误码数组，空数组 = 达标。 */
function descErrors(desc) {
  const errors = [];
  const text = String(desc || '').trim();
  if (!text) return ['DESC_EMPTY'];

  const sentences = splitSentences(text);
  const chars = [...text].length;

  if (chars < DESC_RULES.minChars) errors.push('DESC_TOO_SHORT');
  if (chars > DESC_RULES.maxChars) errors.push('DESC_TOO_LONG');
  if (sentences.length < DESC_RULES.minSentences) errors.push('DESC_TOO_FEW_SENTENCES');
  if (sentences.length > DESC_RULES.maxSentences) errors.push('DESC_TOO_MANY_SENTENCES');

  const longest = sentences.reduce((m, s) => Math.max(m, [...s].length), 0);
  if (longest > DESC_RULES.maxSentenceChars) errors.push('DESC_SENTENCE_TOO_LONG');

  // 对标账号A 57 条零问句开头 —— 问句在信息流里会被截断成悬念，效果不如陈述。
  if (!DESC_RULES.allowQuestionOpening && /[？?]/.test(sentences[0] || '')) {
    errors.push('DESC_QUESTION_OPENING');
  }

  // 正文不应带书名号（书名只在标题与话题里）。
  if (/《[^》]+》/.test(text)) errors.push('DESC_HAS_BOOK_MARK');

  return errors;
}

/** 结构摘要，给人看（写作自检、发布前打印）。 */
function descProfile(desc) {
  const text = String(desc || '').trim();
  const sentences = splitSentences(text);
  return {
    chars: [...text].length,
    sentences: sentences.length,
    sentenceLens: sentences.map((s) => [...s].length),
    longest: sentences.reduce((m, s) => Math.max(m, [...s].length), 0),
    opening: sentences[0] || '',
    inTargetRange: [...text].length >= DESC_RULES.targetChars[0]
      && [...text].length <= DESC_RULES.targetChars[1],
  };
}

module.exports = { DESC_RULES, splitSentences, descErrors, descProfile };
