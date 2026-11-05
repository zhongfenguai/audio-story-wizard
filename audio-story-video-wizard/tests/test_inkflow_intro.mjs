import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultEpisode, SKILL_ROOT } from '../cli/lib/project.mjs';
import { introLayout, introPresentation } from '../cli/lib/media.mjs';
import { hookTextOf } from '../cli/lib/commands.mjs';

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-inkflow-'));
  fs.mkdirSync(path.join(root, 'assets', 'covers'), { recursive: true });
  const pool = path.join(SKILL_ROOT, 'assets', 'bookplates');
  const first = fs.readdirSync(pool).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort()[0];
  fs.copyFileSync(path.join(pool, first), path.join(root, 'assets', 'covers', `01_测试书${path.extname(first)}`));
  return root;
}

// 新顺序：钩子 → 栏目语 → 书名 → 正文
const CUES = [
  { start: 0.0, end: 1.2, zh: '你没错，却总在道歉。' },
  { start: 1.8, end: 2.8, zh: '今天分享的是。' },
  { start: 4.3, end: 5.3, zh: '《测试书》。' },
  { start: 5.6, end: 8.0, zh: '正文第一句。' },
];

function ep(overrides = {}) {
  const e = defaultEpisode('ep999', '测试');
  e.book = { name: '测试书', author: '测试作者' };
  e.visual.intro_style = 'inkflow';
  Object.assign(e.visual, overrides);
  return e;
}

test('inkflow：10 本别人的书 + 末张本集书 + 墨 + 钩子字 + 书名卡叠活场景', () => {
  const root = tempRoot();
  const l = introLayout(root, ep(), 'ep999', { cues: CUES });
  assert.equal(l.inkflowMode, true);
  assert.equal(l.covers.length, 11);
  assert.ok(l.covers.slice(0, -1).every((f) => !path.basename(f).includes('测试书')),
    '末张之前不能有本集书');
  assert.ok(path.basename(l.covers[l.covers.length - 1]).includes('测试书'),
    '末张必须是本集书');
  assert.ok(l.ownCover.includes('测试书'), `ownCover=${l.ownCover}`);
  assert.equal(l.black, 0);
  assert.equal(l.xf, 0);
  assert.ok(Math.abs(l.flashAt - (l.leadS + l.sloganS)) < 1e-6, `flashAt=${l.flashAt}`);
  assert.ok(Math.abs(l.flashRaw - 1.4) < 0.02, `flashRaw=${l.flashRaw}`);
  assert.ok(Math.abs(l.landingStart - (l.flashAt + l.flashRaw)) < 1e-6);
  assert.equal(l.inkflowLandS, 1.0);
  assert.equal(l.inkflowHookHold, 0, 'hook-first 不再额外停钩子');
  assert.ok(Math.abs(l.inkflowBookplateStart - (l.landingStart + 1.0)) < 1e-6,
    `bookplateStart=${l.inkflowBookplateStart}`);
  assert.equal(l.inkflowHookCue.zh, '你没错，却总在道歉。');
  assert.equal(l.inkflowBookCue.zh, '《测试书》。');
  assert.equal(l.inkflowBodyCue.zh, '正文第一句。');
  assert.ok(Math.abs(l.headS - l.landingStart) < 1e-6, 'headS 只到墨起点(落版是正文段)');
  assert.ok(Math.abs(l.holdTarget - 1.0) < 1e-6, 'holdTarget = 墨（hook-first 无额外停留）');
});

test('inkflow：书名卡 ≤4.5s，封面可用窗从墨散开始，开场→正文溶解=正文溶解', () => {
  const root = tempRoot();
  const p = introPresentation(root, ep(), 'ep999', undefined, { cues: CUES });
  assert.ok(p.bookplateStart - p.layout.leadS <= 4.5,
    `bookplateStart=${p.bookplateStart} leadS=${p.layout.leadS}`);
  assert.ok(Math.abs(p.bookCoverHoldEnd - (p.flashEnd + 1.0)) < 1e-6,
    `bookCoverHoldEnd=${p.bookCoverHoldEnd}`);
  assert.ok(Math.abs(p.bookCoverEnd - p.bookCoverHoldEnd) < 1e-6,
    `bookCoverEnd=${p.bookCoverEnd}`);
  assert.equal(p.introXfadeS, 1.2);
});

