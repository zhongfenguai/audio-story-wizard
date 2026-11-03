import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultEpisode, SKILL_ROOT } from '../cli/lib/project.mjs';
import { introLayout } from '../cli/lib/media.mjs';

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-drop-'));
  fs.mkdirSync(path.join(root, 'assets', 'covers'), { recursive: true });
  const pool = path.join(SKILL_ROOT, 'assets', 'bookplates');
  const first = fs.readdirSync(pool).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort()[0];
  fs.copyFileSync(path.join(pool, first), path.join(root, 'assets', 'covers', `01_测试书${path.extname(first)}`));
  return root;
}

const CUES = [
  { start: 0.0, end: 2.9, zh: '这得是攒了多少失望，才攒出这份清醒。' },
  { start: 3.3, end: 4.3, zh: '今天分享的是。' },
  { start: 6.5, end: 7.2, zh: '《测试书》。' },
  { start: 7.9, end: 10.0, zh: '最近刷到一句很戳的话。' },
];

function ep(style) {
  const e = defaultEpisode('ep999', '测试');
  e.book = { name: '测试书', author: '测试作者' };
  e.visual.intro_slogan = '今天分享的是';
  e.visual.intro_style = style;
  if (style === 'classic') {
    e.visual.flash_covers = 12;
    e.visual.flash_slot_s = 0.10;
    e.visual.flash_black_s = 0.2;
  }
  return e;
}

test('drop 模式：8 张别人的书 + 本集书单独落版，无黑场，栏目语压在轮盘上', () => {
  const root = tempRoot();
  const e = ep('drop');
  Object.assign(e.visual, {
    flash_covers: 8,
    flash_slots: [0.13, 0.13, 0.13, 0.17, 0.17, 0.16, 0.20, 0.24],
    flash_black_s: 0,
    flash_hold_s: 2.7,
    intro_card_fade_s: 0,
    intro_card_linger_s: 0,
  });
  const l = introLayout(root, e, 'ep999', { cues: CUES });
  assert.equal(l.dropMode, true);
  assert.equal(l.sloganMerged, true);
  assert.equal(l.covers.length, 8);
  assert.ok(l.ownCover.includes('测试书'), `ownCover=${l.ownCover}`);
  assert.equal(l.flashSlots.length, 8);
  assert.equal(l.black, 0);
  assert.equal(l.xf, 0);
  assert.equal(l.flashAt, l.leadS);
  assert.equal(l.sloganS > 0, true, '栏目语仍在旁白流里');
  assert.ok(Math.abs(l.flashRaw - (3 * 0.13 + 2 * 0.17 + 0.16 + 0.20 + 0.24)) <= 0.02,
    `flashRaw=${l.flashRaw}`);
  assert.ok(Math.abs(l.headS - (l.leadS + l.flashRaw + l.holdTarget)) < 1e-6,
    `headS=${l.headS}`);
});

test('classic 模式不变：12 张含本集书末张，栏目语后 0.45s 起闪', () => {
  const root = tempRoot();
  const e = ep('classic');
  const cues = [
    { start: 0.0, end: 1.2, zh: '今天分享的是。' },
    { start: 1.2, end: 3.8, zh: '《测试书》。' },
  ];
  const l = introLayout(root, e, 'ep999', { cues });
  assert.equal(l.dropMode, false);
  assert.equal(l.sloganMerged, false);
  assert.equal(l.covers.length, 12);
  assert.ok(l.covers[l.covers.length - 1].includes('测试书'));
  assert.equal(l.flashAt, l.leadS + l.sloganS + l.cardLingerS);
  assert.equal(l.black, 0.2);
});
