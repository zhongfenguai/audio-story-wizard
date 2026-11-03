import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { coverSelectionErrors, renderFrameCovers, renderFrameCandidates, resolveFrameCrop } from '../cli/lib/frame-cover.mjs';
import { introPresentation } from '../cli/lib/media.mjs';
import { COVER_SPECS } from '../cli/lib/cover-output.mjs';
import { buildCoverAss } from '../cli/lib/cover.mjs';
import { previewInputs, fingerprint } from '../cli/lib/artifact-contract.mjs';
import { cmdCheck } from '../cli/lib/commands.mjs';

test('introPresentation: 仅当书封数 > 1 时计算快闪窗口，精准对应开场轮播', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-guard-test-'));
  try {
    const coversDir = path.join(tmp, 'assets', 'covers');
    fs.mkdirSync(coversDir, { recursive: true });
    const subDir = path.join(tmp, 'subtitles');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, 'ep099.timing.json'), JSON.stringify([
      { zh: '今天分享的是', start: 1.0, end: 2.5 },
    ]));

    const ep = {
      book: {name:'示例'},
      episode: 'ep099',
      visual: {
        intro_style: 'classic',
        intro_slogan: '今天分享的是',
        intro_lead_s: 1.0,
        intro_slogan_s: 1.5,
        intro_word_s: 0.5,
        flash_slot_s: 0.22,
        flash_xfade_s: 0.06,
        flash_black_s: 0.2,
      },
    };

    // <= 1 本书封时返回 null
    assert.equal(introPresentation(tmp, ep, ep.episode).hasFlash, false);

    fs.writeFileSync(path.join(coversDir, '01.jpg'), 'fake');
    assert.equal(introPresentation(tmp, ep, ep.episode).hasFlash, false);

    // 2 本以上书封时计算窗口
    fs.writeFileSync(path.join(coversDir, '02.jpg'), 'fake');
    fs.writeFileSync(path.join(coversDir, '03.jpg'), 'fake');

    fs.mkdirSync(path.join(tmp, 'visual', 'clips'), {recursive:true});
    fs.writeFileSync(path.join(tmp, 'visual', 'clips', 'intro.mp4'), 'fixture');
    const win = introPresentation(tmp, ep, ep.episode);
    assert.ok(win);
    // flashStart = lead(1.0) + slogan(1.5) + cardLinger(0.45) + word(0.5) = 3.45s
    assert.equal(win.flashStart, 3.45);
    // count = 3, slot 0.22 在 30fps 取整为 7 帧, flashRaw = 0.7667 + black 0.2 = 0.9667
    // flashEnd = 3.45 + 0.9667 = 4.2167
    assert.equal(Math.round(win.flashEnd * 100) / 100, 4.22);
    assert.equal(win.bookplateStart, win.flashEnd);
    // 书封段 = 快闪结束 + 识别段书封停留(flash_hold_s 1.8) + 开场溶解(intro_dissolve_s 1.0)
    assert.equal(Math.round(win.bookCoverEnd * 100) / 100, Math.round((win.flashEnd + 1.8 + 1.0) * 100) / 100);
    assert.ok(coverSelectionErrors(tmp, ep, {vertical:{at:win.bookplateReady - 0.001}}).length);
    assert.ok(coverSelectionErrors(tmp, ep, {vertical:{at:win.bookplateReady}}).some((e)=>e.includes('书封展示段')),
      '书名卡淡入时画面仍是书封，不能当封面');
    assert.ok(coverSelectionErrors(tmp, ep, {horizontal:{at:win.bookCoverEnd - 0.001}}).some((e)=>e.includes('书封展示段')),
      '横版同样只能用正文素材帧');
    assert.deepEqual(coverSelectionErrors(tmp, ep,
      {vertical:{at:win.bookCoverEnd}, horizontal:{at:win.bookCoverEnd}}), []);
    assert.ok(coverSelectionErrors(tmp, ep, {horizontal:{at:win.flashEnd - 0.001}}).length,
      '最后一帧快闪也不能选作封面');
    assert.equal(introPresentation(tmp, {...ep,visual:{...ep.visual,montage_s:0}}, ep.episode).hasFlash, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildCoverAss: 钩子换行规范与智能折行', () => {
  // 1. ≤ 14 字，保持单行
  const shortAss = buildCoverAss(720, 960, '', '', '短钩子文案');
  assert.ok(shortAss.includes('短钩子文案'));
  assert.ok(!shortAss.includes('\\N'));

  // 2. 显式 \\N 或换行符，规范为 \\N
  const manualAss = buildCoverAss(720, 960, '', '', '第一行文案\\N第二行文案');
  assert.ok(manualAss.includes('第一行文案\\N第二行文案'));

  const newlineAss = buildCoverAss(720, 960, '', '', "第一行文案\n第二行文案");
  assert.ok(newlineAss.includes('第一行文案\\N第二行文案'));

  // 3. > 14 字且无换行，在中心标点处自动智能换行
  const longText = '他一生卖了十一次血，只有最后一次是为了自己';
  const autoAss = buildCoverAss(720, 960, '', '', longText);
  assert.ok(autoAss.includes('他一生卖了十一次血\\N只有最后一次是为了自己'));
});

