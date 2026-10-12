/**
 * 阶段A：注入视频文件 -> 等待进入「编辑页」-> 抓取编辑页 DOM
 * 用法: node upload_inject.cjs <video绝对路径>
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { OUT, UPLOAD_URL } = require('./lib/config.cjs');

const VIDEO = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!VIDEO || !fs.existsSync(VIDEO)) {
    console.error('VIDEO_NOT_FOUND', VIDEO);
    process.exit(1);
  }
  const browser = await connect();
  const auth = await getAuthCookies(browser);
  if (!auth.length) { console.log('NOT_LOGGED_IN'); await browser.disconnect(); process.exit(3); }

  const page = await getCreatorPage(browser);
  await page.goto(UPLOAD_URL, { waitUntil: 'networkidle2', timeout: 90000 });
  await sleep(4000);

  const before = page.url();
  console.log('BEFORE_UPLOAD_URL', before);

  // 稳定入口：accept 含 video 的 file input（页面上唯一）
  const SEL = 'input[type=file][accept*="video"]';
  await page.waitForSelector(SEL, { timeout: 30000 });
  const input = await page.$(SEL);
  await input.uploadFile(VIDEO);
  console.log('FILE_INJECTED', VIDEO, `(${(fs.statSync(VIDEO).size / 1048576).toFixed(2)} MB)`);

  // 等待跳转到编辑页
  let editUrl = before;
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    const u = page.url();
    if (u !== before) { editUrl = u; break; }
    if (i % 5 === 4) console.log(`... waiting edit page ${i * 2}s url=${u}`);
  }
  console.log('EDIT_URL', editUrl);
  await sleep(5000);

  const data = await page.evaluate(() => {
    const desc = (el) => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        type: el.getAttribute('type') || '',
        placeholder: el.getAttribute('placeholder') || '',
        cls: String(el.className || '').slice(0, 70),
        text: (el.innerText || '').trim().slice(0, 30),
        w: Math.round(r.width), h: Math.round(r.height),
        visible: r.width > 0 && r.height > 0,
      };
    };
    return {
      url: location.href,
      bodyText: document.body.innerText.slice(0, 3000),
      inputs: Array.from(document.querySelectorAll('input')).map(desc).filter((d) => d.visible),
      textareas: Array.from(document.querySelectorAll('textarea')).map(desc),
      contentEditable: Array.from(document.querySelectorAll('[contenteditable=true]')).map(desc),
      buttons: Array.from(document.querySelectorAll('button, [role=button], div[class*=button], div[class*=Button], div[class*=btn]'))
        .map(desc).filter((d) => d.visible && d.text),
    };
  });

  fs.writeFileSync(path.join(OUT, 'edit_dom.json'), JSON.stringify(data, null, 2));
  console.log('EDIT_BODY_TEXT', data.bodyText.replace(/\n+/g, ' | ').slice(0, 1200));
  console.log('EDIT_INPUTS', JSON.stringify(data.inputs, null, 2));
  console.log('EDIT_TEXTAREAS', JSON.stringify(data.textareas, null, 2));
  console.log('EDIT_CONTENTEDITABLE', JSON.stringify(data.contentEditable, null, 2));
  console.log('EDIT_BUTTONS', JSON.stringify([...new Set(data.buttons.map((b) => b.text))]));

  await page.screenshot({ path: path.join(OUT, 'edit_page.png') });
  console.log('SCREENSHOT', path.join(OUT, 'edit_page.png'));

  await browser.disconnect();
})().catch((e) => { console.error('INJECT_FAILED', e.message); process.exit(1); });
