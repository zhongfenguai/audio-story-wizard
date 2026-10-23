import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cmdQuark, CommandError } from '../cli/lib/commands.mjs';
import { requestTimeoutMs } from '../cli/lib/materials.mjs';

test('quarkRequest: fractional max_seconds yields an integer subprocess timeout', () => {
  const timeout = requestTimeoutMs(179.215);
  assert.ok(Number.isInteger(timeout));
  assert.ok(timeout >= 279000);
});

test('只读索引不传下载输出目录，提供器可解析参数并准确报告缺配置', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-quark-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, '{}');
  const log = { ok() {}, info() {}, warn() {}, err() {} };
  assert.throws(() => cmdQuark(null, {
    positional: ['index'], flags: { config, kind: 'video', 'max-pages': 1 },
  }, log), /CONFIG:/);
});

test('cmdQuark: missing query in search throws CommandError', () => {
  const log = { ok: () => {}, info: () => {}, warn: () => {}, err: () => {} };
  assert.throws(
    () => cmdQuark(null, { positional: ['search'], flags: {} }, log),
    (err) => err instanceof CommandError && err.message.includes('glm quark search <关键词>')
  );
});

test('cmdQuark: missing target in preview throws CommandError', () => {
  const log = { ok: () => {}, info: () => {}, warn: () => {}, err: () => {} };
  assert.throws(
    () => cmdQuark(null, { positional: ['preview'], flags: {} }, log),
    (err) => err instanceof CommandError && err.message.includes('glm quark preview')
  );
});

test('cmdQuark: missing targets in fetch throws CommandError', () => {
  const log = { ok: () => {}, info: () => {}, warn: () => {}, err: () => {} };
  assert.throws(
    () => cmdQuark(null, { positional: ['fetch'], flags: {} }, log),
    (err) => err instanceof CommandError && err.message.includes('glm quark fetch')
  );
});

test('cmdQuark: unknown subcommand throws CommandError', () => {
  const log = { ok: () => {}, info: () => {}, warn: () => {}, err: () => {} };
  assert.throws(
    () => cmdQuark(null, { positional: ['unknown_action'], flags: {} }, log),
    (err) => err instanceof CommandError && err.message.includes('未知的 quark 子命令')
  );
});
