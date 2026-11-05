import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultEpisode } from '../cli/lib/project.mjs';
import { bookLabelHookCues, introLayout, introPresentation, parseFlashAt } from '../cli/lib/media.mjs';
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
  // 2026-11-04 默认切 inkflow 后，这些 classic 布局用例必须显式声明 classic 及其四把尺子。
  ep.visual.intro_style = 'classic';
  ep.visual.flash_covers = 12;
  ep.visual.flash_slot_s = 0.10;
  ep.visual.flash_black_s = 0.2;
  return ep;
}

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-label-intro-'));
  fs.mkdirSync(path.join(dir, 'assets', 'covers'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'covers', '01_旧书.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'assets', 'covers', '02_杀死一只知更鸟.jpg'), 'x');
  return dir;
}

test('book-label 的正文钩子从报名之后开始，不把报名当钩子', () => {
  const hook = bookLabelHookCues(episode('book-label'), CUES);
  assert.equal(hook.announcementEnd, 3.8);
  assert.equal(hook.hookStart, 4);
  assert.equal(hook.hookEnd, 7);
  assert.equal(hook.hookHold, 3);
  assert.equal(hook.hook.map((cue) => cue.zh).join(''), '全镇都劝他别接这个案子他还是接了');
});

test('book-label 只认开场第一次报名，后面的书名提及不拉长开场', () => {
  const ep = episode('book-label');
  const later = [
    ...CUES,
    { start: 20, end: 22, zh: '《杀死一只知更鸟》', sentence_id: 's9' },
  ];
  const hook = bookLabelHookCues(ep, later);
  assert.equal(hook.announcementEnd, 3.8);
  assert.equal(hook.hookStart, 4);
  assert.equal(hook.hookEnd, 7);
  assert.equal(hook.hookHold, 3);
});

test('book-label 钩子句里提到书名，仍算钩子不算报名', () => {
  const ep = episode('book-label');
  const hook = bookLabelHookCues(ep, [
    { start: 0, end: 1.2, zh: '今天分享的是', sentence_id: 's1' },
    { start: 1.2, end: 3.8, zh: '哈珀·李的《杀死一只知更鸟》', sentence_id: 's1' },
    { start: 4, end: 6, zh: '《杀死一只知更鸟》里，镇上很多人都反对', sentence_id: 's2' },
  ]);
  assert.equal(hook.hookStart, 4);
  assert.equal(hook.hookEnd, 6);
  assert.equal(hook.hookHold, 2);
});

test('book-label 报名被拆成多个 cue、且无 sentence_id 时仍能找对钩子', () => {
  const ep = episode('book-label');
  const split = [
    { start: 0, end: 1.2, zh: '今天分享的是' },
    { start: 1.2, end: 2.0, zh: '哈珀·李的《杀死' },
    { start: 2.0, end: 3.6, zh: '一只知更鸟》' },
    { start: 3.8, end: 5.2, zh: '镇上很多人都反对他接这个案子' },
    { start: 5.2, end: 6.0, zh: '他还是接了' },
  ];
  const hook = bookLabelHookCues(ep, split);
  assert.equal(hook.announcementEnd, 3.6);
  assert.equal(hook.hookStart, 3.8);
  assert.equal(hook.hookEnd, 6.0);
  assert.equal(hook.hookHold, 2.2);
  assert.equal(hook.hook.map((cue) => cue.zh).join(''), '镇上很多人都反对他接这个案子他还是接了');
});

test('book-label 两句钩子即使 sentence_id 不同也一起取', () => {
  const ep = episode('book-label');
  const hook = bookLabelHookCues(ep, [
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

test('book-label 开头引文提到书名，不把引文当报名', () => {
  const ep = episode('book-label');
  const hook = bookLabelHookCues(ep, [
    { start: 0, end: 2, zh: '「杀死一只知更鸟便是犯罪。」' },
    { start: 2.2, end: 3.4, zh: '今天分享的是' },
    { start: 3.4, end: 5.5, zh: '哈珀·李的《杀死一只知更鸟》' },
    { start: 5.7, end: 7.0, zh: '镇上很多人都反对他接这个案子' },
  ]);
  assert.equal(hook.announcementEnd, 5.5);
  assert.equal(hook.hookStart, 5.7);
  assert.ok(Math.abs(hook.hookHold - 1.3) < 0.01);
});

test('开场统一钩子先行:book-label 与 classic 同布局,快闪自动跟在报名+书名后', () => {
  const dir = root();
  try {
    const bl = episode('book-label');
    const classic = episode('mainline');
    const b = introLayout(dir, bl, 'sample', { cues: CUES });
    const a = introLayout(dir, classic, 'sample', { cues: CUES });
    for (const key of ['leadS', 'sloganS', 'wordS', 'flashS', 'headS', 'flashAt', 'hasFlash']) {
      assert.deepEqual(b[key], a[key], `book-label 的 ${key} 必须与 classic 一致 —— 开场不随模板分叉`);
    }
    assert.equal(b.leadS, 0);
    assert.equal(b.sloganS, 1.2);
    assert.ok(Math.abs(b.flashAt - 1.65) < 0.01, '快闪自动落在报名段+栏目卡停留之后');
    assert.equal(b.headS, 1.2 + 0.45 + b.flashS);
    const opening = introPresentation(dir, bl, 'sample', 65, { cues: CUES });
    assert.equal(opening.hasFlash, true);
    assert.ok(Math.abs(opening.flashStart - 1.65) < 0.01);
    assert.ok(Math.abs(opening.bookplateStart - (1.65 + b.flashRaw)) < 0.01,
      '书名卡从识别段(快闪末)进场,不再 0s 挂顶栏');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('intro_flash: false 显式关闭快闪:开场只剩报名段,不要求书封', () => {
  const dir = root();
  try {
    const ep = episode('book-label');
    ep.visual.intro_flash = false;
    const layout = introLayout(dir, ep, 'sample', { cues: CUES });
    assert.equal(layout.flashS, 0);
    assert.equal(layout.headS, 1.65);
    const opening = introPresentation(dir, ep, 'sample', 65, { cues: CUES });
    assert.equal(opening.hasFlash, false);
    assert.equal(opening.montageS, 1.65);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classic 模板仍保留书封快闪与识别段后的书名卡', () => {
  const dir = root();
  try {
    const ep = episode('mainline');
    const layout = introLayout(dir, ep, 'sample', { cues: CUES });
    assert.ok(layout.flashS > 0, 'classic 不应被 book-label 分支关掉快闪');
    const opening = introPresentation(dir, ep, 'sample', 65, { cues: CUES });
    assert.equal(opening.hasFlash, true);
    assert.ok(opening.bookplateStart > 0, 'classic 书名卡应在快闪/识别段之后');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('钩子白字取旁白第一句(钩子先行),显式 hook_text 优先', () => {
  const ep = episode('book-label');
  const cues = [
    { start: 0, end: 3.5, text: '别人说你孤僻、说你清高、说你不好接近。' },
    { start: 3.7, end: 4.6, text: '今天分享的是。' },
    { start: 4.6, end: 6.5, text: '贾平凹的《自在独行》。' },
  ];
  const lines = hookTextOf(ep, cues);
  assert.ok(lines.length > 0 && lines.join('').includes('别人说你孤僻'), '白字从第一句(钩子)推导');
  assert.ok(!lines.join('').includes('自在独行'), '报名/书名不进白字');
  assert.equal(hookHoldOf(ep, cues), 3.5, '挂第一句实测时长');
  ep.visual.hook_text = ['显式钩子两行', '第二行'];
  assert.deepEqual(hookTextOf(ep, cues), ['显式钩子两行', '第二行']);
  assert.deepEqual(
    hookTextOf(ep, [cues[2]], { singleLineMax: 13, ignoreExplicit: true }),
    ['贾平凹的《自在独行》'],
    'inkflow 墨窗书名不能被显式钩子白字覆盖',
  );
});

test('语录稿无口语报名时，书名在引出行出现不算报名，钩子从第 1 句起', () => {
  const ep = episode('book-label');
  const cues = [
    { start: 0, end: 2.0, zh: '别人说你孤僻，说你清高', sentence_id: 's1' },
    { start: 2.2, end: 4.0, zh: '说你不好接近', sentence_id: 's2' },
    { start: 4.2, end: 6.0, zh: '他们只是没见过', sentence_id: 's3' },
    { start: 6.2, end: 9.0, zh: '哈珀·李在《杀死一只知更鸟》里写', sentence_id: 's4' },
  ];
  const hook = bookLabelHookCues(ep, cues);
  assert.equal(hook.announcementEnd, 0, '无口语报名时开场不占用时长');
  assert.equal(hook.hookStart, 0, '钩子 = 第 1 句断言钩');
  assert.equal(hook.hook[0].zh, '别人说你孤僻，说你清高');
});

test('parseFlashAt: 灵活解析各类快闪触发时机', () => {
  assert.deepEqual(parseFlashAt({ intro_flash: false }), { enabled: false, at: 0 });
  assert.deepEqual(parseFlashAt({ intro_flash: 'none' }), { enabled: false, at: 0 });
  assert.deepEqual(parseFlashAt({ intro_flash: 'start' }), { enabled: true, at: 0 });
  assert.deepEqual(parseFlashAt({ intro_flash: 6.7 }), { enabled: true, at: 6.7 });
  assert.deepEqual(parseFlashAt({ intro_flash: 'after_hook' }), { enabled: true, at: null });
  assert.deepEqual(parseFlashAt({ intro_flash: 'mention' }, { start: 17.6 }), { enabled: true, at: 17.6 });
  assert.deepEqual(parseFlashAt({}), { enabled: true, at: null }, '未配置默认开启,自动落在报名+书名后');
});
