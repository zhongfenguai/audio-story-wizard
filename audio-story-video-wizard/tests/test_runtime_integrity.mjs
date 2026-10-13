import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cache } from '../cli/lib/cache.mjs';
import { parseYaml, stringifyYaml } from '../cli/lib/yaml.mjs';
import { srtTime, assTime, splitChineseCue } from '../cli/lib/media.mjs';

test('缓存必须对应当前产物，参数 A → B → A 不能误命中 B', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-cache-'));
  try {
    const file = path.join(root, 'voice.mp3');
    const cache = new Cache(root);
    fs.writeFileSync(file, 'audio A');
    cache.put('voice:A', {}, [file]);
    assert.equal(cache.hits('voice:A', [file]), true);
    fs.writeFileSync(file, 'audio B');
    cache.put('voice:B', {}, [file]);
    assert.equal(new Cache(root).hits('voice:A', [file]), false);
    assert.equal(new Cache(root).hits('voice:B', [file]), true);
    fs.writeFileSync(file, '');
    assert.equal(cache.hits('voice:B', [file]), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('旧缓存缺少产物指纹时重新执行，不能只凭文件存在放行', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-cache-'));
  try {
    const file = path.join(root, 'voice.mp3');
    fs.writeFileSync(file, 'unverified');
    const cache = new Cache(root);
    cache.put('legacy', {});
    assert.equal(cache.hits('legacy', [file]), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('YAML 往返保留引号、反斜杠、换行及嵌套数组', () => {
  const value = {
    title: '那句"我不想干了" # 标题',
    path: 'C:\\clips\\book.mp4',
    note: '第一行\n第二行',
    literal: '- item',
    segments: [{ track: 'a,b', at: [0, 3], options: { enabled: true } }],
  };
  assert.deepEqual(parseYaml(stringifyYaml(value)), value);
  assert.equal(parseYaml("title: 'it''s fine'\n").title, "it's fine");
});

test('YAML 不支持或错误的语法明确报错，不能静默丢字段', () => {
  for (const text of [
    'voice:\n  engine: edge\n    speed: 1\n',
    'title: first\ntitle: second\n',
    'note: |\n  内容\n',
    'bad line\n',
    'clips: [a, b\n',
    'title: "unclosed\n',
    'items:\n  - key: value\n',
    'clips: { broken }\n',
  ]) assert.throws(() => parseYaml(text), { name: 'SyntaxError' }, text);
});

test('字幕时间四舍五入跨秒、跨分时正确进位', () => {
  assert.equal(srtTime(59.9996), '00:01:00,000');
  assert.equal(srtTime(3599.9996), '01:00:00,000');
  assert.equal(assTime(59.999), '0:01:00.00');
  assert.equal(assTime(3599.999), '1:00:00.00');
});

test('引文起点是字幕自然断点，不能切断一年三百六十日', () => {
  const text = '读到第二十七回，才听清她说的「一年三百六十日，风刀霜剑严相逼。';
  const parts = splitChineseCue(text, 12);
  assert.ok(parts.some((part) => part.includes('一年三百六十日')));
  assert.equal(parts.join(''), text);
  assert.ok(parts.every((part) => part.length <= 14));
});
