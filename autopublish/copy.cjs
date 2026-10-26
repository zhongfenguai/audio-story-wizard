/**
 * 两边发布文案的唯一派生处。
 * 有 hook / book / body / tags 时，抖音标题、视频号短标题和描述都从这里来，不许各写各的。
 *
 * 2026-10-26 结构口径（对齐对标账号A 57 条实测）：
 *   标题 = 《书名》（两平台一致）
 *   正文 = 对标账号A结构（不含书名号、不含作者锚；书名只活在话题标签里），结构校验见 desc.cjs
 */

const { descErrors, DESC_RULES } = require('./desc.cjs');

const DOUYIN_TITLE_MAX = 30;
const CHANNELS_TITLE_MAX = 16;

/**
 * 抖音固定话题 —— 每条抖音作品必挂，**只作用于抖音**，视频号仍旧只走 spec.tags。
 * 换固定词只改这一行：materialize 是所有抖音发布入口的唯一派生处，改完全量生效。
 */
const DOUYIN_PINNED_TAGS = ['读书分享', '文字共鸣', '文学', '情感共鸣'];
/** 退役词：历史上曾当固定词写进 spec.tags，合并时剔除，否则每集话题会堆到 7~8 个。
 *  2026-10-24 晚对齐对标账号A：固定三词退役、对标账号A四词上固定位（情感共鸣 回归固定，从本集合移出）。 */
const DOUYIN_RETIRED_TAGS = new Set(['好书分享', '情感疗愈', '治愈系文字分享', '治愈', '文字的力量']);

function chars(text) {
  return [...String(text || '')];
}

/**
 * 标题口径（2026-10-26 用户裁决）：抖音「作品标题」与视频号「短标题」**一律只填《书名》**。
 *
 * 依据：
 *   - 两个平台表单都没有强必填项（抖音实测发布按钮空表单可用、无 * 标记；
 *     视频号短标题占位文案是「填写短标题有机会获得更多流量」= 流量增益项，非准入门槛）。
 *   - 用户要的是简单一致：标题 = 书名，不再按平台各写一套 hook 派生。
 */
function bookTitle(book) {
  const name = String(book || '').trim();
  return name ? `《${name}》` : '';
}

/** 视频号短标题：就是《书名》（16 字上限对现存书名全部够用，超长才截）。 */
function channelsShortTitle(book) {
  const t = bookTitle(book);
  const list = chars(t);
  return list.length <= CHANNELS_TITLE_MAX ? t : list.slice(0, CHANNELS_TITLE_MAX).join('');
}

/** 抖音标题：就是《书名》（30 字上限）。 */
function douyinTitle(book) {
  const t = bookTitle(book);
  const list = chars(t);
  return list.length <= DOUYIN_TITLE_MAX ? t : list.slice(0, DOUYIN_TITLE_MAX).join('');
}

/** 视频号描述：正文 + 作者书名 + 同一组话题。正文里已经有的不再重复。 */
function channelsDesc({ body, tags }) {
  // 2026-10-26 用户裁决：正文按对标账号A结构（不含书名号、不含作者锚），书名只活在话题里。
  // 视频号正文 = 正文原文 + 本集话题（抖音话题走独立字段，故不在这里拼）。
  let text = String(body || '').trim();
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
      // 标题 = 《书名》（2026-10-26 用户裁决，两平台统一）；spec 给了 title 也不再覆盖。
      title: douyinTitle(spec.book),
      desc: String(spec.body).trim(),
      tags: douyinTags,
    },
    channels: {
      shortTitle: channelsShortTitle(spec.book),
      desc: channelsDesc({ body: spec.body, book: spec.book, author: spec.author, tags }),
      // markTag（视频标注=含AI生成内容）已移除：视频号发布不选 AI 标注（2026-10-24 分平台规则，维持不变）。
      // 抖音侧的 AI 声明走 douyin-autopublish/lib/declare.cjs（默认必勾），不经 spec。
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
    else if (chars(spec.shortTitle).length > CHANNELS_TITLE_MAX) errors.push('SHORT_TITLE_TOO_LONG');
    if (!spec?.desc) errors.push('DESC_MISSING');
    if (!/#[^\s#]+/.test(spec?.desc || '')) errors.push('TAGS_MISSING');
    return errors;
  }
  if (spec.shortTitle && spec.shortTitle !== built.channels.shortTitle) errors.push('SHORT_TITLE_DRIFT');
  if (spec.desc && spec.desc !== built.channels.desc) errors.push('DESC_DRIFT');
  // 标题口径 = 《书名》：两边都必须是书名号包裹的书名，且不超各自上限。
  if (built.channels.shortTitle !== bookTitle(spec.book)
      || chars(built.channels.shortTitle).length > CHANNELS_TITLE_MAX) {
    errors.push('SHORT_TITLE_INVALID');
  }
  // 正文结构校验（对齐对标账号A口径）。注意：对标账号A正文不带书名号，书名只在标题与话题里，
  // 所以旧的 BOOK_TITLE_MISSING 已停用 —— 改为守住「正文不得出现书名号」。
  for (const code of descErrors(built.douyin.desc)) if (!errors.includes(code)) errors.push(code);
  // 书名连《》都放不进 30 字标题 → 无法满足「标题=书名」，填表前拒绝。
  if (chars(String(spec.book || '')).length + 2 > DOUYIN_TITLE_MAX) errors.push('BOOK_NAME_TOO_LONG');
  if (built.douyin.title !== bookTitle(spec.book)
      || chars(built.douyin.title).length > DOUYIN_TITLE_MAX) {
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
  bookTitle,
  channelsDesc,
  materialize,
  alignmentErrors,
  resolveChannelsSpec,
};
