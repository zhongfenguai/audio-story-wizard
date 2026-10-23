const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { materialize, alignmentErrors, resolveChannelsSpec, douyinTitle, DOUYIN_PINNED_TAGS } = require('../copy.cjs');

test('同一金句和书名派生两边标题，书名留在视频号正文', () => {
  const spec = {
    hook: '五十年来，总成一梦',
    book: '陶庵梦忆',
    author: '张岱',
    body: '写这句话的人，前半生是西湖边上最会玩的人。',
    tags: ['好书分享', '张岱'],
    video: '/tmp/ep.mp4',
  };
  const built = materialize(spec);
  assert.equal(built.douyin.title, '五十年来，总成一梦｜《陶庵梦忆》');
  assert.equal(built.channels.shortTitle, '五十年来 总成一梦');
  assert.equal(built.douyin.desc, spec.body);
  assert.match(built.channels.desc, /张岱《陶庵梦忆》/);
  assert.match(built.channels.desc, /#好书分享 #张岱/);
  assert.equal(alignmentErrors(spec).length, 0);
});

test('手写短标题和派生结果不一致时拒绝', () => {
  const spec = {
    hook: '五十年来，总成一梦',
    book: '陶庵梦忆',
    body: '正文',
    tags: ['好书分享'],
    shortTitle: '另一句',
    video: '/tmp/ep.mp4',
  };
  assert.ok(alignmentErrors(spec).includes('SHORT_TITLE_DRIFT'));
});

test('旧 spec 仍要求书名、话题和合法短标题', () => {
  assert.ok(alignmentErrors({ desc: '没有书名 #话题', shortTitle: '好标题' }).includes('BOOK_TITLE_MISSING'));
  assert.ok(alignmentErrors({ desc: '余华《活着》', shortTitle: '扛不住时先把今天过完' }).includes('TAGS_MISSING'));
  assert.ok(alignmentErrors({ desc: '余华《活着》 #活着', shortTitle: '有，逗号' }).includes('SHORT_TITLE_PUNCT'));
  assert.deepEqual(alignmentErrors({ desc: '余华《活着》 #活着', shortTitle: '扛不住时先把今天过完' }), []);
});

test('填表、回读和提交解析同一份来源，不修改输入', () => {
  const spec = { hook: '示例金句', book: '示例书名', body: '正文。', tags: ['话题'], schedule: '2026-10-18 21:30' };
  const resolved = resolveChannelsSpec(spec);
  assert.equal(resolved.shortTitle, '示例金句');
  assert.equal(resolved.desc, '正文。《示例书名》 #话题');
  assert.equal(resolved.schedule, spec.schedule);
  assert.equal(spec.desc, undefined);
  assert.throws(() => resolveChannelsSpec({ ...spec, desc: '另一段正文' }), /DESC_DRIFT/);
});

test('不完整来源、空话题和无法容纳的书名在填表前拒绝', () => {
  const spec = { hook: '示例', book: '示例', body: '正文', tags: ['话题'] };
  for (const changed of [{ body: '' }, { tags: [] }, { tags: ['#', ' '] }, { hook: ' ' }, { book: '长'.repeat(31) }]) {
    assert.ok(alignmentErrors({ ...spec, ...changed }).length > 0);
  }
  assert.ok(alignmentErrors({ ...spec, body: '', desc: '《示例》 #话题', shortTitle: '示例' }).includes('COPY_SOURCE_INCOMPLETE'));
});

test('现有发布 spec 都能由共同来源派生两边文案', () => {
  const directory = path.join(__dirname, '../../channels-autopublish/spec');
  for (const filename of fs.readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    const spec = JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
    assert.ok(materialize(spec), filename);
    assert.deepEqual(alignmentErrors(spec), [], filename);
    assert.equal(spec.desc, undefined, filename);
    assert.equal(spec.shortTitle, undefined, filename);
  }
});

test('标题已有书名时不重复追加，超长金句仍保留唯一书名', () => {
  assert.equal(douyinTitle('三十岁再读《示例》才懂', '示例'), '三十岁再读《示例》才懂');
  const long = douyinTitle('长'.repeat(31) + '《示例》', '示例');
  assert.equal([...long].length, 30);
  assert.equal(long.match(/《示例》/g).length, 1);
});

test('平台不支持的具体话题可显式替换，固定词仍前置，另一平台原话题保留', () => {
  const spec = { hook: '示例', book: '示例书名', body: '正文。', tags: ['示例书名'], douyinTags: ['文学经典'] };
  const copy = materialize(spec);
  assert.deepEqual(copy.douyin.tags, [...DOUYIN_PINNED_TAGS, '文学经典']);
  assert.deepEqual(copy.tags, ['示例书名']);
  assert.match(copy.channels.desc, /#示例书名/);
  assert.deepEqual(alignmentErrors(spec), []);
  // 非法话题（含空格 / 非数组）仍然拒绝 —— 固定词不掩盖格式错误
  assert.ok(alignmentErrors({ ...spec, douyinTags: ['有 空格'] }).includes('DOUYIN_TAGS_INVALID'));
  assert.ok(alignmentErrors({ ...spec, douyinTags: '不是数组' }).includes('DOUYIN_TAGS_INVALID'));
});

test('抖音固定词前置、退役词剔除，视频号一字不动', () => {
  const spec = {
    hook: '示例',
    book: '示例书名',
    author: '示例作者',
    body: '正文。',
    tags: ['好书分享', '情感共鸣', '治愈', '示例作者', '示例书名'],
    video: '/tmp/ep.mp4',
  };
  const copy = materialize(spec);
  // 抖音：固定三词在最前，动态词在后；旧固定词被剔除，不重复
  assert.deepEqual(copy.douyin.tags, [...DOUYIN_PINNED_TAGS, '示例作者', '示例书名']);
  // 视频号：原样沿用 spec.tags，不注入抖音固定词
  assert.deepEqual(copy.tags, ['好书分享', '情感共鸣', '治愈', '示例作者', '示例书名']);
  assert.match(copy.channels.desc, /#情感共鸣/);
  assert.doesNotMatch(copy.channels.desc, /#情感疗愈/);
  assert.deepEqual(alignmentErrors(spec), []);
});

test('现有 spec 的抖音话题都带固定词、无退役词、不重复', () => {
  const directory = path.join(__dirname, '../../channels-autopublish/spec');
  for (const filename of fs.readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    const built = materialize(JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8')));
    assert.ok(built, filename);
    assert.deepEqual(built.douyin.tags.slice(0, DOUYIN_PINNED_TAGS.length), DOUYIN_PINNED_TAGS, filename);
    for (const retired of ['情感共鸣', '治愈', '文字的力量']) {
      assert.ok(!built.douyin.tags.includes(retired), `${filename} 仍带退役词 ${retired}`);
    }
    assert.equal(new Set(built.douyin.tags).size, built.douyin.tags.length, `${filename} 话题有重复`);
  }
});