test('@render-config 剥离 cover 字段，修改封面文案不破坏成片预览验收', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-decouple-test-'));
  try {
    fs.writeFileSync(path.join(tmp, 'episode.yaml'), `
episode: ep099
title: 测试分集
visual:
  canvas: 1080x1920
audio:
  tail_s: 1.5
publish:
  title: 发布标题
`);
    const input1 = previewInputs(tmp);
    const hash1 = input1['@render-config'];

    // 修改封面钩子
    fs.writeFileSync(path.join(tmp, 'episode.yaml'), `
episode: ep099
title: 测试分集
visual:
  canvas: 1080x1920
audio:
  tail_s: 1.5
cover:
  hook: 新的封面钩子文案
publish:
  title: 发布标题
`);
    const input2 = previewInputs(tmp);
    const hash2 = input2['@render-config'];

    // 封面配置与成片渲染解耦，hash 应当完全相同
    assert.equal(hash1, hash2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('renderFrameCovers & candidates 物理拦截快闪碰撞帧', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-collision-test-'));
  try {
    const rendersDir = path.join(tmp, 'renders');
    const coversDir = path.join(tmp, 'assets', 'covers');
    const subDir = path.join(tmp, 'subtitles');
    fs.mkdirSync(rendersDir, { recursive: true });
    fs.mkdirSync(coversDir, { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });

    fs.writeFileSync(path.join(coversDir, '01_白鹿原.jpg'), 'fake');
    fs.writeFileSync(path.join(coversDir, '02_活着.jpg'), 'fake');
    fs.writeFileSync(path.join(subDir, 'ep099.timing.json'), JSON.stringify([
      { zh: '今天分享的是', start: 1.0, end: 2.0 },
    ]));

    fs.writeFileSync(path.join(tmp, 'episode.yaml'), `
episode: ep099
title: 活着
visual:
  canvas: 720x1280
  intro_style: classic
  intro_slogan: 今天分享的是
  intro_slogan_s: auto
  flash_slot_s: 0.22
  flash_xfade_s: 0.06
  flash_black_s: 0.2
publish:
  cover_style: video-frame
`);

    const preview = path.join(rendersDir, 'preview.mp4');
    // 生成 5 秒测试视频
    const { run } = await import('../cli/lib/project.mjs');
    const { ffmpegBin } = await import('../cli/lib/media.mjs');
    const { recordPreviewBuild } = await import('../cli/lib/artifact-contract.mjs');
    run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=10', '-t', '12',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', preview]);
    recordPreviewBuild(tmp, previewInputs(tmp));

    // 1. renderFrameCovers 直接选快闪区间帧 -> 报错拦截
    assert.throws(() => {
      renderFrameCovers({
        root: tmp,
        selections: {
          vertical: { at: 6.0 },
          horizontal: { at: 2.6 }, // 落在 2.45 ~ 3.03 的快闪窗内
        },
        outDir: rendersDir,
      });
    }, /horizontal 选帧秒数.*落在开场书封快闪区间/);

    // 2. renderFrameCandidates 生成候选帧 -> 自动过滤快闪与书封段，并记录原因
    const candResult = renderFrameCandidates({
      root: tmp,
      times: [0.5, 2.6, 4.0, 6.0],
    });
    assert.equal(candResult.rejected.length, 3);
    assert.equal(candResult.rejected[1].at, 2.6);
    assert.ok(candResult.rejected[1].reason.includes('落在开场书封快闪区间'));
    assert.equal(candResult.rejected[2].at, 4.0);
    assert.ok(candResult.rejected[2].reason.includes('落在片头书封展示段'));
    assert.equal(candResult.groups.length, 1);
    assert.equal(candResult.groups[0].at, 6.0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('cmdCheck: 封面快闪碰撞阻塞与单行行长/顶栏书名卡告警', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-cmdcheck-test-'));
  try {
    const rendersDir = path.join(tmp, 'renders');
    const coversDir = path.join(tmp, 'assets', 'covers');
    const subDir = path.join(tmp, 'subtitles');
    fs.mkdirSync(rendersDir, { recursive: true });
    fs.mkdirSync(coversDir, { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });

    fs.writeFileSync(path.join(coversDir, '01_白鹿原.jpg'), 'fake');
    fs.writeFileSync(path.join(coversDir, '02_活着.jpg'), 'fake');
    fs.writeFileSync(path.join(subDir, 'ep099.timing.json'), JSON.stringify([
      { zh: '今天分享的是', start: 1.0, end: 2.0 },
    ]));

    // 1. 碰撞测试：横版落在 2.6s (快闪 2.45~3.03s 内)，钩子超长 (22 字未换行)，竖版选 0.5s (早于书名卡淡入)
    fs.writeFileSync(path.join(tmp, 'episode.yaml'), `
episode: ep099
title: 活着
visual:
  canvas: 720x1280
  intro_style: classic
  intro_slogan: 今天分享的是
  intro_slogan_s: auto
  flash_slot_s: 0.22
  flash_xfade_s: 0.06
  flash_black_s: 0.2
  bookplate: true
cover:
  hook: 他一生卖了十一次血，只有最后一次是为了自己
publish:
  title: 发布标题《活着》
  tags:
    - 活着
  cover_frames:
    vertical:
      at: 0.5
    horizontal:
      at: 2.6
`);

    const preview = path.join(rendersDir, 'preview.mp4');
    const { run } = await import('../cli/lib/project.mjs');
    const { ffmpegBin } = await import('../cli/lib/media.mjs');
    const { recordPreviewBuild } = await import('../cli/lib/artifact-contract.mjs');
    run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=10', '-t', '12',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', preview]);
    recordPreviewBuild(tmp, previewInputs(tmp));

    const loggedErrors = [];
    const loggedWarns = [];
    const mockLog = {
      info: () => {},
      warn: (msg) => loggedWarns.push(msg),
      err: (msg) => loggedErrors.push(msg),
      ok: () => {},
      budget: {},
    };

    const code = cmdCheck(tmp, { flags: {} }, mockLog);
    // 应该因为快闪碰撞返回 1 (阻塞)
    assert.equal(code, 1);
    assert.ok(loggedErrors.some((e) => e.includes('落在开场书封快闪区间')));
    // 应该报单行钩子文案过长提醒
    assert.ok(loggedWarns.some((w) => w.includes('封面钩子文案单行')));
    // 应该报纯净留白建议提醒
    assert.ok(loggedWarns.some((w) => w.includes('对标账号实测 56/57 条封面保持画面纯净留白')));
    // 应该报竖版早于顶栏书名卡淡入提醒
    assert.ok(loggedErrors.some((e) => e.includes('书名卡完整淡入')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveFrameCrop: 横版封面在开启 bookplate 时智能对齐顶留白，避免截断胶囊卡', () => {
  const hSpec = COVER_SPECS.find((s) => s.name === 'horizontal');
  const vSpec = COVER_SPECS.find((s) => s.name === 'vertical');
  const info1080 = { width: 1080, height: 1920 };

  // 1. 竖版封面垂直居中：y = (1920 - 1440)/2 = 240
  const vCrop = resolveFrameCrop(info1080, vSpec, null, { bookplate: true, content_ratio: '9:16' });
  assert.equal(vCrop.x, 0);
  assert.equal(vCrop.y, 240);
  assert.equal(vCrop.w, 1080);
  assert.equal(vCrop.h, 1440);

  // 2. 横版封面当 bookplate=true 时，顶边对齐 y=240，防止腰斩 292~678px 的胶囊卡
  const hCrop = resolveFrameCrop(info1080, hSpec, null, { bookplate: true, content_ratio: '9:16' });
  assert.equal(hCrop.x, 0);
  assert.equal(hCrop.y, 240);
  assert.equal(hCrop.w, 1080);
  assert.equal(hCrop.h, 810);
  assert.equal(hCrop.y + hCrop.h, 1050); // 完整位于画布内

  // 3. 当 bookplate=false 时，横版恢复传统几何正中居中 y = (1920 - 810)/2 = 554
  const hCropNoBp = resolveFrameCrop(info1080, hSpec, null, { bookplate: false, content_ratio: '9:16' });
  assert.equal(hCropNoBp.x, 0);
  assert.equal(hCropNoBp.y, 554);
  assert.equal(hCropNoBp.w, 1080);
  assert.equal(hCropNoBp.h, 810);
});



