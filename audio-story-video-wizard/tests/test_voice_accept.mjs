import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { voiceQualityErrors, voiceAcceptedUnits } from '../cli/lib/commands.mjs';
import { hashFile } from '../cli/lib/cache.mjs';
import { voiceGenerationInputs, voiceGenerationVersion } from '../cli/lib/voice-artifact.mjs';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = path.join(SKILL, 'scripts', 'voice_content.py');

// 造一个「验收报告 + 朗读计划 + 配音文件」都齐全的临时分集。
function fixture(units) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-gate-'));
  fs.mkdirSync(path.join(root, 'audio'), { recursive: true });
  const mp3 = path.join(root, 'audio', 'ep999.mp3');
  fs.writeFileSync(mp3, 'audio-bytes');
  const plan = { hash: 'plan-hash', units: units.map((u) => ({ id: u.unit_id })) };
  const report = {
    version: 1,
    audio_sha256: hashFile(mp3),
    speech_plan_hash: 'plan-hash',
    checker_sha256: hashFile(CHECKER),
    units: units.map((u) => ({ policy: 'p', ...u })),
    generation_context: { engine: 'fixture', revision: 'one' },
    quality_policy: 'p',
    generation_inputs: voiceGenerationInputs(),
  };
  report.generation_version = voiceGenerationVersion(report.generation_inputs, report.generation_context, 'p');
  fs.writeFileSync(path.join(root, 'audio', 'ep999.mp3.quality.json'),
    JSON.stringify(report));
  return { root, plan };
}

test('全部 pass 的验收放行，无疑点', () => {
  const { root, plan } = fixture([{ unit_id: 'u1', status: 'pass' }]);
  assert.deepEqual(voiceQualityErrors(root, 'ep999', plan), []);
  assert.deepEqual(voiceAcceptedUnits(root, 'ep999'), []);
});

test('review/reject 仍被拦下', () => {
  for (const status of ['review', 'reject']) {
    const { root, plan } = fixture([{ unit_id: 'u1', status }]);
    assert.equal(voiceQualityErrors(root, 'ep999', plan).length, 1);
  }
});

test('accepted 带听审依据才放行，并可在状态里列出', () => {
  const ok = fixture([{ unit_id: 'u1', status: 'accepted', accept: { reason: 'póu 词表外，已人耳听审' } }]);
  assert.deepEqual(voiceQualityErrors(ok.root, 'ep999', ok.plan), []);
  assert.deepEqual(voiceAcceptedUnits(ok.root, 'ep999'),
    [{ unit_id: 'u1', reason: 'póu 词表外，已人耳听审' }]);

  // accepted 但没有理由 = 无效，等同于没验收
  const bad = fixture([{ unit_id: 'u1', status: 'accepted', accept: { reason: '   ' } }]);
  assert.equal(voiceQualityErrors(bad.root, 'ep999', bad.plan).length, 1);
  const none = fixture([{ unit_id: 'u1', status: 'accepted' }]);
  assert.equal(voiceQualityErrors(none.root, 'ep999', none.plan).length, 1);
});

test('验收报告与当前判据代码或音频不符时作废', () => {
  const { root, plan } = fixture([{ unit_id: 'u1', status: 'pass' }]);
  const file = path.join(root, 'audio', 'ep999.mp3.quality.json');
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  report.checker_sha256 = 'stale';
  fs.writeFileSync(file, JSON.stringify(report));
  assert.equal(voiceQualityErrors(root, 'ep999', plan).length, 1);
});

test('历史报告缺少生成指纹或单元 policy 不一致时不能放行', () => {
  const { root, plan } = fixture([{ unit_id: 'u1', status: 'pass' }]);
  const file = path.join(root, 'audio', 'ep999.mp3.quality.json');
  const original = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const mutate of [
    (report) => { delete report.generation_inputs; },
    (report) => { report.generation_context.revision = 'different'; },
    (report) => { report.units[0].policy = 'stale'; },
  ]) {
    const report = structuredClone(original);
    mutate(report);
    fs.writeFileSync(file, JSON.stringify(report));
    assert.equal(voiceQualityErrors(root, 'ep999', plan).length, 1);
  }
});
