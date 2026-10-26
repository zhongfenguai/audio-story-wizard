import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { visualPlan } from '../cli/lib/assets.mjs';
import { cmdCheck } from '../cli/lib/commands.mjs';
import { run } from '../cli/lib/project.mjs';
import { ffmpegBin, buildAss } from '../cli/lib/media.mjs';
import { recordPreviewBuild, previewInputs } from '../cli/lib/artifact-contract.mjs';

test('visualPlan: 模式显式选择、数量门槛和遗留候选保持一致', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-inv-test-'));
  const config = (mode) => fs.writeFileSync(path.join(tmp, 'episode.yaml'), `visual:\n  mode: ${mode}\n`);
  const put = (dir, name) => { fs.mkdirSync(path.join(tmp, dir), {recursive:true}); fs.writeFileSync(path.join(tmp, dir, name), name); };
  try {
    config('hybrid');
    put('assets/covers', '01.jpg'); put('assets/covers', '02.jpg');
    put('visual/clips', '01.mp4');
    for (let i = 0; i < 9; i++) put('visual/images', `${i}.jpg`);
    assert.equal(visualPlan(tmp).ok, false);
    put('visual/images', '9.jpg');
    assert.equal(visualPlan(tmp).ok, true);
    put('visual/clips', '02.mp4');
    assert.equal(visualPlan(tmp).ok, false, '混合模式不能静默忽略第二条视频');
    for (let i = 3; i <= 5; i++) put('visual/clips', `0${i}.mp4`);
    config('video');
    let inv = visualPlan(tmp);
    assert.equal(inv.ok, true);
    assert.equal(inv.selectedClips.length, 5);
    assert.equal(inv.selectedImages.length, 0, '视频模式忽略摄影候选');
    fs.writeFileSync(path.join(tmp, 'episode.yaml'), 'title: 示例\n');
    assert.ok(visualPlan(tmp).errors.some((e) => e.includes('缺少 visual.mode')));
    config('static');
    inv = visualPlan(tmp);
    assert.equal(inv.ok, true);
    assert.equal(inv.selectedClips.length, 0);
  } finally { fs.rmSync(tmp, { recursive:true, force:true }); }
});

