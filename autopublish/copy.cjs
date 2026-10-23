/**
 * 两边发布文案的唯一派生处。
 * 有 hook / book / body / tags 时，抖音标题、视频号短标题和描述都从这里来，不许各写各的。
 * desc / shortTitle 格式保留原文，并校验书名、话题和短标题。
 */

const DOUYIN_TITLE_MAX = 30;
const CHANNELS_TITLE_MAX = 16;

/**
 * 抖音固定话题 —— 每条抖音作品必挂，**只作用于抖音**，视频号仍旧只走 spec.tags。
 * 换固定词只改这一行：materialize 是所有抖音发布入口的唯一派生处，改完全量生效。
 */
const DOUYIN_PINNED_TAGS = ['好书分享', '情感疗愈', '治愈系文字分享'];
/** 退役词：历史上曾当固定词写进 spec.tags，合并时剔除，否则每集话题会堆到 7~8 个。 */
const DOUYIN_RETIRED_TAGS = new Set(['情感共鸣', '治愈', '文字的力量']);

function chars(text) {
  return [...String(text || '')];
}

/** 视频号短标题：去掉逗号，超长从末尾截到 16 字。 */
function channelsShortTitle(hook) {
  const clean = String(hook || '').replace(/[，,]/g, ' ').replace(/\s+/g, ' ').trim();
  const list = chars(clean);
  if (list.length <= CHANNELS_TITLE_MAX) return clean;
  return list.slice(0, CHANNELS_TITLE_MAX).join('').trim();
}

/** 抖音标题保留书名，已有书名时不重复追加，超长时优先保留书名。 */
function douyinTitle(hook, book) {
  const mark = `《${book}》`;
  if (String(hook).includes(mark) && chars(hook).length <= DOUYIN_TITLE_MAX) return String(hook);
  const suffix = `｜${mark}`;
  const room = Math.max(0, DOUYIN_TITLE_MAX - chars(suffix).length);
  return chars(String(hook).replaceAll(mark, '')).slice(0, room).join('') + suffix;
}

/** 视频号描述：正文 + 作者书名 + 同一组话题。正文里已经有的不再重复。 */
function channelsDesc({ body, book, author, tags }) {
  let text = String(body || '').trim();
  const mark = `《${book}》`;
  if (book && !text.includes(mark)) text = `${text}${author || ''}${mark}`;
  const existing = new Set([...text.matchAll(/#([^\s#]+)/g)].map((match) => match[1]));
  const missing = (tags || []).map((tag) => String(tag).replace(/^#/, '').trim()).filter(Boolean)
    .filter((tag) => !existing.has(tag));
  if (missing.length) text = `${text} ${missing.map((tag) => `#${tag}`).join(' ')}`.trim();
  return text;
}

function materialize(spec) {
  if (!spec || !spec.hook || !spec.book || !spec.body || !Array.isArray(spec.tags) || !spec.tags.length) return null;
  const tags = [...new Set(spec.tags.map((tag) => String(tag).replace(/^#/, '').trim()).filter(Boolean))];
  // 抖音话题 = 固定词（前置） + 本集动态词（作者、书名…）。
  // 动态词取自 douyinTags（显式覆盖）或共用的 tags，并剔除固定词与退役词 —— 否则每集会堆到 7~8 个。
  const douyinSource = Array.isArray(spec.douyinTags) ? spec.douyinTags : tags;
  const douyinDynamic = douyinSource
    .map((tag) => String(tag).replace(/^#/, '').trim())
    .filter((tag) => tag && !DOUYIN_PINNED_TAGS.includes(tag) && !DOUYIN_RETIRED_TAGS.has(tag));
  const douyinTags = [...new Set([...DOUYIN_PINNED_TAGS, ...douyinDynamic])];
  return {
    video: spec.video || null,
    hook: spec.hook,
    book: spec.book,
    tags,
    douyin: {
      title: douyinTitle(spec.hook, spec.book),
      desc: String(spec.body).trim(),
      tags: douyinTags,
    },
    channels: {
      shortTitle: channelsShortTitle(spec.hook),
      desc: channelsDesc({ body: spec.body, book: spec.book, author: spec.author, tags }),
      // markTag（视频标注=含AI生成内容）已随 2026-10-24 全局规则移除：发布不再选 AI 标注。
      // 存量 spec 里的 markTag 只是历史记录，发布流程不再消费。
    },
  };
}

function alignmentErrors(spec) {
  const errors = [];
  const built = materialize(spec);
  if (!built) {
    if (['hook', 'book', 'body', 'tags'].some((key) => Object.hasOwn(spec || {}, key))) errors.push('COPY_SOURCE_INCOMPLETE');
    if (!spec?.shortTitle) errors.push('SHORT_TITLE_MISSING');
    else {
      if (chars(spec.shortTitle).length > CHANNELS_TITLE_MAX) errors.push('SHORT_TITLE_TOO_LONG');
      if (/[，,]/.test(spec.shortTitle)) errors.push('SHORT_TITLE_PUNCT');
    }
    if (!spec?.desc) errors.push('DESC_MISSING');
    if (!/《[^》]+》/.test(spec?.desc || '')) errors.push('BOOK_TITLE_MISSING');
    if (!/#[^\s#]+/.test(spec?.desc || '')) errors.push('TAGS_MISSING');
    return errors;
  }
  if (spec.shortTitle && spec.shortTitle !== built.channels.shortTitle) errors.push('SHORT_TITLE_DRIFT');
  if (spec.desc && spec.desc !== built.channels.desc) errors.push('DESC_DRIFT');
  if (!built.channels.shortTitle || chars(built.channels.shortTitle).length > CHANNELS_TITLE_MAX || /[，,]/.test(built.channels.shortTitle)) {
    errors.push('SHORT_TITLE_INVALID');
  }
  if (!built.channels.desc.includes(`《${spec.book}》`)) errors.push('BOOK_TITLE_MISSING');
  if (chars(built.douyin.title).length > DOUYIN_TITLE_MAX || !built.douyin.title.includes(`《${spec.book}》`)) {
    errors.push('DOUYIN_TITLE_INVALID');
  }
  if (!built.tags.length || built.tags.some((tag) => /[\s#]/.test(tag))) errors.push('TAGS_INVALID');
  if ((Object.hasOwn(spec, 'douyinTags') && !Array.isArray(spec.douyinTags))
      || !built.douyin.tags.length || built.douyin.tags.some((tag) => /[\s#]/.test(tag))) errors.push('DOUYIN_TAGS_INVALID');
  if (!String(spec.body).trim() || !String(spec.book).trim()) errors.push('COPY_SOURCE_INCOMPLETE');
  return errors;
}

/** 所有视频号入口使用同一份派生结果；不完整或有冲突的来源在连接浏览器前拒绝。 */
function resolveChannelsSpec(spec) {
  const errors = alignmentErrors(spec);
  if (errors.length) throw new Error('COPY_MISALIGNED ' + errors.join(','));
  const built = materialize(spec);
  return built ? { ...spec, ...built.channels } : { ...spec };
}

module.exports = {
  DOUYIN_TITLE_MAX,
  CHANNELS_TITLE_MAX,
  DOUYIN_PINNED_TAGS,
  channelsShortTitle,
  douyinTitle,
  channelsDesc,
  materialize,
  alignmentErrors,
  resolveChannelsSpec,
};
