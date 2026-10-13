import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSpeechPlan, speechTimingErrors, productionSpeechMode } from '../cli/lib/speech-plan.mjs';
import { buildAss } from '../cli/lib/media.mjs';
import { subtitleSyncErrors } from '../cli/lib/commands.mjs';

test('默认和存量模式均使用语义单元，整篇估算模式在生产入口被拒绝', () => {
  for (const mode of [undefined, 'group', 'sentence', 'semantic']) assert.equal(productionSpeechMode(mode), 'semantic');
  assert.throws(() => productionSpeechMode('whole'));
});

test('朗读单元在标点处分开，不能把饭划入前一句', () => {
  const plan = buildSpeechPlan('那几行字删掉了，饭桌上的那句话，却还留在你心里。');
  assert.deepEqual(plan.units.map((unit) => unit.text),
    ['那几行字删掉了，', '饭桌上的那句话，', '却还留在你心里。']);
  assert.deepEqual(plan.units.map((unit) => unit.boundary), ['start', 'clause', 'clause']);
  assert.equal(plan.units[1].pause_before_s, 0.30);
});

test('长语义单元保持完整，英文数字和千位逗号不能被拦腰拆开', () => {
  const text = '这个没有标点的完整短句即使超过字幕行长也不能按字数切音频。';
  assert.equal(buildSpeechPlan(text).units.length, 1);
  assert.deepEqual(buildSpeechPlan('时间12:30，金额100,000元。').units.map((unit) => unit.text),
    ['时间12:30，', '金额100,000元。']);
});

test('留白覆盖句间间隔，收尾引号不丢失、不成为空单元', () => {
  const plan = buildSpeechPlan('「第一句，第二句。」[+1.2]下一句。[+0]末句。');
  assert.equal(plan.units.map((unit) => unit.text).join(''), '「第一句，第二句。」下一句。末句。');
  assert.equal(plan.units[2].pause_before_s, 1.2);
  assert.equal(plan.units[3].pause_before_s, 0);
  assert.equal(plan.units[2].boundary, 'explicit');
  assert.throws(() => buildSpeechPlan('第一句。[+1]'), /缺少朗读内容/);
  assert.throws(() => buildSpeechPlan('第一句。[+1][+2]第二句。'), /连续留白/);
});

test('完整句子的局部节奏覆盖所属单元，歧义和错误类型在合成前拦住', () => {
  const plan = buildSpeechPlan('甲句，乙句。末句。', {
    sentence_overrides: [{ text: '甲句，乙句。', pace: 0.9, preserve_pauses: true }],
  });
  assert.equal(plan.units[0].pace, 0.9);
  assert.equal(plan.units[1].preserve_pauses, true);
  assert.equal(plan.units[2].pace, 1);
  for (const rule of [{ text: '不存在。' }, { text: '甲句，乙句。', pace: true },
    { text: '甲句，乙句。', preserve_pauses: 'true' }]) {
    assert.throws(() => buildSpeechPlan('甲句，乙句。', { sentence_overrides: [rule] }));
  }
  assert.throws(() => buildSpeechPlan('重复。重复。', { sentence_overrides: [{ text: '重复。' }] }), /匹配 2 处/);
});

test('时间轴必须绑定完整计划和真实单元，不能把旧估算时间包装成有效数据', () => {
  const plan = buildSpeechPlan('第一个单元，第二个单元。', { pace: 1 });
  const cues = plan.units.map((unit, index) => ({ text: unit.text, unit_id: unit.id,
    sentence_id: unit.sentence_id, speech_plan_hash: plan.hash, timing_source: 'samples',
    start: index ? 1.3 : 0, end: index ? 2.3 : 1 }));
  assert.deepEqual(speechTimingErrors(plan, cues), []);
  assert.ok(speechTimingErrors(plan, cues.slice(1)).length);
  assert.ok(speechTimingErrors(plan, cues.map((cue) => ({ ...cue, timing_source: 'estimated' }))).length);
  assert.ok(speechTimingErrors(plan, [cues[0], { ...cues[1], start: 1.1 }]).length);
  assert.ok(speechTimingErrors(plan, [cues[0], { ...cues[1], text: '错位的词。' }]).length);
  assert.notEqual(buildSpeechPlan('第一个单元，第二个单元。', { clause_gap: 0.4 }).hash, plan.hash);
  const changed = structuredClone(plan);
  changed.units[1].pause_before_s = 0.1;
  assert.ok(speechTimingErrors(changed, cues).length);
});

test('语义字幕逐单元绑定完整起止时间，不接受看似同刻起步的错误版本', () => {
  const voiceTiming = [{ start: 0, end: 1, text: '完整短句。', unit_id: 'u1',
    speech_plan_hash: 'hash', timing_source: 'samples' }];
  const subtitle = { start: 0, end: 1, zh: '完整短句', unit_id: 'u1', speech_plan_hash: 'hash' };
  const check = (subTiming) => subtitleSyncErrors({ voiceTiming, subTiming });
  assert.deepEqual(check([subtitle]), []);
  for (const changed of [{ ...subtitle, end: 0.5 }, { ...subtitle, unit_id: 'u2' },
    { ...subtitle, zh: '错位短句' }, { ...subtitle, speech_plan_hash: 'old' }]) {
    assert.ok(check([changed]).length);
  }
  assert.ok(check([]).length);
});

test('长字幕只在显示层换行，保持语义单元的完整时间窗', () => {
  const ass = buildAss([{ start: 1.234, end: 4.567, unit_id: 'u1',
    zh: '这是一个超过字幕行长但需要完整保留时间窗的语义单元' }],
  { width: 720, height: 1280, zhMaxChars: 12, zhMaxLines: 2 });
  const events = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.equal(events.length, 1);
  assert.ok(events[0].includes('0:00:01.23,0:00:04.57'));
  assert.equal(events[0].split('\\N').length, 2);
});

test('独立短单元不被闪烁过滤吞掉，开场遮挡仍生效', () => {
  const cue = { start: 0, end: 0.25, unit_id: 'u1', zh: '挺好' };
  assert.ok(buildAss([cue]).includes(',ZH,'));
  assert.equal(buildAss([cue], { suppress: [[0, 0.25]] }).includes(',ZH,'), false);
});
