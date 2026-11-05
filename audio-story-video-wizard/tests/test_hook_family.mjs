import test from 'node:test';
import assert from 'node:assert/strict';
import { assignHookFamily, detectHookFamily, checkHookFamily, HOOK_FAMILIES } from '../cli/lib/hook-family.mjs';

test('A→B→C 按集数轮换,三集一个循环', () => {
  assert.equal(assignHookFamily(1), 'A');
  assert.equal(assignHookFamily(2), 'B');
  assert.equal(assignHookFamily(3), 'C');
  assert.equal(assignHookFamily(4), 'A');
  assert.equal(assignHookFamily(42), 'C');
  assert.equal(assignHookFamily(43), 'A');
});

test('显式配置覆盖轮换', () => {
  assert.equal(assignHookFamily(43, 'B'), 'B');
  assert.equal(assignHookFamily(43, 'c'), 'C');
  assert.equal(assignHookFamily(43, 'auto'), 'A');
});

test('detectHookFamily: 三族各认一条,认不出返回 null', () => {
  assert.equal(detectHookFamily('这是我听过最清醒的一句话：需要时才想起你的人，不是朋友。'), 'A');
  assert.equal(detectHookFamily('这得是多干净的灵魂，才写得出这样的句子。'), 'A');
  assert.equal(detectHookFamily('这得是攒了多少失望，才攒出这份清醒。'), 'A');
  assert.equal(detectHookFamily('如果一段友情只在需要你时才出现，那不是友情。'), 'B');
  assert.equal(detectHookFamily('要是有人只在需要你时出现，那就不是朋友。'), 'B');
  assert.equal(detectHookFamily('我用了很久才明白：需要时才想起你的人，不是朋友。'), 'C');
  assert.equal(detectHookFamily('这世界没有真相，只有视角。'), 'C');
  assert.equal(detectHookFamily('晚安。'), null);
});

test('checkHookFamily: 对族通过,错族报出「本集该用哪族」', () => {
  const ok = checkHookFamily({ epN: 43, text: '这是我听过最清醒的一句话：……' });
  assert.equal(ok.ok, true);
  assert.match(ok.message, /A/);

  const bad = checkHookFamily({ epN: 43, text: '我用了很久才明白：……' });
  assert.equal(bad.ok, false);
  assert.equal(bad.assigned, 'A');
  assert.equal(bad.actual, 'C');
  assert.match(bad.message, /该用 A/);

  const none = checkHookFamily({ epN: 44, text: '晚安。' });
  assert.equal(none.ok, false);
  assert.equal(none.actual, null);
});

test('ep046+ 默认按内容选钩子，显式指定仍可核对', () => {
  assert.equal(assignHookFamily(46), 'CONTENT');
  assert.equal(assignHookFamily(46, 'B'), 'B');
  const content = checkHookFamily({ epN: 46, text: '当时的选择只有当时能看见的答案。' });
  assert.equal(content.ok, true);
  assert.match(content.message, /按内容选择/);
  const explicit = checkHookFamily({ epN: 46, text: '如果当时只有那些答案。', config: 'A' });
  assert.equal(explicit.ok, false);
});

test('三族都有模板与说明,不许只有 id', () => {
  for (const id of ['A', 'B', 'C']) {
    assert.ok(HOOK_FAMILIES[id].template.length > 4, `${id} 缺模板`);
    assert.ok(HOOK_FAMILIES[id].name.length > 1, `${id} 缺名称`);
  }
});
