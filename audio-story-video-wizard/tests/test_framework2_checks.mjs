/** 写作偏好只作建议；格式、引用标记和禁用项仍执行硬校验。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScript, validateScript, renderScriptTemplate, renderPackManifest, extractBenchmarkNotes, resolveScriptTemplate, parseBriefSeed, briefContentGaps, validateEvidenceArtifact } from '../cli/lib/text.mjs';
import { defaultEpisode, deriveBudget } from '../cli/lib/project.mjs';
import { buildSpeechPlan } from '../cli/lib/speech-plan.mjs';

const episode = defaultEpisode('sample', '示例');
const budget = deriveBudget(episode);
const mainlineEpisode = { ...episode, script: { ...episode.script, template: 'mainline' } };
function script(paragraphs) {
  return parseScript('## 旁白\n' + paragraphs.map((text, i) => `### 第${i + 1}段\n${text}`).join('\n'));
}

test('无认知、对举、第二人称和落点标签的原文稿可以通过', () => {
  const parsed = script(['「山里有一条河，河边有一盏灯。灯亮了一夜，天就亮了。」']);
  const result = validateScript(parsed, mainlineEpisode, budget);
  assert.deepEqual(result.errors, []);
  assert.equal(result.excerpt.count, 1);
  assert.ok(result.excerpt.ratio >= 0.5);
  assert.ok(!result.warnings.some((message) => /认知|对举|人称|落点型|槽位数|节拍数/.test(message)));
});

test('段数从一到九都不受预算中的六拍限制，全文可进入朗读计划', () => {
  for (const count of [1, 3, 5, 9]) {
    const parsed = script(Array.from({ length: count }, (_, i) => `「第${i + 1}天，灯照着那条河。」`));
    const result = validateScript(parsed, mainlineEpisode, budget);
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

test('mainline 提示不再用于新集（开场已改为报名段仪式），book-label 不提示（ep033 模板漂移的护栏）', () => {
  const text = '灯在窗边亮着，河水带走了最后一片叶子。';
  const mainline = validateScript(script([text]), mainlineEpisode, budget);
  assert.deepEqual(mainline.errors, []);
  assert.ok(mainline.warnings.some((message) => message.includes('不再用于新集')),
    'mainline 无提示 ⇒ 新集又会在不知情下用旧模板与讲书稿机检口径');
  const bookLabel = validateScript(script([text]), episode, budget);
  assert.ok(!bookLabel.warnings.some((message) => message.includes('不再用于新集')));
});

test('空段、禁用 CTA 与错配引号仍被拒绝', () => {
  for (const [text, expected] of [['', '空'], ['记得点赞关注。', 'CTA'],
    ['「原句未结束。', '引文标记'], ['先关闭」再打开「', '引文标记'],
    ['「一层「二层」一层」', '引文标记']]) {
    const result = validateScript(script([text]), episode, budget);
    assert.ok(result.errors.some((error) => error.includes(expected)), result.errors.join(';'));
  }
});

test('新集默认 book-label，起稿保留报名与四个内容功能，不铺机械槽位', () => {
  assert.equal(episode.script.template, 'book-label');
  const md = renderScriptTemplate(episode, budget);
  const parsed = parseScript(md);
  assert.equal(parsed.beats.length, 6);
  assert.match(md, /处境/);
  assert.match(md, /证据/);
  assert.match(md, /理解或陪伴/);
  assert.match(md, /落点/);
  assert.doesNotMatch(md, /误解三连；/);
  assert.doesNotMatch(md, /2–3 次/);
  assert.match(md, /最强发现段/);
});

test('literary-note 有独立起稿骨架，不恢复全书讲书', () => {
  const ep = { ...episode, script: { ...episode.script, template: 'literary-note' } };
  const md = renderScriptTemplate(ep, budget);
  assert.equal(parseScript(md).beats.length, 6);
  assert.match(md, /文学微解读/);
  assert.match(md, /一个人物\/意象\/概念/);
  assert.match(md, /QUOTE_CHECK/);
  assert.match(md, /不先报作者生平/);
});

test('ep045+ 内容标准硬门：报名先行/问句钩子/书名进正文/受害者判决/无生活锚都拦', () => {
  const ep45 = { ...episode, episode: 'ep045', book: { name: '测试书', author: '作者' } };
  const contentErrors = (paras) => validateScript(script(paras), ep45, budget)
    .errors.filter((error) => error.startsWith('内容标准:'));
  const good = [
    '你没错，却总在道歉。',
    '今天分享的是。',
    '《测试书》。',
    '吃饭时你记得每个人的忌口。',
    '没人记得你不吃什么。',
    '你先说了对不起，别人也没少为难你一点。',
  ];
  assert.deepEqual(contentErrors(good), [], '标准稿不应触发内容硬门');

  assert.ok(contentErrors(['今天分享的是。', ...good.slice(1)]).some((e) => e.includes('开场顺序')),
    '栏目语放节拍1 必须报开场顺序');
  assert.ok(contentErrors(['你没错，却总在道歉？', ...good.slice(1)]).some((e) => e.includes('不能用问句')),
    '问句钩子必须报错');
  assert.ok(contentErrors([...good.slice(0, 3), '《测试书》里说，先道歉的人最委屈。', ...good.slice(4)])
    .some((e) => e.includes('书名进了正文') || e.includes('书名号')),
  '书名/书名号进正文必须报错');
  assert.ok(contentErrors([...good.slice(0, 5), '别人都对不起你。']).some((e) => e.includes('受害者判决')),
    '受害者判决必须报错');
  assert.ok(contentErrors([...good.slice(0, 3), '你总是把自己放得很低。', '你习惯了先照顾别人。', '你很少替自己说话。'])
    .some((e) => e.includes('生活实事锚')),
  '缺生活锚必须报错');
});

test('语录稿报名降级为提示；句长/末句是提示', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名', author: '作者' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-label' },
  };
  const b = { ...budget, duration_s: 65, char_budget: 269 };
  const good = script([
    '别人说你孤僻，说你清高，说你不好接近。他们只是没见过，你不想陪笑的样子。',
    '见你一个人吃饭，就觉得你可怜；见你拒绝饭局，就觉得你不合群。',
    '作者在《测试书名》里写：「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你不是不合群，是不想陪笑。你不是不爱说话，是说了也没人懂。',
    '不用向谁解释。把热闹还给热闹，把自己还给自己。',
  ]);
  const goodResult = validateScript(good, ep, b);
  assert.deepEqual(goodResult.errors, []);
  assert.ok(!goodResult.warnings.some((message) => message.includes('口语报名')));
  assert.ok(!goodResult.warnings.some((message) => message.includes('断言钩')));
  assert.ok(!goodResult.warnings.some((message) => message.includes('超过 22 字')));
  assert.ok(!goodResult.warnings.some((message) => message.includes('最后一句')));
  assert.ok(!goodResult.warnings.some((message) => message.includes('重新定义')));
  assert.ok(!goodResult.warnings.some((message) => message.includes('许可/身份收尾')));

  const bad = script([
    '别人总是说你不合群说你不爱说话说你太难接近说你心里有事所以没人愿意靠近你。',
    '见你一个人吃饭，就觉得你可怜。',
    '作者在《测试书名》里写：「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你不是不合群，是不想陪笑。',
    '不用向谁解释。把热闹还给热闹把自己还给自己这句话故意写得很长用来超过十五字。',
  ]);
  const badResult = validateScript(bad, ep, b);
  assert.ok(badResult.warnings.some((message) => message.includes('第一句断言钩')));
  assert.ok(badResult.warnings.some((message) => message.includes('超过 22 字')));
  assert.ok(badResult.warnings.some((message) => message.includes('最后一句')));

  const announced = script([
    '今天分享的是，作者《测试书名》。别人说你孤僻，说你清高。',
    '「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你不是不合群，是不想陪笑。不用向谁解释。',
  ]);
  const announcedResult = validateScript(announced, ep, b);
  assert.deepEqual(announcedResult.errors, []);
  assert.ok(announcedResult.warnings.some((message) => message.includes('报名段出现作者名')),
    '报名段念作者要提示');
  const announcedAfterHook = script([
    '别人说你孤僻，说你清高。今天分享的是，作者《测试书名》。',
    '「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你不是不合群，是不想陪笑。不用向谁解释。',
  ]);
  const afterHookResult = validateScript(announcedAfterHook, ep, b);
  assert.deepEqual(afterHookResult.errors, []);
  assert.ok(!afterHookResult.warnings.some((message) => message.includes('缺报名段')),
    '报名在节拍 1 内、顺序不强制，不提示缺段');
  const noSignup = script([
    '别人说你孤僻，说你清高。',
    '「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你不是不合群，是不想陪笑。不用向谁解释。',
  ]);
  const noSignupResult = validateScript(noSignup, ep, b);
  assert.ok(noSignupResult.warnings.some((message) => message.includes('缺报名段')),
    '节拍 1 缺栏目语/书名要提示');
});

test('book-label 跨节拍找钩子，且不把“其他”和引文里的“你”算进人称', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名', author: '作者' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-label' },
  };
  const b = { ...budget, duration_s: 65, char_budget: 269 };

  const cross = parseScript([
    '## 旁白', '### 第1段', '今天分享的是，作者《测试书名》。',
    '### 第2段', '这是一个超过二十个字而且没有动作的钩子句子用来测试跨节拍检测。',
    '### 第3段', '书里说：「一句可核的原句。」你不是不合群，是不想陪笑。不用向谁解释。',
  ].join('\n'));
  const crossResult = validateScript(cross, ep, b);
  assert.ok(crossResult.warnings.some((m) => m.includes('第一句断言钩')), '跨节拍的钩子也要被检查');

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
  assert.ok(!ratioResult.warnings.some((m) => m.includes('原文摘抄占比')), '语录稿不追原文比例');
});

test('2026-10-29 全面对齐对标账号A：语录稿为纯语录体，不再要求原句钉', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-label' },
  };
  const b = { ...budget, duration_s: 65, char_budget: 269 };

  const noPin = script([
    '别人说你孤僻，说你清高。',
    '你不是不合群，是不想陪笑。',
    '不用向谁解释。把自己还给自己。',
  ]);
  const noPinResult = validateScript(noPin, ep, b);
  assert.ok(!noPinResult.errors.some((m) => m.includes('原句钉')),
    '纯语录体不引书也应通过（对齐对标账号A 0 书中引文）');
});


test('语录稿重新定义与许可收尾的机检', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-label' },
  };
  const b = { ...budget, duration_s: 65, char_budget: 269 };

  const noRedefine = script([
    '别人说你孤僻，说你清高。',
    '「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你一个人吃饭，一个人走路，一个人回家。',
    '不用向谁解释。把自己还给自己。',
  ]);
  const noRedefineResult = validateScript(noRedefine, ep, b);
  assert.ok(noRedefineResult.warnings.some((m) => m.includes('没有检测到「不是 A，是 B」式重新定义')));

  const noPermission = script([
    '别人说你孤僻，说你清高。',
    '「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你不是不合群，是不想陪笑。',
    '你要学会独处，你要享受孤独。',
  ]);
  const noPermissionResult = validateScript(noPermission, ep, b);
  assert.ok(noPermissionResult.warnings.some((m) => m.includes('许可/身份收尾')),
    '派任务收尾要被提示，许可收尾才不报');

  const tripleRun = script([
    '别人说你孤僻，说你清高。',
    '「好多人在说自己孤独，说自己孤独的人其实并不孤独。」',
    '你不是不合群，是不想陪笑。你不是不爱说话，是没人懂。你不是高冷，是累了。不用向谁解释。',
  ]);
  const tripleRunResult = validateScript(tripleRun, ep, b);
  assert.ok(tripleRunResult.warnings.some((m) => m.includes('连续三句同形')),
    '三连同形连排要被提示');
});

test('template 解析：显式优先，旧集缺省回 mainline，未知模板报错', () => {
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 1 } }), 'six-beat');
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 1, template: 'mainline' } }), 'mainline');
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 2 } }), 'mainline');
  assert.equal(resolveScriptTemplate({ ...episode, script: { framework: 2, template: 'book-label' } }), 'book-label');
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
    assert.match(pack, /BRIEF/);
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

test('声口层判据：对抗首句/辩护/生活锚提醒，缺时间纵深不提示', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名', author: '作者' },
    visual: { ...episode.visual, intro_slogan: '今天分享的是' },
    script: { ...episode.script, template: 'book-label' },
  };
  const b = { ...budget, duration_s: 65, char_budget: 269 };

  // 辩护者声口稿：对抗场景首句 + 无时间纵深 + 辩护句 + 无生活锚（ep033 病型的最小复现）
  const defender = parseScript([
    '## 旁白',
    '### 第1段', '别人说你孤僻，说你清高。他们只是没见过，你不想陪笑的样子。',
    '### 第2段', '书里说：「一句可核的原句。」你不是不合群，是不想陪笑。',
    '### 第3段', '不用向谁解释。你本就值得。',
  ].join('\n'));
  const d = validateScript(defender, ep, b);
  assert.ok(d.warnings.some((m) => m.includes('声口:首句是')), '对抗场景首句要提示');
  assert.ok(!d.warnings.some((m) => m.includes('时间纵深')), '缺时间纵深不再提示，避免隐性配额');
  assert.ok(d.warnings.some((m) => m.includes('辩护句')), '辩护句要提示');
  assert.ok(d.warnings.some((m) => m.includes('生活实事锚')), '缺生活锚要提示');

  // 过来人声口稿：完成时结论首句 + 叹息式规律 + 生活锚 —— 可判的声口提醒静默
  const elder = parseScript([
    '## 旁白',
    '### 第1段', '人到了一定的年纪，就开始享受一个人了。一个人吃饭，不是没有伴，是不想再陪笑。',
    '### 第2段', '以前怕别人说自己孤僻，后来才懂，懂事的人，并没有因为懂事而过得更好。书里说：「一句可核的原句。」',
    '### 第3段', '你不是不合群，是不想再解释。不用向谁解释。把热闹还给热闹，把自己还给自己。',
  ].join('\n'));
  const e = validateScript(elder, ep, b);
  assert.ok(!e.warnings.some((m) => m.includes('声口')), '过来人声口不应触发声口提示');
});

test('ep046 内容规则：按材料写，许可/人称不作配额；2026-11-05 起声口提醒恢复为 warning（ep047 沉淀）', () => {
  const ep = { ...episode, episode: 'ep046', book: { name: '测试书', author: '作者' } };
  const parsed = script([
    '你有没有过这样的时刻？',
    '今天分享的是。',
    '《测试书》。',
    '书中人物曾用后来的答案责怪从前的选择。',
    '当时的他只有当时的恐惧与信息。',
    '成长不是提前知道答案，是允许答案来晚。',
    '我们都曾这样走过。',
  ]);
  const result = validateScript(parsed, ep, budget);
  assert.deepEqual(result.errors, []);
  // 许可/身份收尾配额、人称配额仍是取消的（不恢复）。
  assert.ok(!result.warnings.some((m) => /你.*出现|许可\/身份|没有检测到「不是/.test(m)));
  // 时间纵深不提醒；生活材料按既有可判词表给声口提示，不代替人工判断。
  assert.ok(!result.warnings.some((m) => m.includes('时间纵深')));
  assert.ok(result.warnings.some((m) => m.includes('泛化水问')));
});

test('ep046 证据门：书中事实必须有已核工件，纯生活材料不强制', () => {
  const ep = { ...episode, episode: 'ep046', book: { name: '测试书', author: '作者' } };
  const literary = script(['一个命题。', '今天分享的是。', '《测试书》。', '书中人物做了一个选择。', '这让当代处境有了新的解释。']);
  assert.ok(validateEvidenceArtifact(literary, ep, '').errors.some((m) => m.includes('缺 review/QUOTE_CHECK.md')));
  const checked = [
    '书目：测试书',
    '版本：合法电子版本',
    '章节/上下文：第一章，人物选择前后',
    '转述：第一章人物选择',
    '证据状态：已核',
  ].join('\n');
  assert.deepEqual(validateEvidenceArtifact(literary, ep, checked).errors, []);
  const life = script(['一个命题。', '今天分享的是。', '《测试书》。', '吃饭时你记得每个人的忌口。', '没人记得你不吃什么。']);
  assert.deepEqual(validateEvidenceArtifact(life, ep, '').errors, []);
});

test('BRIEF v5 保留种子契约，同时检查独有发现与证据锚', () => {
  const seed = parseBriefSeed([
    '| 种子ID | RT-02 |', '| 心理任务 | 重新解释 |', '| 欲望 | 被理解 |',
    '| 冲突 | 想被理解 ↔ 不会表达 |', '| 规律 | 需求要被看见 |',
    '| 表层误因 | 我不够好 |', '| 独有发现 | 没表达的需求难以被回应 |',
    '| 证据锚 | 一个真实的关系场景 |', '| 证据工件 | 无 |',
    '| 选书理由 | 本书与关系表达有真实关联 |',
  ].join('\n'));
  assert.deepEqual(briefContentGaps(seed), []);
  const pack = renderPackManifest({ ...episode, episode: 'ep046' }, budget, '', seed);
  assert.match(pack, /pack_version: v5/);
  assert.match(pack, /独有发现：没表达的需求/);
  assert.match(pack, /证据锚：一个真实/);
  assert.match(pack, /按内容选择/);
  assert.deepEqual(briefContentGaps({ ...seed, finding: '' }), ['独有发现']);
  assert.deepEqual(briefContentGaps({ ...seed, bookReason: '' }), ['选书理由']);
});

test('新集证据必须已核，旧稿型不能绕过新内容契约', () => {
  const ep = { ...episode, episode: 'ep046', book: { name: '活着', author: '余华' } };
  const literary = script(['一个命题。', '今天分享的是。', '《活着》。', '《活着》里的福贵仍在过日子。']);
  assert.ok(validateEvidenceArtifact(literary, ep, '版本：合法版本\n章节/上下文：第一章\n转述：情节\n').errors
    .some((message) => message.includes('已核')));
  const mergedSignup = script(['一个命题。', '今天分享的是。《活着》。', '《活着》里的福贵仍在过日子。']);
  assert.ok(validateEvidenceArtifact(mergedSignup, ep, '').errors.some((message) => message.includes('QUOTE_CHECK')));
  const oldTemplate = { ...ep, script: { ...ep.script, template: 'mainline' } };
  assert.ok(validateScript(literary, oldTemplate, budget).errors.some((message) => message.includes('不允许旧稿型')));
});

test('发布面单一文案工件：占位提示、摘录不符 error、禁项 error、正常摘录全过（2026-10-24 立）', () => {
  const ep = {
    ...episode,
    book: { name: '测试书名', author: '作者' },
    publish: { tags_classify: ['读书分享', '文字共鸣', '文学', '情感共鸣'], tags_exp: [] },
    script: { ...episode.script, template: 'book-label' },
  };
  const b = { ...budget, duration_s: 65, char_budget: 300 };
  const head = '## 发布信息(不进旁白)';
  const narration = [
    '### 第1段', '人到了一定的年纪，就开始享受一个人了。一个人吃饭，不是没有伴，是不想再陪笑。',
    '### 第2段', '书里说：「一句可核的原句。」你不是不合群，是不想再解释。',
    '### 第3段', '不用向谁解释。把热闹还给热闹，把自己还给自己。',
  ];
  const goodCaption = '人到了一定的年纪，就开始享受一个人了。一个人吃饭，不是没有伴，是不想再陪笑。把热闹还给热闹，把自己还给自己。';
  const goodTags = '读书分享 文字共鸣 文学 情感共鸣 测试书名';

  // 缺文案行(骨架占位) → 只提示不阻塞
  const placeholder = parseScript([head, '- 文案:（待摘：定稿时从旁白摘 2–6 句）', `- 标签:${goodTags}`, '## 旁白', ...narration].join('\n'));
  const p = validateScript(placeholder, ep, b);
  assert.ok(p.warnings.some((m) => m.includes('缺「文案:」行')));
  assert.deepEqual(p.errors.filter((m) => m.includes('发布文案')), []);

  // 文案句不在旁白 → error(防“发布时另写一稿”)
  const forged = parseScript([head, '- 文案:这是一句稿子里根本不存在的自撰发布文案，写得很长用来通过字数线，但逐字对不上。', `- 标签:${goodTags}`, '## 旁白', ...narration].join('\n'));
  const f = validateScript(forged, ep, b);
  assert.ok(f.errors.some((m) => m.includes('不是旁白摘录')), '非旁白摘录要 error');

  // 文案含禁项(书名号+作者名) → error
  const banned = parseScript([head, `- 文案:人到了一定的年纪，就开始享受一个人了。一个人吃饭，不是没有伴，是不想再陪笑。作者在《测试书名》里写透了这一切，读完你就懂了。把热闹还给热闹，把自己还给自己。`, `- 标签:${goodTags}`, '## 旁白', ...narration].join('\n'));
  const n = validateScript(banned, ep, b);
  assert.ok(n.errors.some((m) => m.includes('发布文案含禁项')), '禁项要 error');

  // 正常摘录 + 标签含书名 → 无发布面 error
  const good = parseScript([head, `- 文案:${goodCaption}`, `- 标签:${goodTags}`, '## 旁白', ...narration].join('\n'));
  const g = validateScript(good, ep, b);
  assert.deepEqual(g.errors.filter((m) => m.includes('发布文案') || m.includes('标签行')), []);
  assert.ok(!g.warnings.some((m) => m.includes('退役词')), '标签行无退役词不应提示');
});
