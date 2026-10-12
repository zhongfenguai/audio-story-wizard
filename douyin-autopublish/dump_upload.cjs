/**
 * 登录后：抓取上传页真实 DOM 结构，定位稳定选择器。
 * 产出 out/upload_dom.json，供 upload.cjs 使用。
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { OUT, UPLOAD_URL } = require('./lib/config.cjs');

(async () => {
  const browser = await connect();

  const auth = await getAuthCookies(browser);
  if (!auth.length) {
    console.log('NOT_LOGGED_IN');
    await browser.disconnect();
    process.exit(3);
  }
  console.log('AUTH', auth.map((c) => c.name).join(','));

  const page = await getCreatorPage(browser);
  await page.goto(UPLOAD_URL, { waitUntil: 'networkidle2', timeout: 90000 });
  await new Promise((r) => setTimeout(r, 6000));

  const data = await page.evaluate(() => {
    const desc = (el) => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        type: el.getAttribute('type') || '',
        accept: el.getAttribute('accept') || '',
        placeholder: el.getAttribute('placeholder') || '',
        cls: String(el.className || '').slice(0, 70),
        text: (el.innerText || '').trim().slice(0, 40),
        w: Math.round(r.width), h: Math.round(r.height),
        visible: r.width > 0 && r.height > 0,
      };
    };

    return {
      url: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 2500),
      fileInputs: Array.from(document.querySelectorAll('input[type=file]')).map(desc),
      textInputs: Array.from(document.querySelectorAll('input[type=text], input:not([type]), textarea'))
        .map(desc).filter((d) => d.visible),
      buttons: Array.from(document.querySelectorAll('button, [role=button], div[class*=button], div[class*=Button], div[class*=btn]'))
        .map(desc).filter((d) => d.visible && d.text),
      contentEditable: Array.from(document.querySelectorAll('[contenteditable=true]')).map(desc),
    };
  });

  fs.writeFileSync(path.join(OUT, 'upload_dom.json'), JSON.stringify(data, null, 2));

  console.log('URL', data.url);
  console.log('TITLE', data.title);
  console.log('FILE_INPUTS', JSON.stringify(data.fileInputs, null, 2));
  console.log('TEXT_INPUTS', JSON.stringify(data.textInputs, null, 2));
  console.log('BUTTONS', JSON.stringify([...new Set(data.buttons.map((b) => b.text))], null, 2));
  console.log('CONTENTEDITABLE', JSON.stringify(data.contentEditable, null, 2));
  console.log('BODY_TEXT', data.bodyText.replace(/\n+/g, ' | ').slice(0, 900));

  await page.screenshot({ path: path.join(OUT, 'upload_page.png') });
  console.log('SCREENSHOT', path.join(OUT, 'upload_page.png'));

  await browser.disconnect();
})().catch((e) => { console.error('DUMP_FAILED', e.message); process.exit(1); });
