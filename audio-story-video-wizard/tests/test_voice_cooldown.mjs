import test from 'node:test';
import assert from 'node:assert/strict';
import { voiceCooldown } from '../cli/lib/commands.mjs';

test('冷却默认 15 秒，参数优先于环境变量', () => {
  const previous = process.env.GLM_VOICE_COOLDOWN;
  delete process.env.GLM_VOICE_COOLDOWN;
  try {
    assert.equal(voiceCooldown({ flags: {} }), 15);
    process.env.GLM_VOICE_COOLDOWN = '0';
    assert.equal(voiceCooldown({ flags: {} }), 0);
    assert.equal(voiceCooldown({ flags: { cooldown: '30' } }), 30);
  } finally {
    if (previous === undefined) delete process.env.GLM_VOICE_COOLDOWN;
    else process.env.GLM_VOICE_COOLDOWN = previous;
  }
});

test('拒绝缺值、负数和超过 120 秒', () => {
  for (const cooldown of [true, '-1', '121', 'abc']) {
    assert.throws(() => voiceCooldown({ flags: { cooldown } }), /0~120/);
  }
});
