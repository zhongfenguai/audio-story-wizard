const fs = require('fs');
const puppeteer = require('puppeteer-core');
const id = process.argv[2];
const out = process.argv[3] || '/tmp/dyprobe/render.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: { width: 1440, height: 900 }, protocolTimeout: 300000 });
  const page = await browser.newPage();
  await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(8000);
  const raw = await page.evaluate(() => {
    const el = document.getElementById('RENDER_DATA');
    return el ? el.textContent : null;
  });
  if (!raw) { console.log('NO RENDER_DATA'); process.exit(2); }
  fs.writeFileSync('/tmp/dyprobe/render.raw.txt', raw);
  let decoded;
  try { decoded = decodeURIComponent(raw); } catch { decoded = raw; }
  fs.writeFileSync(out, decoded);
  const j = JSON.parse(decoded);
  const text = JSON.stringify(j);
  const keys = [];
  (function walk(o, p) {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (/play_addr|bit_rate|video|aweme_detail|desc|author/i.test(k)) keys.push(p + '.' + k);
      if (keys.length < 300) walk(o[k], p + '.' + k);
    }
  })(j, '$');
  console.log('size', decoded.length);
  console.log(keys.slice(0, 120).join('\n'));
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
