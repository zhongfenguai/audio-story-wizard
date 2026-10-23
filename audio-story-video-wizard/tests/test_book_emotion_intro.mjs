import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultEpisode } from '../cli/lib/project.mjs';
import { bookEmotionHookCues, introLayout, introPresentation } from '../cli/lib/media.mjs';
import { hookHoldOf, hookTextOf } from '../cli/lib/commands.mjs';

const CUES = [
  { start: 0, end: 1.2, zh: '今天分享的是', sentence_id: 's1' },
  { start: 1.2, end: 3.8, zh: '哈珀·李的《杀死一只知更鸟》', sentence_id: 's1' },
  { start: 4.0, end: 5.5, zh: '全镇都劝他别接这个案子', sentence_id: 's2' },
  { start: 5.5, end: 7.0, zh: '他还是接了', sentence_id: 's2' },
  { start: 7.0, end: 10.0, zh: '他叫阿迪克斯', sentence_id: 's3' },
];

function episode(template) {
  const ep = defaultEpisode('sample', '示例');
  ep.script.template = template;
  ep.book = { name: '杀死一只知更鸟', author: '哈珀·李' };
  ep.visual.intro_slogan = '今天分享的是';
  return ep;
}

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-emotion-intro-'));
  fs.mkdirSync(path.join(dir, 'assets', 'covers'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'covers', '01_旧书.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'assets', 'covers', '02_杀死一只知更鸟.jpg'), 'x');
  return dir;
}

test('book-emotion 的正文钩子从报名之后开始，不把报名当钩子', () => {
  const hook = bookEmotionHookCues(episode('book-emotion'), CUES);
  assert.equal(hook.announcementEnd, 3.8);
  assert.equal(hook.hookStart, 4);
  assert.equal(hook.hookEnd, 7);
  assert.equal(hook.hookHold, 3);
  assert.equal(hook.hook.map((cue) => cue.zh).join(''), '全镇都劝他别接这个案子他还是接了');
});

test('book-emotion 只认开场第一次报名，后面的书名提及不拉长开场', () => {
  const ep = episode('book-emotion');
  const later = [
    ...CUES,
    { start: 20, end: 22, zh: '《杀死一只知更鸟》', sentence_id: 's9' },
  ];
  const hook = bookEmotionHookCues(ep, later);
  assert.equal(hook.announcementEnd, 3.8);
  assert.equal(hook.hookStart, 4);
  assert.equal(hook.hookEnd, 7);
  assert.equal(hook.hookHold, 3);
});

test('book-emotion 钩子句里提到书名，仍算钩子不算报名', () => {
  const ep = episode('book-emotion');
  const hook = bookEmotionHookCues(ep, [
    { start: 0, end: 1.2, zh: '今天分享的是', sentence_id: 's1' },
    { start: 1.2, end: 3.8, zh: '哈珀·李的《杀死一只知更鸟》', sentence_id: 's1' },
    { start: 4, end: 6, zh: '《杀死一只知更鸟》里，镇上很多人都反对', sentence_id: 's2' },
  ]);
  assert.equal(hook.hookStart, 4);
  assert.equal(hook.hookEnd, 6);
  assert.equal(hook.hookHold, 2);
});

test('book-emotion 报名被拆成多个 cue、且无 sentence_id 时仍能找对钩子', () => {
  const ep = episode('book-emotion');
  const split = [
    { start: 0, end: 1.2, zh: '今天分享的是' },
    { start: 1.2, end: 2.0, zh: '哈珀·李的《杀死' },
    { start: 2.0, end: 3.6, zh: '一只知更鸟》' },
    { start: 3.8, end: 5.2, zh: '镇上很多人都反对他接这个案子' },
    { start: 5.2, end: 6.0, zh: '他还是接了' },
  ];
  const hook = bookEmotionHookCues(ep, split);
  assert.equal(hook.announcementEnd, 3.6);
  assert.equal(hook.hookStart, 3.8);
  assert.equal(hook.hookEnd, 6.0);
  assert.equal(hook.hookHold, 2.2);
  assert.equal(hook.hook.map((cue) => cue.zh).join(''), '镇上很多人都反对他接这个案子他还是接了');
});

test('book-emotion 两句钩子即使 sentence_id 不同也一起取', () => {
  const ep = episode('book-emotion');
  const hook = bookEmotionHookCues(ep, [
    { start: 0, end: 1.2, zh: '今天分享的是', sentence_id: 's1' },
    { start: 1.2, end: 3.6, zh: '哈珀·李的《杀死一只知更鸟》', sentence_id: 's1' },
    { start: 3.8, end: 5.2, zh: '镇上很多人都反对他接这个案子', sentence_id: 's2' },
    { start: 5.2, end: 6.0, zh: '他还是接了', sentence_id: 's3' },
  ]);
  assert.equal(hook.hookStart, 3.8);
  assert.equal(hook.hookEnd, 6.0);
  assert.equal(hook.hookHold, 2.2);
  assert.equal(hook.hook.length, 2);
});

test('book-emotion 开头引文提到书名，不把引文当报名', () => {
  const ep = episode('book-emotion');
  const hook = bookEmotionHookCues(ep, [
    { start: 0, end: 2, zh: '「杀死一只知更鸟便是犯罪。」' },
    { start: 2.2, end: 3.4, zh: '今天分享的是' },
    { start: 3.4, end: 5.5, zh: '哈珀·李的《杀死一只知更鸟》' },
    { start: 5.7, end: 7.0, zh: '镇上很多人都反对他接这个案子' },
  ]);
  assert.equal(hook.announcementEnd, 5.5);
  assert.equal(hook.hookStart, 5.7);
  assert.ok(Math.abs(hook.hookHold - 1.3) < 0.01);
});

test('book-emotion 开场关闭书封快闪，书名卡从 0s 进场', () => {
  const dir = root();
  try {
    const ep = episode('book-emotion');
    const layout = introLayout(dir, ep, 'sample', { cues: CUES });
    assert.equal(layout.flashS, 0);
    assert.equal(layout.headS, 7);
    assert.equal(layout.hookStart, 4);
    assert.equal(layout.hookHold, 3);
    const opening = introPresentation(dir, ep, 'sample', 65, { cues: CUES });
    assert.equal(opening.active, true);
    assert.equal(opening.montageS, 7);
    assert.equal(opening.hasFlash, false);
    assert.equal(opening.bookplateStart, 0);
    assert.equal(opening.bookplateReady, 0.4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classic 模板仍保留书封快闪与识别段后的书名卡', () => {
  const dir = root();
  try {
    const ep = episode('mainline');
    const layout = introLayout(dir, ep, 'sample', { cues: CUES });
    assert.ok(layout.flashS > 0, 'classic 不应被 book-emotion 分支关掉快闪');
    const opening = introPresentation(dir, ep, 'sample', 65, { cues: CUES });
    assert.equal(opening.hasFlash, true);
    assert.ok(opening.bookplateStart > 0, 'classic 书名卡应在快闪/识别段之后');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('book-emotion 白字取正文钩子，不取报名句', () => {
  const ep = episode('book-emotion');
  assert.deepEqual(hookTextOf(ep, CUES), ['全镇都劝他别接这个案子', '他还是接了']);
  assert.equal(hookHoldOf(ep, CUES), 3);
});
