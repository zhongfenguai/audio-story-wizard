/**
 * 2026-11-03 用户裁决的两条字幕口径 —— 反向测试(规则 + 判据 + 测试三件套):
 *   1. **全库单行**:`max_lines: 1` ⇒ 13~24 字的整句单元也必须拆成 ≤12 字的单行 cue,
 *      不能再靠"一条两行"硬塞;只有某集显式写 max_lines: 2 时才保留旧行为。
 *   2. **前置钩子出字幕**:`subtitleSuppressWindows` 只屏蔽报名段(栏目语→书名 cue 结束),
 *      窗口不许覆盖 `[0, leadS)` —— 钩子旁白与正文同一套底边字幕。
 *
 * 跑法:node --test audio-story-video-wizard/tests/test_subtitle_single_line.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkSemanticCue, subtitleSuppressWindows } from '../cli/lib/commands.mjs';

const len = (s) => Array.from(s).length;

test('单行:13~24 字的整句单元按标点/硬切拆成 ≤12 字 cue', () => {
  const cases = [
    '这是一句十三个字的自然短语',                 // 13 字、无标点 → 硬切
    '我们好像都这样，付出的时候不说',             // 18 字、一个逗号
    '你记着他忘了的纪念日，记着你等他的那些深夜。', // 24 字、两个分句
  ];
  for (const text of cases) {
    const chunks = chunkSemanticCue(text, 12, 1);
    assert.equal(chunks.join(''), text, `拆条不能丢字: ${text}`);
    assert.ok(chunks.length >= 2, `13 字以上必须拆条: ${text}`);
    for (const chunk of chunks) {
      assert.ok(len(chunk) <= 12, `单行上限 12 字,实际 ${len(chunk)} 字: ${chunk}`);
    }
  }
});

test('单行:长分句按词边界均衡拆,不留 12 字以上尾巴', () => {
  const chunks = chunkSemanticCue('一二三四五六七八九十一二三四五六七八九十', 12, 1);
  assert.deepEqual(chunks, ['一二三四五六七八九', '十一二三四五六七八九十']);
});

test('单行:13 字分句不在词中间切出单字尾条(ep046 实案)', () => {
  assert.deepEqual(
    chunkSemanticCue('却没说出真正卡住你的地方。', 12, 1),
    ['却没说出真正', '卡住你的地方。'],
  );
  assert.deepEqual(
    chunkSemanticCue('你在争一个“我没做错”的判决。', 12, 1),
    ['你在争一个“我没', '做错”的判决。'],
  );
});

test('单行:末条不留单字(标点不计)', () => {
  const text = '你的对不起，像一把总先撑在别人头顶的伞。';
  const chunks = chunkSemanticCue(text, 12, 1);
  assert.equal(chunks.join(''), text, '回拨不能丢字或改字');
  for (const chunk of chunks) assert.ok(len(chunk) <= 12, `单行上限 12 字: ${chunk}`);
  const last = chunks[chunks.length - 1];
  const visible = Array.from(last)
    .filter((ch) => !/[，。！？、；：,.!?;:]/u.test(ch)).length;
  assert.ok(visible >= 2, `末条只剩单字会闪: ${last}`);
});

test('存量兼容:显式 max_lines: 2 时 13~24 字整分句保留一条两行', () => {
  const text = '这是一句十三个字的自然短语';
  assert.deepEqual(chunkSemanticCue(text, 12, 2), [text]);
});

test('屏蔽窗口只盖报名段,永不覆盖 [0, leadS) 的前置钩子', () => {
  const episode = { book: { name: '爱的艺术' } };
  const layout = { headS: 10, leadS: 3, sloganS: 1.2, wordS: 0, ritual: false };
  const voiceTiming = [
    { start: 0, end: 2.8, text: '我们好像都这样，付出的时候不说。' },
    { start: 3.0, end: 4.2, text: '今天分享的是。《爱的艺术》。' },
  ];
  const wins = subtitleSuppressWindows(episode, layout, voiceTiming);
  assert.deepEqual(wins, [[3, 4.5]], '只有报名段 3.0~4.5s 该屏蔽(书名 cue 结束 +0.3s)');
  for (const [s] of wins) {
    assert.ok(s >= 3, `窗口起点 ${s} 落进前置钩子段 ⇒ 钩子旁白会没有字幕`);
  }
});

test('屏蔽窗口在 ritual / 无片头时不生效', () => {
  const episode = { book: { name: '爱的艺术' } };
  const layout = { headS: 10, leadS: 3, sloganS: 1.2, wordS: 0, ritual: true };
  assert.deepEqual(subtitleSuppressWindows(episode, layout, []), []);
  assert.deepEqual(subtitleSuppressWindows(episode, { ...layout, ritual: false, headS: 0 }, []), []);
});
