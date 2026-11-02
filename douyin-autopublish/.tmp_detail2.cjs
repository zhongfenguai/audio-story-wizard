const fs = require('fs');
const puppeteer = require('puppeteer-core');
const id = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: { width: 1440, height: 900 }, protocolTimeout: 300000 });
  const page = await browser.newPage();
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  const hits = [];
  cdp.on('Network.responseReceived', (e) => {
    if (/aweme\/detail/.test(e.response.url)) hits.push({ requestId: e.requestId, url: e.response.url, status: e.response.status, mime: e.response.mimeType });
  });
  await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(7000);
  console.log('hits', hits.length);
  for (const h of hits.slice(-5)) {
    console.log(h.status, h.mime, h.url.slice(0, 160));
    try {
      const r = await cdp.send('Network.getResponseBody', { requestId: h.requestId });
      console.log('  body len', (r.body || '').length, 'base64', r.base64Encoded, 'head', (r.body || '').slice(0, 100));
      if ((r.body || '').includes('aweme_detail')) {
        fs.writeFileSync('/tmp/dyprobe/detail_body.json', r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body);
        console.log('  SAVED');
      }
    } catch (e) { console.log('  body err', e.message); }
  }
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
