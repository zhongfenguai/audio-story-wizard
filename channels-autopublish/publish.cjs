/**
 * 视频号填表（半自动第一段）—— 上传 + 填表 + 勾「视频标注=含AI生成内容」，**停在预览**。
 * 发表由人工跑 do_publish.cjs（两段式，别合并）。
 *
 *   node publish.cjs --spec spec/ep014.json [--account "可燃冰冰冰-"]
 *
 * spec JSON：{ video, desc, shortTitle, markTag }
 *   - desc 里直接写 #话题（视频号话题是描述内联的）
 *   - ⚠️ shortTitle 有 **16 字上限**，超了页面报「标题超过16字限制」
 */
const fs = require('fs');
const path = require('path');
const { connect, getPostPage, waitFormFrame, setFileInput, FORM_FRAME_RE } = require('./lib/cdp.cjs');
const { sleep, safeScreenshot } = require('./lib/ui.cjs');
const { setSchedule } = require('./lib/schedule.cjs');
const { POST_URL, OUT, ACCOUNT, ACCOUNT_NAME, FINDER_ID } = require('./lib/config.cjs');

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
const SPEC = JSON.parse(fs.readFileSync(path.resolve(SPEC_PATH), 'utf8'));
const VIDEO_ABS = path.resolve(SPEC.video);

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  console.log('─'.repeat(52));
  console.log(`  填表（不发表）：${ACCOUNT_NAME}   finderId ${FINDER_ID}   端口 ${ACCOUNT.port}`);
  console.log(`  视频：${VIDEO_ABS}`);
  console.log('─'.repeat(52));

  const browser = await connect();
  // 🔴 复用同一个标签页，先回 about:blank 再进发布页 —— 保证**全新空表单**，
  //    且避免「同 URL reload」触发 beforeunload 把 CDP 会话搞卡（2026-10-10 踩过）。
  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());
  await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await sleep(500);
  await page.goto(POST_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(3000);
  console.log('PAGE', page.url());
  const curFrame = () => page.frames().find((f) => FORM_FRAME_RE.test(f.url()));
  await waitFormFrame(page);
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
  if (!markOk) console.log('MARK_TAG_FAILED 视频标注没选上，发布前必须人工补选（否则漏 AI 声明）');

  // ---------- 5. 定时发表（错峰用） ----------
  let schedRes = null;
  if (SPEC.schedule) {
    schedRes = await setSchedule(curFrame(), SPEC.schedule);
    console.log('SCHEDULE', JSON.stringify(schedRes));
    if (!schedRes.ok) console.log('SCHEDULE_FAILED 定时没设上（回读 != 目标），发布前必须人工补设');
  }

  // ---------- 5. 回读 ----------
  const readback = await curFrame().evaluate(() => {
    const ed = document.querySelector('.input-editor');
    const title = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('短标题'));
    const mark = document.querySelector('.mark-tag-select');
    const radios = [...document.querySelectorAll('input[type=radio]')].map((r) => ({ v: r.value, checked: r.checked }));
    const btns = [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean);
    const txt = document.body.innerText;
    return {
      desc: ed ? (ed.textContent || '').slice(0, 220) : null,
      descLen: ed ? (ed.textContent || '').length : null,
      shortTitle: title ? title.value : null,
      titleWarn: (txt.match(/标题(超过\d+字限制|包含特殊字符[^\n]{0,40})/) || [])[0] || null,
      markTagDisplay: mark ? (mark.querySelector('.select-display') ? (mark.querySelector('.select-display').innerText || '').trim() : null) : null,
      radios,
      hasPublish: btns.includes('发表'),
      hasDraft: btns.includes('保存草稿'),
      videoCount: document.querySelectorAll('video').length,
    };
  });
  console.log('READBACK', JSON.stringify(readback, null, 2));

  await safeScreenshot(page, path.join(OUT, 'publish_preview.png'));
  fs.writeFileSync(path.join(OUT, 'form_check.json'), JSON.stringify({ account: ACCOUNT_NAME, at: new Date().toISOString(), spec: SPEC, schedRes, readback }, null, 2));

  console.log('');
  console.log('READY_TO_PUBLISH（停在预览，未发表）');
  console.log('  核对 out/publish_preview.png，确认后跑： node do_publish.cjs --account "' + ACCOUNT_NAME + '"');
  process.exit(0);
})().catch((e) => { console.error('PUBLISH_FAILED', e.message); process.exit(1); });
