import test from 'node:test';
import assert from 'node:assert/strict';
import { pickCaption, pickCleanCoverTime } from '../cli/lib/commands.mjs';

const BEATS = [
  { title: '节拍 1 · 报名段', text: '今天分享的是。《爱的艺术》。' },
  { title: '节拍 2 · 共情', text: '我们好像都这样——付出的时候不说，心里却一笔一笔记着。' },
  { title: '节拍 3 · 排比', text: '你记着他忘了的纪念日，记着你等他的那些深夜。' },
  { title: '节拍 4 · 处境', text: '一吵起来，那些账全翻出来，我为你做了这么多。' },
  { title: '节拍 5 · 规律', text: '可一段只让你付出的关系，撑得越久，你耗得越空。' },
  { title: '节拍 6 · 许可', text: '愿你被好好爱着；不用再把爱算成一笔账。' },
];

test('pickCaption: 从旁白摘 2–6 句/73–110 字、末句是许可句、不含书名', () => {
  const r = pickCaption(BEATS, '爱的艺术');
  assert.ok(r.count >= 2 && r.count <= 6, `句数 ${r.count}`);
  assert.ok(r.chars >= 73 && r.chars <= 110, `字数 ${r.chars}`);
  const last = r.text.split(/(?<=[。！？])/).filter(Boolean).pop();
  assert.match(last, /不用|不必|愿你/, `末句应为许可句: ${last}`);
  assert.ok(!r.text.includes('爱的艺术'), '书名不能进文案');
  assert.ok(!/[《》]/.test(r.text), '不能有书名号');
  assert.ok(!r.text.includes('今天分享的是'), '报名段不能进文案');
});

test('pickCaption: 优先发现/机制句，非许可结尾也可成立', () => {
  const r = pickCaption([
    { text: '你总把没被回应理解成自己不值得。' },
    { text: '需求没有被说出来时，别人很难恰好接住。' },
    { text: '关系里的沉默，有时也是一种没有说出口的请求。' },
  ]);
  assert.match(r.text, /需求没有被说出来/);
  assert.ok(!/愿你|不必|不用/.test(r.text));
});

test('pickCaption: 每句都必须是旁白原文（可逐句回查）', () => {
  const r = pickCaption(BEATS, '爱的艺术');
  const narration = BEATS.map((b) => b.text).join('');
  for (const s of r.text.split(/(?<=[。！？])/).filter(Boolean)) {
    assert.ok(narration.includes(s), `不是旁白原句: ${s}`);
  }
});

test('pickCleanCoverTime: 选最长无字幕空档的中点,且不早于 floor', () => {
  const cues = [
    { start: 0.0, end: 2.0 }, { start: 2.2, end: 4.0 },
    { start: 10.0, end: 12.0 }, { start: 20.0, end: 22.0 },
  ];
  const t = pickCleanCoverTime({ cues, duration: 30, floor: 9.5, margin: 0.2 });
  assert.ok(t >= 9.5, `不能早于 floor: ${t}`);
  // 必须落在某个 cue 之外(留 0.2s 余量)
  for (const c of cues) {
    assert.ok(t <= c.start - 0.19 || t >= c.end + 0.19, `落在字幕窗口里: ${t} vs ${c.start}-${c.end}`);
  }
});

test('pickCleanCoverTime: 字幕太密返回 null', () => {
  const cues = Array.from({ length: 20 }, (_, i) => ({ start: i * 1.0, end: i * 1.0 + 0.95 }));
  assert.equal(pickCleanCoverTime({ cues, duration: 20, floor: 0 }), null);
});

test('subtitleCapacity 是拆条/机检/渲染的同一口径', async () => {
  const { subtitleCapacity } = await import('../cli/lib/media.mjs');
  assert.equal(subtitleCapacity(12, 2), 24);
  assert.equal(subtitleCapacity(12, 3), 36);
  assert.equal(subtitleCapacity(12, 1), 12);
  assert.equal(subtitleCapacity(0, 0), 12, '异常值按默认 12 字 × 1 行(2026-11-03 起单行)');
});
