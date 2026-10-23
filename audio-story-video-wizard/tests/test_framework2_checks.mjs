/** 写作偏好只作建议；格式、引用标记和禁用项仍执行硬校验。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScript, validateScript, renderScriptTemplate, renderPackManifest, extractBenchmarkNotes, resolveScriptTemplate } from '../cli/lib/text.mjs';
import { defaultEpisode, deriveBudget } from '../cli/lib/project.mjs';
import { buildSpeechPlan } from '../cli/lib/speech-plan.mjs';

const episode = defaultEpisode('sample', '示例');
const budget = deriveBudget(episode);
function script(paragraphs) {
  return parseScript('## 旁白\n' + paragraphs.map((text, i) => `### 第${i + 1}段\n${text}`).join('\n'));
}

test('无认知、对举、第二人称和落点标签的原文稿可以通过', () => {
  const parsed = script(['「山里有一条河，河边有一盏灯。灯亮了一夜，天就亮了。」']);
  const result = validateScript(parsed, episode, budget);
  assert.deepEqual(result.errors, []);
  assert.equal(result.excerpt.count, 1);
  assert.ok(result.excerpt.ratio >= 0.5);
  assert.ok(!result.warnings.some((message) => /认知|对举|人称|落点型|槽位数|节拍数/.test(message)));
});

test('段数从一到九都不受预算中的六拍限制，全文可进入朗读计划', () => {
  for (const count of [1, 3, 5, 9]) {
    const parsed = script(Array.from({ length: count }, (_, i) => `「第${i + 1}天，灯照着那条河。」`));
    const result = validateScript(parsed, episode, budget);
    assert.deepEqual(result.errors, []);
    assert.ok(!result.warnings.some((message) => /节拍数|槽位数/.test(message)));
    const plan = buildSpeechPlan(parsed.narration, episode.voice);
    assert.equal(plan.source_text, parsed.narration.replace(/\s+/g, ''));
    assert.equal(plan.units.map((unit) => unit.text).join(''), plan.source_text);
  }
});

test('少摘抄与自撰收尾仅提醒，框架回退不能恢复旧硬门槛', () => {
  for (const framework of [1, 2]) {
    const result = validateScript(script(['灯在窗边亮着，河水带走了最后一片叶子。']),
      { ...episode, script: { ...episode.script, framework, template: 'mainline' } }, budget);
    assert.deepEqual(result.errors, []);
    assert.ok(result.warnings.some((message) => message.includes('原文摘抄占比')));
    assert.ok(result.warnings.some((message) => message.includes('结尾可优先')));
  }
});

test('空段、禁用 CTA 与错配引号仍被拒绝', () => {
  for (const [text, expected] of [['', '空'], ['记得点赞关注。', 'CTA'],
    ['「原句未结束。', '引文标记'], ['先关闭」再打开「', '引文标记'],
    ['「一层「二层」一层」', '引文标记']]) {
    const result = validateScript(script([text]), episode, budget);
    assert.ok(result.errors.some((error) => error.includes(expected)), result.errors.join(';'));
  }
});

test('新集默认 book-emotion，起稿为五段功能结构', () => {
  assert.equal(episode.script.template, 'book-emotion');
  const md = renderScriptTemplate(episode, budget);
  const parsed = parseScript(md);
  assert.equal(parsed.beats.length, 5);
  assert.match(md, /报名/);
  assert.match(md, /重新定义与许可/);
});

test('book-emotion 对报名、首句、末句和原句做提示', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名', author: '作者' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-emotion' },
  };
  const good = script([
    '今天分享的是，作者《测试书名》。全镇都劝他别接这个案子。他还是接了。',
    '他叫阿迪克斯，南方小镇的律师。那年，他要替一个黑人辩护。全镇都反对，孩子在学校也被人追着骂。',
    '书里说：「勇敢就是，在你还没开始的时候就知道自己注定会输，但依然义无反顾地去做。」',
    '你可能也有一件这样的事。所有人都说算了，你还在硬扛。',
    '不是因为你觉得自己会赢，是你过不去自己那一关。不必现在就赢。先对得起自己。',
  ]);
  const goodResult = validateScript(good, ep, { ...budget, duration_s: 65, char_budget: 269 });
  assert.deepEqual(goodResult.errors, []);
  assert.ok(!goodResult.warnings.some((message) => message.includes('第一段没有报名语')));
  assert.ok(!goodResult.warnings.some((message) => message.includes('第一句正文')));
  assert.ok(!goodResult.warnings.some((message) => message.includes('最后一句')));

  const bad = script([
    '今天分享的是，测试书名。这是一个非常非常长而且没有任何具体动作和物件的抽象句子用来测试超过二十二个字的提示。',
    '这一段没有原句，也没有具体场景，只是在反复说明一个抽象的道理。',
    '最后这一句故意写得很长很长，用来确认末句超过十五个字时会给出提示。',
  ]);
  const badResult = validateScript(bad, ep, { ...budget, duration_s: 65, char_budget: 269 });
  assert.ok(badResult.warnings.some((message) => message.includes('第一句正文')));
  assert.ok(badResult.warnings.some((message) => message.includes('超过 22 字')));
  assert.ok(badResult.warnings.some((message) => message.includes('至少保留 1 句可核原句')));
  assert.ok(badResult.warnings.some((message) => message.includes('最后一句')));
});

test('book-emotion 跨节拍找钩子，且不把“其他”和引文里的“你”算进人称', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名', author: '作者' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-emotion' },
  };
  const b = { ...budget, duration_s: 65, char_budget: 269 };

  const cross = parseScript([
    '## 旁白', '### 第1段', '今天分享的是，作者《测试书名》。',
    '### 第2段', '这是一个超过二十个字而且没有动作的钩子句子用来测试跨节拍检测。',
    '### 第3段', '他叫阿迪克斯。',
  ].join('\n'));
  const crossResult = validateScript(cross, ep, b);
  assert.ok(crossResult.warnings.some((m) => m.includes('第一句正文')), '跨节拍的钩子也要被检查');

  const otherText = '其他人都走了，其他人都不知道，其他人都忘了，其他人都没来，其他人都走了，其他人都不知道，其他人都忘了，其他人都没来，其他人都走了。';
  const quotes = parseScript([
    '## 旁白', '### 第1段', '今天分享的是，作者《测试书名》。全镇都反对。',
    '### 第2段', otherText,
    '### 第3段', '「你你你你你你你你你」',
    '### 第4段', '不必现在就赢。先对得起自己。',
  ].join('\n'));
  const quoteResult = validateScript(quotes, ep, b);
  assert.ok(!quoteResult.warnings.some((m) => m.includes('“他/她”出现')), '“其他”不能被算成“他”');
  assert.ok(quoteResult.warnings.some((m) => m.includes('“你”出现 0 次')), '引文里的“你”不能算进人称');
  assert.ok(!quoteResult.warnings.some((m) => m.includes('结尾可优先选用')), '自撰许可不该被旧模板的“原句优先收尾”误报');

  const longText = '这一段是具体描述，' + '他走进屋里，把窗关上，又坐回桌边，看着那盏灯。'.repeat(4);
  const ratioScript = parseScript([
    '## 旁白', '### 第1段', '今天分享的是，作者《测试书名》。全镇都反对。',
    '### 第2段', longText,
    '### 第3段', '「好」',
    '### 第4段', '不必现在就赢。先对得起自己。',
  ].join('\n'));
  const ratioResult = validateScript(ratioScript, ep, b);
  assert.ok(!ratioResult.warnings.some((m) => m.includes('原文摘抄占比')), 'book-emotion 有 1 句原句就够了，不追 10% 比例');
});

test('book-emotion 末句是引文时提示缺许可', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-emotion' },
  };
  const parsed = parseScript([
    '## 旁白', '### 第1段', '今天分享的是，作者《测试书名》。全镇都反对。',
    '### 第2段', '「勇敢就是，在你还没开始的时候就知道自己注定会输，但依然义无反顾地去做。」',
  ].join('\n'));
  const result = validateScript(parsed, ep, { ...budget, duration_s: 65, char_budget: 269 });
  assert.ok(result.warnings.some((m) => m.includes('末句是引文')), '引文收尾要提示补许可');
});

test('template 解析：显式优先，旧集缺省回 mainline，未知模板报错', () => {
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 1 } }), 'six-beat');
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 1, template: 'mainline' } }), 'mainline');
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 2 } }), 'mainline');
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 2, template: 'book-emotion' } }), 'book-emotion');
  const invalid = validateScript(script(['一句。']), {
    ...episode, script: { ...episode.script, template: 'nope' },
  }, budget);
  assert.ok(invalid.errors.some((m) => m.includes('未知文稿模板')));
});

test('所有旧模板与写作包只给组织参考，保留六拍起稿入口', () => {
  for (const template of ['mainline', 'six-beat', 'testimony', 'object-chain']) {
    const ep = { ...episode, script: { ...episode.script, template } };
    const md = renderScriptTemplate(ep, budget);
    const parsed = parseScript(md);
    assert.equal(parsed.beats.length, template === 'six-beat' ? 6 : 3);
    assert.ok(parsed.beats.every((beat) => beat.chars === 0));
    assert.ok(!/认知槽|三选型|末句必须|≥4 处/.test(md));
    assert.match(md, /仅作建议/);
    const pack = renderPackManifest(ep, budget);
    assert.match(pack, /不规定引文处数/);
    assert.match(pack, /不要求槽位齐全/);
    assert.match(pack, /QUOTE_CHECK/);
  }
});

test('写作包只承接文稿结论，剔除画面选材条件', () => {
  const md = [
    '## 学 / 避 决策',
    '- 学：开场先给具体物件，再报书名。',
    '- 学：标题与内容的匹配度只作复盘参考。',
    '- 避：本集素材优先选火、手、背影、驯鹿与林中生活，不用整段空镜。',
    '- 避：不做民族史年表。',
    '## 视觉与素材观察',
    '- 视觉母题：火堆、驯鹿、白桦林。',
  ].join('\n');
  const dropped = [];
  const notes = extractBenchmarkNotes(md, { onVisualSelection: (lines) => dropped.push(...lines) });
  assert.match(notes, /开场先给具体物件/);
  assert.match(notes, /不做民族史年表/);
  assert.match(notes, /标题与内容的匹配度/, '写作侧的“匹配度”不能被误删');
  assert.doesNotMatch(notes, /本集素材|视觉母题|驯鹿/);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /本集素材优先/);

  const pack = renderPackManifest(episode, budget, notes);
  assert.match(pack, /只用于文稿、结构与发布/);
  assert.match(pack, /不构成选材判据/);
});
