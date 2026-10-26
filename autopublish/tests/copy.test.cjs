const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { materialize, alignmentErrors, resolveChannelsSpec, douyinTitle, DOUYIN_PINNED_TAGS } = require('../copy.cjs');
const { descErrors, descProfile, DESC_RULES } = require('../desc.cjs');

/** 一条符合对标账号A结构的合规正文（86 字 / 4 句 / 无书名号） */
const GOOD_BODY = '人到了一定年纪，才发现好好吃饭是件奢侈的事。不是吃不起，是心不在这儿，饭就成了将就。'
  + '你把一顿饭吃得敷衍，其实是把这一天的自己也敷衍了。能坐下来好好吃一顿，日子就还过得下去。';

test('两边标题一律填《书名》，正文不含书名（2026-10-26 结构口径）', () => {
  const spec = {
    hook: '人到了一定年纪，才发现好好吃饭是件奢侈的事。',
    book: '人间草木',
    author: '汪曾祺',
    body: GOOD_BODY,
    tags: ['文学', '人间草木'],
    video: '/tmp/ep.mp4',
  };
  const built = materialize(spec);
  assert.equal(built.douyin.title, '《人间草木》');
  assert.equal(built.channels.shortTitle, '《人间草木》');
  // 正文原样，不追加作者与书名锚
  assert.equal(built.douyin.desc, GOOD_BODY);
  assert.doesNotMatch(built.douyin.desc, /《/);
  // 视频号正文 = 正文 + 话题
  assert.match(built.channels.desc, /#文学 #人间草木$/);
  assert.equal(alignmentErrors(spec).length, 0);
  // spec 里手写 title 不再影响派生：标题只有一个来源（书名）。
  assert.equal(materialize({ ...spec, title: '另一句' }).douyin.title, '《人间草木》');
  // 书名连《》都放不进 30 字 → 无法满足「标题=书名」，填表前拒绝。
  assert.ok(alignmentErrors({ ...spec, book: '长'.repeat(31) }).includes('BOOK_NAME_TOO_LONG'));
});

test('手写短标题和派生结果不一致时拒绝', () => {
  assert.ok(alignmentErrors({
    hook: '句一。', book: '陶庵梦忆', body: GOOD_BODY, tags: ['文学'],
    shortTitle: '另一句', video: '/tmp/ep.mp4',
  }).includes('SHORT_TITLE_DRIFT'));
});

test('正文结构照对标账号A口径校验：长度、句数、问句开头、书名号', () => {
  // 达标
  assert.deepEqual(descErrors(GOOD_BODY), []);
  // 太长（旧旁白式正文）
  assert.ok(descErrors('太长。'.repeat(60)).includes('DESC_TOO_LONG'));
  // 太短
  assert.ok(descErrors('一句话。').includes('DESC_TOO_SHORT'));
  // 问句开头（对标账号A 57 条零问句开头）
  assert.ok(descErrors('你上一次好好吃饭是哪天？' + GOOD_BODY).includes('DESC_QUESTION_OPENING'));
  // 正文出现书名号
  assert.ok(descErrors(GOOD_BODY + '汪曾祺《人间草木》').includes('DESC_HAS_BOOK_MARK'));
  // 单句过长
  assert.ok(descErrors('长'.repeat(80) + '。' + '短句。').includes('DESC_SENTENCE_TOO_LONG'));
});

test('结构摘要给出可读指标', () => {
  const p = descProfile(GOOD_BODY);
  assert.equal(p.sentences, 4);
  assert.ok(p.chars >= DESC_RULES.targetChars[0] && p.chars <= DESC_RULES.targetChars[1]);
  assert.equal(p.inTargetRange, true);
});

test('填表、回读和提交解析同一份来源，不修改输入', () => {
  const spec = { hook: '句一。', book: '示例书名', body: GOOD_BODY, tags: ['话题'], schedule: '2026-10-18 21:30' };
  const resolved = resolveChannelsSpec(spec);
  assert.equal(resolved.shortTitle, '《示例书名》');
  assert.equal(resolved.desc, GOOD_BODY + ' #话题');
  assert.equal(resolved.schedule, spec.schedule);
  assert.equal(spec.desc, undefined);
  assert.throws(() => resolveChannelsSpec({ ...spec, desc: '另一段正文' }), /DESC_DRIFT/);
});

test('不完整来源、空话题和无法容纳的书名在填表前拒绝', () => {
  const spec = { hook: '示例', book: '示例', body: GOOD_BODY, tags: ['话题'] };
  // hook 不再是标题来源（标题=书名），所以 hook 为空不再是错误。
  for (const changed of [{ body: '' }, { tags: [] }, { tags: ['#', ' '] }, { book: '长'.repeat(31) }]) {
    assert.ok(alignmentErrors({ ...spec, ...changed }).length > 0);
  }
  assert.deepEqual(alignmentErrors({ ...spec, hook: ' ' }), []);
  assert.ok(alignmentErrors({ ...spec, body: '', desc: '正文 #话题', shortTitle: '示例' }).includes('COPY_SOURCE_INCOMPLETE'));
});

test('现存 spec 都能派生两边文案且正文按对标账号A结构校验', () => {
  const directory = path.join(__dirname, '../../channels-autopublish/spec');
  if (!fs.existsSync(directory)) return;
  for (const filename of fs.readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    const spec = JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
    assert.ok(materialize(spec), filename);
    assert.deepEqual(alignmentErrors(spec), [], filename);
    assert.equal(spec.desc, undefined, filename);
    assert.equal(spec.shortTitle, undefined, filename);
  }
});

test('标题即书名：douyinTitle 只产出《书名》，超长书名被截断', () => {
  assert.equal(douyinTitle('示例'), '《示例》');
  assert.equal([...douyinTitle('长'.repeat(31))].length, 30);
});

test('平台不支持的具体话题可显式替换，固定词仍前置，另一平台原话题保留', () => {
  const spec = { hook: '示例', book: '示例书名', body: GOOD_BODY, tags: ['示例书名'], douyinTags: ['文学经典'] };
  const copy = materialize(spec);
  assert.deepEqual(copy.douyin.tags, [...DOUYIN_PINNED_TAGS, '文学经典']);
  assert.deepEqual(copy.tags, ['示例书名']);
  assert.match(copy.channels.desc, /#示例书名/);
  assert.deepEqual(alignmentErrors(spec), []);
  assert.ok(alignmentErrors({ ...spec, douyinTags: ['有 空格'] }).includes('DOUYIN_TAGS_INVALID'));
  assert.ok(alignmentErrors({ ...spec, douyinTags: '不是数组' }).includes('DOUYIN_TAGS_INVALID'));
});

test('抖音固定词前置、退役词剔除，视频号一字不动', () => {
  const spec = {
    hook: '示例',
    book: '示例书名',
    author: '示例作者',
    body: GOOD_BODY,
    tags: ['好书分享', '情感共鸣', '治愈', '示例作者', '示例书名'],
    video: '/tmp/ep.mp4',
  };
  const copy = materialize(spec);
  assert.deepEqual(copy.douyin.tags, [...DOUYIN_PINNED_TAGS, '示例作者', '示例书名']);
  assert.deepEqual(copy.tags, ['好书分享', '情感共鸣', '治愈', '示例作者', '示例书名']);
  assert.match(copy.channels.desc, /#情感共鸣/);
  assert.doesNotMatch(copy.channels.desc, /#情感疗愈/);
  assert.deepEqual(alignmentErrors(spec), []);
});

test('现存 spec 的抖音话题都带固定词、无退役词、不重复', () => {
  const directory = path.join(__dirname, '../../channels-autopublish/spec');
  if (!fs.existsSync(directory)) return;
  for (const filename of fs.readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    const built = materialize(JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8')));
    assert.ok(built, filename);
    assert.deepEqual(built.douyin.tags.slice(0, DOUYIN_PINNED_TAGS.length), DOUYIN_PINNED_TAGS, filename);
    for (const retired of ['好书分享', '情感疗愈', '治愈系文字分享', '治愈', '文字的力量']) {
      assert.ok(!built.douyin.tags.includes(retired), `${filename} 仍带退役词 ${retired}`);
    }
    assert.equal(new Set(built.douyin.tags).size, built.douyin.tags.length, `${filename} 话题有重复`);
  }
});