test('inkflow：缺钩子/缺书名时锚点为空，不静默抓错句', () => {
  const root = tempRoot();
  const noHook = [{ start: 0.0, end: 1.0, zh: '今天分享的是。' }, { start: 4.3, end: 5.3, zh: '《测试书》。' }];
  const l = introLayout(root, ep(), 'ep999', { cues: noHook });
  assert.equal(l.inkflowHookCue, null);
  assert.equal(l.inkflowBookCue.zh, '《测试书》。');
  assert.equal(l.inkflowBodyCue, null);
});

test('inkflow：钩子/长书名被字幕拆成两条时，锚点覆盖完整文本', () => {
  const root = tempRoot();
  const splitCues = [
    { start: 0.0, end: 0.6, zh: '你没错，' },
    { start: 0.6, end: 1.67, zh: '却总在道歉。' },
    { start: 2.05, end: 3.07, zh: '今天分享的是。' },
    { start: 4.30, end: 4.85, zh: '《测试' },
    { start: 4.85, end: 5.30, zh: '书》。' },
    { start: 5.60, end: 8.00, zh: '正文第一句。' },
  ];
  const l = introLayout(root, ep(), 'ep999', { cues: splitCues });
  assert.equal(l.inkflowHookCue.zh, '你没错，却总在道歉。');
  assert.ok(Math.abs(l.inkflowHookCue.end - 1.67) < 1e-6);
  assert.equal(l.inkflowBookCue.zh, '《测试书》。');
  assert.ok(Math.abs(l.inkflowBookCue.start - 4.30) < 1e-6);
  assert.ok(Math.abs(l.inkflowBookCue.end - 5.30) < 1e-6);
  assert.equal(l.inkflowBodyCue.zh, '正文第一句。');
});

test('inkflow：合并字幕拆条保留原文标点，钩子不在词语中间断开', () => {
  const root = tempRoot();
  const cues = [
    { start: 0, end: 1.36, zh: '人最难说出口的', text: '人最难说出口的，' },
    { start: 1.36, end: 2.89, zh: '往往是心事的开头', text: '往往是心事的开头。' },
    { start: 3.27, end: 4.28, zh: '今天分享的是', text: '今天分享的是。' },
    { start: 7.11, end: 8.87, zh: '《测试书》', text: '《测试书》。' },
  ];
  const layout = introLayout(root, ep(), 'ep999', { cues });
  assert.equal(layout.inkflowHookCue.zh, '人最难说出口的往往是心事的开头');
  assert.equal(layout.inkflowHookCue.text, '人最难说出口的，往往是心事的开头。');
  assert.deepEqual(hookTextOf(ep(), [layout.inkflowHookCue], { singleLineMax: 10 }),
    ['人最难说出口的', '往往是心事的开头']);
});

test('inkflow：长停顿后的独立句不并入前置钩子', () => {
  const root = tempRoot();
  const cues = [
    { start: 0, end: 1, zh: '真正的钩子', text: '真正的钩子。' },
    { start: 3, end: 4, zh: '另一句正文', text: '另一句正文。' },
    { start: 4.5, end: 5.5, zh: '今天分享的是', text: '今天分享的是。' },
    { start: 6, end: 7, zh: '《测试书》', text: '《测试书》。' },
  ];
  const layout = introLayout(root, ep(), 'ep999', { cues });
  assert.equal(layout.inkflowHookCue.text, '真正的钩子。');
});

test('classic 默认未被 inkflow 改写：显式 classic 仍是 12 本 + 0.2s 黑场', () => {
  const root = tempRoot();
  const e = defaultEpisode('ep999', '测试');
  e.book = { name: '测试书', author: '测试作者' };
  e.visual.intro_style = 'classic';
  e.visual.flash_covers = 12;
  e.visual.flash_slot_s = 0.10;
  e.visual.flash_black_s = 0.2;
  const l = introLayout(root, e, 'ep999', { cues: CUES });
  assert.equal(l.inkflowMode, false);
  assert.equal(l.dropMode, false);
  assert.equal(l.covers.length, 12);
  assert.equal(l.black, 0.2);
});
