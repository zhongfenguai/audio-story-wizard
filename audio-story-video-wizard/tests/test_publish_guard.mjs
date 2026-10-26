import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { publishErrors } = require('../../douyin-autopublish/lib/publish_guard.cjs');

const now = Date.now();
const url = 'https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page';
const covers = [{ slot: '竖封面3:4', img: '1080x1440' }, { slot: '横封面4:3', img: '1440x1080' }];
// 2026-10-24 同日二次变更后：抖音发布必勾 AI 声明，prepared 与表单回读都带 aiDeclare 才算一致。
const prepared = { account: 'example', url, title: '一句｜《活着》', desc: '作品描述', aiDeclare: '内容由AI生成', targetTags: ['示例话题', '另一个话题'], schedule: '2026-10-18 12:30', at: new Date(now).toISOString() };
const current = { account: 'example', url, form: { title: '一句｜《活着》', desc: '作品描述', aiDeclare: '内容由AI生成', tagLinks: 2, tags: prepared.targetTags, covers, scheduleRadio: true, immediateRadio: false, scheduleValue: prepared.schedule }, now };

test('发布前记录与当前表单一致才允许继续', () => {
  assert.deepEqual(publishErrors(prepared, current), []);
});

test('缺记录、过期、账号变化和已有作品编辑页都要停止', () => {
  assert.ok(publishErrors(null, current).includes('NO_FORM_CHECK'));
  assert.ok(publishErrors({ ...prepared, at: new Date(now - 13 * 3600000).toISOString() }, current).includes('STALE_FORM_CHECK'));
  assert.ok(publishErrors({ ...prepared, account: 'another' }, current).includes('ACCOUNT_MISMATCH'));
  assert.ok(publishErrors(prepared, { ...current, url: `${url}&iid=123` }).includes('EXISTING_WORK_PAGE'));
});

test('标题、描述被换过或页面带 AI 声明变化时不能发布', () => {
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, title: '另一个标题' } }).includes('TITLE_CHANGED_OR_EMPTY'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, desc: '另一条作品' } }).includes('DESC_CHANGED_OR_EMPTY'));
  // 2026-10-24 同日二次变更：抖音必勾 AI 声明 —— 回读值与准备记录不一致 = 拦下。
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, aiDeclare: null } }).includes('AI_DECLARE_CHANGED_OR_MISSING'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, aiDeclare: '内容可能为AI生成' } }).includes('AI_DECLARE_CHANGED_OR_MISSING'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, title: '没有书名' } }).includes('TITLE_BOOK_MISSING'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, tagLinks: 0 } }).includes('TAGS_NOT_LINKED'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, covers: [{ slot: '竖封面', img: '720x1280' }] } }).includes('COVER_NOT_APPLIED'));
});

test('标题留空是容错态（2026-10-24 旧口径已废止，保留防御）：prepared 无 title 时不核标题', () => {
  // 2026-10-26 起 publish.cjs 恒填《书名》；guard 只在 prepared.title 非空时核对。
  const noTitlePrepared = { ...prepared, title: '' };
  const noTitleForm = { ...current.form, title: '' };
  assert.deepEqual(publishErrors(noTitlePrepared, { ...current, form: noTitleForm }), []);
  // 实验臂：prepared 带 title 时，表单被换掉仍要拦。
  assert.ok(publishErrors(prepared, { ...current, form: { ...noTitleForm } }).includes('TITLE_CHANGED_OR_EMPTY'));
});

test('话题总数相同但目标缺失、排期变化或模式变化都必须停止', () => {
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, tags: ['示例话题', '错误话题'] } }).includes('TAGS_NOT_LINKED'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, scheduleValue: '2026-10-19 12:30' } }).includes('SCHEDULE_MISMATCH'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, immediateRadio: true } }).includes('SCHEDULE_MISMATCH'));
  const immediate = { ...prepared, schedule: null };
  assert.ok(publishErrors(immediate, current).includes('IMMEDIATE_MODE_MISMATCH'));
  assert.deepEqual(publishErrors(immediate, { ...current, form: { ...current.form, scheduleRadio: false, immediateRadio: true } }), []);
});

test('正文与输入来源一致才可发布，允许富文本间距但拒绝截断和输入碎片', () => {
  const evidence = { ...prepared, targetDesc: '完整正文。' };
  assert.deepEqual(publishErrors(evidence, { ...current, form: { ...current.form, bodyText: '完整\n正文。 ' } }), []);
  for (const bodyText of ['完整正文', '完整正文。话话题话题', '']) {
    assert.ok(publishErrors(evidence, { ...current, form: { ...current.form, bodyText } }).includes('DESC_BODY_MISMATCH'));
  }
});
