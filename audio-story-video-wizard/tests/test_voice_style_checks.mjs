/** 声口机检提醒只提示可判的反向信号，不把时间纵深或回环当新集配额。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScript, validateScript, renderPackManifest } from '../cli/lib/text.mjs';
import { defaultEpisode, deriveBudget } from '../cli/lib/project.mjs';

const base = defaultEpisode('sample', '示例');
const budget = deriveBudget(base);

function ep(n) {
  return {
    ...base,
    episode: `ep${String(n).padStart(3, '0')}`,
    book: { name: '测试书', author: '作者' },
    script: { ...base.script, template: 'book-label' },
  };
}

function script(paragraphs) {
  return parseScript('## 旁白\n' + paragraphs.map((text, i) => `### 第${i + 1}段\n${text}`).join('\n'));
}

/** 一稿“干净”的书标稿：完整开场、有实事锚、有时间纵深、无对抗、无辩护。 */
const CLEAN = [
  '懂事的人，不一定过得轻松。',
  '今天分享的是。',
  '《测试书》。',
  '深夜你把打好的字又删了一遍。',
  '以前以为说出来是打扰，后来才懂，忍着才是。',
  '有些沉默不是平静，是还没找到能说话的人。',
];

const voiceWarnings = (parsed, episode) =>
  validateScript(parsed, episode, budget).warnings.filter((w) => w.startsWith('声口:'));

test('ep046+ 干净稿不触发声口 warning', () => {
  for (const n of [46, 47, 50]) {
    const w = voiceWarnings(script(CLEAN), ep(n));
    assert.deepEqual(w, [], `ep${n} 干净稿不应有声口提醒: ${w.join(';')}`);
  }
});

test('ep046+ 对抗式首句触发声口 warning', () => {
  const bad = ['别人都说你太敏感。', ...CLEAN.slice(1)];
  for (const n of [46, 47]) {
    const w = voiceWarnings(script(bad), ep(n));
    assert.ok(w.some((m) => m.includes('对抗场景')), `ep${n} 对抗首句应提醒: ${w.join(';')}`);
  }
});

test('ep046+ 缺时间纵深不再触发声口 warning：按材料选，不设隐性配额', () => {
  const withoutTime = CLEAN.map((s) => s.replace('以前以为说出来是打扰，后来才懂，忍着才是。', '深夜打好的字，停在聊天框里。'));
  const w = voiceWarnings(script(withoutTime), ep(47));
  assert.ok(!w.some((m) => m.includes('时间纵深')), w.join(';'));
});

test('ep046+ 缺生活实事锚触发声口 warning', () => {
  const bad = CLEAN.map((s) => s.replace('深夜你把打好的字又删了一遍。', '你把心里的话收了起来。'));
  const w = voiceWarnings(script(bad), ep(47));
  assert.ok(w.some((m) => m.includes('生活实事锚')), w.join(';'));
});

test('ep046+ 辩护句触发声口 warning（全时段生效）', () => {
  const bad = [...CLEAN, '他们只是不懂你。'];
  for (const n of [33, 45, 46, 47]) {
    const w = voiceWarnings(script(bad), ep(n));
    assert.ok(w.some((m) => m.includes('辩护句')), `ep${n} 辩护句应提醒: ${w.join(';')}`);
  }
});

test('旧集（ep045-）声口行为不变：hook 取句路径不同是既有行为，不是本次改动引入', () => {
  // ep046+ hook-first：节拍1 就是钩子；ep045- 走 bookLabelHookCues 按旧布局取报名段后的句子。
  // 同一篇稿在两代的 voiceHook 不同，所以“对抗首句”提醒在 ep045 可能不触发——这是旧行为，
  // 本次只恢复 ep046+ 的提醒，不改旧集取句逻辑。锁的是：旧集该报的辩护句仍报。
  const bad = ['别人都说你太敏感。', ...CLEAN.slice(1), '他们只是不懂你。'];
  const w45 = voiceWarnings(script(bad), ep(45));
  const w47 = voiceWarnings(script(bad), ep(47));
  assert.ok(w45.some((m) => m.includes('辩护句')), 'ep045 辩护句提醒必须保留');
  assert.ok(w47.some((m) => m.includes('辩护句')), 'ep047 辩护句提醒必须保留');
  assert.ok(w47.some((m) => m.includes('对抗场景')), 'ep047 hook-first 对抗首句应提醒');
});

test('写作包按主任务组织，包含认领检查且不藏声口/回环配额', () => {
  const md = renderPackManifest(ep(47), budget, '', {
    id: 'RT-01', desire: '想被听见', conflict: '想开口与怕打扰', law: '讲述有时帮助整理', task: '被理解（把含混经验说准确）',
  });
  assert.match(md, /主任务、认领与语言工艺/);
  assert.match(md, /被理解：处境→可感知动作\/物件→有限理解或陪伴/);
  assert.match(md, /不强制误因推翻/);
  assert.match(md, /允许听众只认同一部分/);
  assert.match(md, /工艺按需，不设配额/);
  assert.doesNotMatch(md, /声口七部件|≥1|≥2|至少三句/);
  assert.match(md, /narration-craft\.md/);
});
