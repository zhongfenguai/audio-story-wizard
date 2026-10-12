import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { publishErrors } = require('../../douyin-autopublish/lib/publish_guard.cjs');

const now = Date.now();
const url = 'https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page';
const prepared = { account: 'example', url, title: '标题', desc: '作品描述', aiDeclare: '内容由AI生成', at: new Date(now).toISOString() };
const current = { account: 'example', url, form: { title: '标题', desc: '作品描述', aiDeclare: '内容由AI生成' }, now };

test('发布前记录与当前表单一致才允许继续', () => {
  assert.deepEqual(publishErrors(prepared, current), []);
});

test('缺记录、过期、账号变化和已有作品编辑页都要停止', () => {
  assert.ok(publishErrors(null, current).includes('NO_FORM_CHECK'));
  assert.ok(publishErrors({ ...prepared, at: new Date(now - 13 * 3600000).toISOString() }, current).includes('STALE_FORM_CHECK'));
  assert.ok(publishErrors({ ...prepared, account: 'another' }, current).includes('ACCOUNT_MISMATCH'));
  assert.ok(publishErrors(prepared, { ...current, url: `${url}&iid=123` }).includes('EXISTING_WORK_PAGE'));
});

test('标题、描述和声明被换过时不能沿用旧准备记录', () => {
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, title: '另一个标题' } }).includes('TITLE_CHANGED_OR_EMPTY'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, desc: '另一条作品' } }).includes('DESC_CHANGED_OR_EMPTY'));
  assert.ok(publishErrors(prepared, { ...current, form: { ...current.form, aiDeclare: null } }).includes('AI_DECLARE_CHANGED_OR_MISSING'));
});
