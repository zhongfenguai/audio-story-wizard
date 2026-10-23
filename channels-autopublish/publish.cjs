/**
 * 视频号填表（半自动第一段）—— 上传 + 填表 + 勾「视频标注=含AI生成内容」，**停在预览**。
 * 发表由人工跑 do_publish.cjs（两段式，别合并）。
 *
 *   node publish.cjs --spec spec/ep014.json [--account "可燃冰冰冰-"]
 *
 * spec JSON：{ video, desc, shortTitle, markTag, cover? }
 *   有 hook / book / body / tags 时，短标题和描述由 autopublish/copy.cjs 派生，手写值不一致就停。
 *   - desc 里直接写 #话题（视频号话题是描述内联的）
 *   - shortTitle 有 16 字上限，且不能有逗号
 *   - 封面默认用视频所在集的 renders/cover_vertical.jpg
 *   - 填表结束前会把位置改成「不显示位置」
 */
const fs = require('fs');
const path = require('path');
const { connect, getPostPage, openPostPage, setFileInput } = require('./lib/cdp.cjs');
const { sleep, safeScreenshot } = require('./lib/ui.cjs');
const { setSchedule } = require('./lib/schedule.cjs');
const { readForm, formErrors } = require('./lib/form.cjs');
const { setCover } = require('./lib/cover.cjs');
const {captureMediaEvidence,assertMediaEvidence}=require('../autopublish/media-evidence.cjs');
const { clearLocation } = require('./lib/location.cjs');
const { resolveChannelsSpec } = require('../autopublish/copy.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME, FINDER_ID } = require('./lib/config.cjs');

function argOf(name) {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const SPEC_PATH = argOf('--spec');
if (!SPEC_PATH || SPEC_PATH === true) {
  console.error('SPEC_REQUIRED 用法：node publish.cjs --spec spec/ep014.json [--account "..."]');
  process.exit(2);
}
const SPEC = resolveChannelsSpec(JSON.parse(fs.readFileSync(path.resolve(SPEC_PATH), 'utf8')));
// 流水线代码版本变化会让历史预览记录「过期」；仅此项可显式放行，素材指纹与封面绑定照旧强校验。
const ACCEPT_STALE_PREVIEW = process.argv.includes('--accept-stale-preview');
const VIDEO_ABS = path.resolve(SPEC.video);
if (!fs.existsSync(VIDEO_ABS) || !fs.statSync(VIDEO_ABS).isFile()) throw new Error('VIDEO_NOT_FOUND ' + VIDEO_ABS);
if (!SPEC.desc || typeof SPEC.desc !== 'string') throw new Error('DESC_REQUIRED');
if (!SPEC.shortTitle) throw new Error('SHORT_TITLE_REQUIRED');
if ([...SPEC.shortTitle].length > 16) throw new Error('SHORT_TITLE_TOO_LONG 上限 16 字');

function findVerticalCover(video) {
  if (SPEC.cover) {
    const explicit = path.resolve(SPEC.cover);
    return fs.existsSync(explicit) ? explicit : null;
  }
  let current = path.dirname(path.resolve(video));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(current, 'episode.yaml'))) {
      const vertical = path.join(current, 'renders', 'cover_vertical.jpg');
      return fs.existsSync(vertical) ? vertical : null;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

(async () => {
  const selectedCover=findVerticalCover(VIDEO_ABS);
  const mediaEvidence=await captureMediaEvidence(VIDEO_ABS,[selectedCover],{requiredDirections:['vertical'],allowStalePreview:ACCEPT_STALE_PREVIEW});
  fs.mkdirSync(OUT, { recursive: true });
  console.log('─'.repeat(52));
  console.log(`  填表（不发表）：${ACCOUNT_NAME}   finderId ${FINDER_ID}   端口 ${ACCOUNT.port}`);
  console.log(`  视频：${VIDEO_ABS}`);
  console.log('─'.repeat(52));

  const browser = await connect();
  const page = await getPostPage(browser);
  const formFrame = await openPostPage(page);
  console.log('PAGE', page.url());
  const curFrame = () => formFrame;
  const fr0 = curFrame();
  console.log('FORM_FRAME', fr0.url());

  // 只关「我知道了」；⚠️ 绝不点「取消」——人工拖入的视频会被一起丢掉
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(600);
  await fr0.evaluate(() => {
    const b = [...document.querySelectorAll('button, div, span')].find((e) => (e.innerText || '').trim() === '我知道了');
    if (b) b.click();
  }).catch(() => {});
  await sleep(800);

  // 等页面初始化完成（toast「页面初始化中」消失）
  for (let i = 0; i < 30; i++) {
    const initing = await curFrame().evaluate(() => document.body.innerText.includes('页面初始化中')).catch(() => true);
    if (!initing) break;
    await sleep(1500);
  }
  console.log('PAGE_READY');

  // ---------- 1. 上传视频 ----------
  // 视频号用 antd `<Upload drag>`。点隐藏 input → 系统选择框 → accept 即可（2026-10-10 实测有效：
  // 日志出 `视频URL变化 blob: → finder.video.qq.com`、请求见 POST .../post/post_clip_video）。
  // ⚠️ 判据**不能**看 input.files（antd 读完即重置为 0，会把成功误判成失败）；
  //    要看「上传框占位文案消失 / 出现 <video>」。
  // 判据**只看「上传框占位文案」**：空表单 = 有占位（true）；上传成功后占位消失（false）。
  // ⚠️ 绝不要用 <video> 计数判空 —— 空表单偶尔也有 video 元素（假阳性，2026-10-10 曾把整段上传跳过）。
  const isEmpty = async () => curFrame()
    .evaluate(() => document.body.innerText.includes('上传时长8小时内'))
    .catch(() => true);

  // 等表单回到空（SPA 有时残留上一集状态）
  for (let i = 0; i < 8; i++) { if (await isEmpty()) break; await sleep(2000); }
  if (!(await isEmpty())) {
    console.error('FORM_NOT_EMPTY 上传框非空（疑似残留上一集视频），跳过本集以免串视频');
    process.exit(4);
  }

  let uploaded = false;
  for (let attempt = 0; attempt < 3 && !uploaded; attempt++) {
    const fr = curFrame();
    const fired = fr ? await setFileInput(page, fr, 'input[type=file]', VIDEO_ABS) : false;
    console.log('SET_FILE attempt', attempt, fired ? 'chooser-accepted' : 'no-chooser');
    for (let i = 0; i < 12 && !uploaded; i++) {
      await sleep(5000);
      const empty = await isEmpty();
      console.log('WAIT_UPLOAD', attempt, i, 'empty=' + empty);
      if (!empty) uploaded = true;
    }
  }
  if (!uploaded) {
    console.error('NEED_MANUAL_UPLOAD 自动上传没成功 —— 请把视频拖进页面左边那个「+」上传框，再重跑本命令。');
    console.error('  （视频：' + VIDEO_ABS + '）');
    process.exit(3);
  }
  console.log('UPLOAD_DONE');
  await sleep(4000);

  // ---------- 2. 视频描述 ----------
  const descSet = await curFrame().evaluate((t) => {
    const ed = document.querySelector('.input-editor');
    if (!ed) return 'NO_EDITOR';
    ed.focus();
    ed.textContent = '';
    document.execCommand('insertText', false, t);
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    return 'SET len=' + (ed.textContent || '').length;
  }, SPEC.desc);
  console.log('DESC', descSet);
  await sleep(1200);

  // ---------- 3. 短标题（≤16 字） ----------
  if (SPEC.shortTitle) {
    if (SPEC.shortTitle.length > 16) console.log('TITLE_TOO_LONG spec.shortTitle =', SPEC.shortTitle.length, '字（上限 16）');
    const titleSet = await curFrame().evaluate((t) => {
      const inp = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('短标题'));
      if (!inp) return 'NO_TITLE_INPUT';
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, t);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return 'SET len=' + inp.value.length;
    }, SPEC.shortTitle);
    console.log('SHORT_TITLE', titleSet);
    await sleep(1000);
  }

  // ---------- 4. 视频标注 = 含AI生成内容 ----------
  // ⚠️ 点完必须**回读下拉显示值**：重跑时该值会被重置，单次点击可能不生效（2026-10-10 实测）。
  const markWant = SPEC.markTag || '含AI生成内容';
  const markShown = () => curFrame().evaluate(() => {
    const d = document.querySelector('.mark-tag-select .select-display');
    return d ? (d.innerText || '').trim() : null;
  }).catch(() => null);

  let markOk = false;
  for (let a = 0; a < 4 && !markOk; a++) {
    await curFrame().evaluate(() => {
      const sel = document.querySelector('.mark-tag-select .select-display') || document.querySelector('.mark-tag-select');
      if (sel) sel.click();
    });
    await sleep(1000);
    const res = await curFrame().evaluate((want) => {
      const opts = [...document.querySelectorAll('.mark-tag-options div, .mark-tag-options span')]
        .filter((e) => (e.innerText || '').trim() === want);
      if (!opts.length) return 'OPTION_NOT_FOUND';
      (opts.find((e) => e.children.length === 0) || opts[0]).click();
      return 'CLICKED';
    }, markWant);
    await sleep(1000);
    const shown = await markShown();
    console.log('MARK_TAG', a, res, '→ shown=', shown);
    markOk = shown === markWant;
  }
  if (!markOk) throw new Error('MARK_TAG_FAILED 视频标注回读与目标不符');

  // ---------- 5. 定时发表（错峰用） ----------
  let schedRes = null;
  if (SPEC.schedule) {
    const cdp = await page.createCDPSession();
    try { schedRes = await setSchedule(cdp, SPEC.schedule); }
    finally { await cdp.detach(); }
    console.log('SCHEDULE', JSON.stringify(schedRes));
    if (!schedRes.ok) throw new Error('SCHEDULE_FAILED 回读与目标不符，停止填表');
  }

  // ---------- 6. 竖封面 + 不显示位置 ----------
  // 预览必须已经包含最终封面和「不显示位置」。
  const coverPath = selectedCover;
  if (!coverPath) throw new Error('COVER_REQUIRED 需要 renders/cover_vertical.jpg，或在 spec 里给 cover');
  const cdp = await page.createCDPSession();
  let readback;
  let coverRes;
  let locationRes;
  try {
    coverRes = await setCover(cdp, coverPath);
    console.log('COVER', JSON.stringify(coverRes));
    if (!coverRes.ok) throw new Error('COVER_FAILED 竖封面未生效 ' + (coverRes.reason || ''));
    locationRes = await clearLocation(cdp);
    console.log('LOCATION', JSON.stringify(locationRes));
    if (!locationRes.ok) throw new Error('NOLOCATION_FAILED 位置没改成不显示位置');

    const until = Date.now() + 120000;
    do {
      readback = await readForm(cdp);
      if (readback.videoReady && !readback.publishDisabled) break;
      await sleep(1000);
    } while (Date.now() < until);
  } finally { await cdp.detach(); }
  const errors = formErrors(readback, SPEC, { requireNoLocation: true });
  if (errors.length) throw new Error('FORM_VERIFY_FAILED ' + errors.join(','));
  console.log('READBACK', JSON.stringify(readback, null, 2));

  await safeScreenshot(page, path.join(OUT, 'publish_preview.png'));
  await assertMediaEvidence(mediaEvidence, {allowStalePreview:ACCEPT_STALE_PREVIEW});
  fs.writeFileSync(path.join(OUT, 'form_check.json'), JSON.stringify({ account: ACCOUNT_NAME, at: new Date().toISOString(), spec: SPEC, cover: coverPath, coverRes, locationRes, schedRes, readback, mediaEvidence }, null, 2));

  console.log('');
  console.log('READY_TO_PUBLISH（停在预览，未发表）');
  console.log('  核对 out/publish_preview.png，确认后跑： node do_publish.cjs --account "' + ACCOUNT_NAME + '"');
  process.exit(0);
})().catch((e) => { console.error('PUBLISH_FAILED', e.message); process.exit(1); });