test('cmdCheck: 对 ep >= 28 检查账号底座基线(1080x1920, 呼吸推拉, 1动+10静素材构成)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-guard-test-'));
  try {
    const rendersDir = path.join(tmp, 'renders');
    const audioDir = path.join(tmp, 'audio');
    const subDir = path.join(tmp, 'subtitles');
    const clipsDir = path.join(tmp, 'visual', 'clips');
    const imagesDir = path.join(tmp, 'visual', 'images');
    const coversDir = path.join(tmp, 'assets', 'covers');
    fs.mkdirSync(rendersDir, { recursive: true });
    fs.mkdirSync(audioDir, { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(clipsDir, { recursive: true });
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(coversDir, { recursive: true });

    // 书封
    fs.writeFileSync(path.join(coversDir, '01_活着.jpg'), 'fake');
    fs.writeFileSync(path.join(coversDir, '02_活着.jpg'), 'fake');

    // 配音与字幕 timing
    fs.writeFileSync(path.join(audioDir, 'ep030.timing.json'), JSON.stringify([
      { zh: '今天分享的是', start: 0.1, end: 1.5, text: '今天分享的是' },
      { zh: '活着这本书', start: 1.6, end: 3.5, text: '活着这本书' },
      { zh: '人是为了活着本身而活着的', start: 3.6, end: 5.5, text: '人是为了活着本身而活着的' },
    ]));
    fs.writeFileSync(path.join(subDir, 'ep030.timing.json'), JSON.stringify([
      { zh: '今天分享的是', start: 0.1, end: 1.5 },
      { zh: '活着这本书', start: 1.6, end: 3.5 },
      { zh: '人是为了活着本身而活着的', start: 3.6, end: 5.5 },
    ]));
    fs.writeFileSync(path.join(subDir, 'ep030.ass'), `
[Script Info]
Title: ep030
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.10,0:00:01.50,Default,,0,0,0,,{\\t(0,50,\\alpha&H00&)}今天分享的是
Dialogue: 0,0:00:01.60,0:00:03.50,Default,,0,0,0,,{\\t(0,50,\\alpha&H00&)}活着这本书
Dialogue: 0,0:00:03.60,0:00:05.50,Default,,0,0,0,,{\\t(0,50,\\alpha&H00&)}人是为了活着本身而活着的
`);

    fs.writeFileSync(path.join(tmp, 'SCRIPT.md'), `
# 脚本
标题: 《活着》余华经典
正文...
`);

    // 1. 测试违规：ep030 采用 720x1280, 9:16 满铺, zoom [1.05, 1.12], 且纯视频 2 段 (0 张静图)
    fs.writeFileSync(path.join(tmp, 'episode.yaml'), `
episode: ep030
title: 活着
visual:
  canvas: 720x1280
  content_ratio: '9:16'
  zoom: [1.05, 1.12]
  intro_slogan: 今天分享的是
  bookplate: false
publish:
  title: 《活着》
  tags:
    - 活着
`);

    // 生成 720x1280 预览视频与音频
    const preview = path.join(rendersDir, 'preview.mp4');
    run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '7', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', preview]);
    recordPreviewBuild(tmp, previewInputs(tmp));

    const audioMp3 = path.join(audioDir, 'ep030.mp3');
    run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '5.5', audioMp3]);

    // 放 2 段伪视频，0 张静图
    run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30', '-t', '1', path.join(clipsDir, 'clip1.mp4')]);
    run(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30', '-t', '1', path.join(clipsDir, 'clip2.mp4')]);

    const loggedWarns = [];
    const mockLog = {
      info: () => {},
      warn: (msg) => loggedWarns.push(msg),
      err: () => {},
      ok: () => {},
      budget: {},
    };

    cmdCheck(tmp, { flags: {} }, mockLog);

    // 验证账号底座违规提醒
    assert.ok(loggedWarns.some((w) => w.includes('偏离账号底座标准 1080x1920')), '应警告 720x1280 画布');
    assert.ok(loggedWarns.some((w) => w.includes('画面比例 content_ratio 为 9:16')), '应警告 9:16 满屏无黑边');
    assert.ok(loggedWarns.some((w) => w.includes('偏离账号呼吸感基线 [1.00, 1.04]')), '应警告 zoom 幅度超标');
    assert.ok(!loggedWarns.some((w) => w.includes('建议首镜保留')), '全视频是正式模式，不要求改为混合素材');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('watermark: buildAss 默认生成对标双行品牌水印(WM_EN, WM_ZH)，且支持关停与告警', () => {
  const cues = [{ start: 0, end: 5, zh: '他在大街上哭得像个孩子', unit_id: 'u1' }];
  const assDefault = buildAss(cues, { width: 1080, height: 1920, watermark: true, title: '《活着》', author: '余华/著', duration: 30 });

  assert.ok(assDefault.includes('Style: WM_EN,'), '应包含 WM_EN 英文水印样式');
  assert.ok(assDefault.includes('Style: WM_ZH,'), '应包含 WM_ZH 中文水印样式');
  assert.ok(assDefault.includes('— SAMPLE READS BOOKS —'), '应包含默认英文品牌水印');
  assert.ok(assDefault.includes('内容书评感悟 ｜ 示例账号'), '应包含默认中文栏目背书');
  assert.ok(assDefault.includes('pos(540,1440)'), '中文动态字幕应上移让位到 y=1440');
  assert.ok(assDefault.includes('pos(540,1526)'), '英文品牌水印应在 y=1526');
  assert.ok(assDefault.includes('pos(540,1590)'), '中文品牌背书应在 y=1590');

  // 关闭水印
  const assNoWm = buildAss(cues, { width: 1080, height: 1920, watermark: false, duration: 30 });
  assert.equal(assNoWm.includes('Style: WM_EN,'), false);
  assert.equal(assNoWm.includes('— SAMPLE READS BOOKS —'), false);
  // 未开启水印时中文字幕回到旧位 1920 - 355 = 1565
  assert.ok(assNoWm.includes('pos(540,1565)'), '关水印后中文字幕回到 y=1565');
});

