/** 诊断：定位真实二维码元素 */
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const fs = require('fs');
const path = require('path');
const { OUT, LOGIN_URL } = require('./lib/config.cjs');

(async () => {
  const browser = await connect();
  const page = await getCreatorPage(browser);
  await page.goto(LOGIN_URL, { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 4000));

  const dump = await page.evaluate(() => {
    const rows = [];
    const push = (el, kind) => {
      const r = el.getBoundingClientRect();
      if (r.width < 60 || r.height < 60) return;
      const ratio = r.width / r.height;
      if (ratio < 0.7 || ratio > 1.4) return;
      rows.push({
        kind,
        tag: el.tagName,
        cls: String(el.className || '').slice(0, 60),
        id: el.id || '',
        src: String((el.getAttribute && el.getAttribute('src')) || '').slice(0, 60),
        bg: (() => { try { return getComputedStyle(el).backgroundImage.slice(0, 60); } catch { return ''; } })(),
        x: Math.round(r.x), y: Math.round(r.y),
        w: Math.round(r.width), h: Math.round(r.height),
      });
    };
    document.querySelectorAll('canvas').forEach((e) => push(e, 'canvas'));
    document.querySelectorAll('img').forEach((e) => push(e, 'img'));
    document.querySelectorAll('svg').forEach((e) => push(e, 'svg'));
    document.querySelectorAll('*').forEach((e) => {
      const c = String(e.className || '');
      if (/qr/i.test(c)) push(e, 'qr-class');
    });
    return rows;
  });

  fs.writeFileSync(path.join(OUT, 'qr_debug.json'), JSON.stringify(dump, null, 2));
  console.log(JSON.stringify(dump, null, 2));
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
