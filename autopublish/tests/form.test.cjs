const test = require('node:test');
const assert = require('node:assert/strict');
const { formErrors } = require('../../channels-autopublish/lib/form.cjs');

const spec = { desc: '完整描述 #话题', shortTitle: '示例标题', schedule: '2026-10-18 21:30' };
const form = {
  desc: spec.desc, shortTitle: spec.shortTitle, schedule: spec.schedule, scheduleMode: '1',
  markTag: '不显示', location: '不显示位置', videoReady: true,
  coverWidth: 1080, coverHeight: 1440,
  titleWarning: null, uploadError: null, hasPublish: true, publishDisabled: false,
};

test('整表校验必须比较完整描述、短标题、标注和定时模式', () => {
  assert.deepEqual(formErrors(form, spec, { requireNoLocation: true }), []);
  for (const [field, value, error] of [
    ['desc', '完整描述 #另一个话题', 'DESC_MISMATCH'],
    ['shortTitle', '其他标题', 'SHORT_TITLE_MISMATCH'],
    // 2026-10-24 起：发布不带 AI 标注，读回 AI 生成类取值 = 拦下。
    ['markTag', '含AI生成内容', 'AI_DECLARE_SET'],
    ['schedule', '2026-10-18 15:00', 'SCHEDULE_MISMATCH'],
    ['scheduleMode', '0', 'SCHEDULE_MISMATCH'],
  ]) assert.ok(formErrors({ ...form, [field]: value }, spec).includes(error));
});

test('上传未就绪、按钮禁用、标题警告和可见定位不能通过提交校验', () => {
  for (const [field, value, error] of [
    ['videoReady', false, 'VIDEO_NOT_READY'],
    ['uploadError', '上传失败', 'VIDEO_NOT_READY'],
    ['publishDisabled', true, 'PUBLISH_NOT_READY'],
    ['hasPublish', false, 'PUBLISH_NOT_READY'],
    ['titleWarning', '标题超过16字限制', 'SHORT_TITLE_INVALID'],
    ['location', '示例城市', 'LOCATION_VISIBLE'],
    ['coverWidth', 720, 'COVER_RATIO'],
    ['desc', '正文带书名《示例》 #话题', 'DESC_HAS_BOOK_MARK'],
    ['shortTitle', '', 'SHORT_TITLE_MISSING'],
  ]) assert.ok(formErrors({ ...form, [field]: value }, spec, { requireNoLocation: true }).includes(error));
  assert.ok(formErrors(form, { ...spec, schedule: null }).includes('IMMEDIATE_MODE_MISMATCH'));
});

test('提交校验支持完整当前表单，并拒绝无话题、逗号标题和零尺寸封面', () => {
  assert.deepEqual(formErrors(form, null, { requireNoLocation: true }), []);
  assert.ok(formErrors({ ...form, desc: '正文《示例》' }, null).includes('TAGS_MISSING'));
  assert.ok(formErrors({ ...form, shortTitle: '示例，标题' }, null).includes('SHORT_TITLE_INVALID'));
  assert.ok(formErrors({ ...form, coverHeight: 0 }, spec).includes('COVER_RATIO'));
});
