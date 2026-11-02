const fs = require('fs');
const puppeteer = require('puppeteer-core');
const id = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: { width: 1440, height: 900 }, protocolTimeout: 300000 });
  const page = await browser.newPage();
  let detailUrl = null;
  page.on('response', (r) => { if (/aweme\/detail/.test(r.url()) && !detailUrl) detailUrl = r.url(); });
  await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(7000);
  const cookies = await page.cookies('https://www.douyin.com');
  const hasSession = cookies.some((c) => ['sessionid', 'sessionid_ss', 'sid_tt'].includes(c.name));
  let data = null;
  if (detailUrl) {
    data = await page.evaluate(async (url) => {
      const r = await fetch(url, { credentials: 'include' });
      return { status: r.status, text: (await r.text()).slice(0, 2000000) };
    }, detailUrl);
  }
  fs.writeFileSync('/tmp/dyprobe/detail.json', JSON.stringify({ detailUrl, hasSession, data }, null, 1));
  if (data) {
    try {
      const j = JSON.parse(data.text);
      const aw = j.aweme_detail || {};
      console.log('desc:', aw.desc);
      console.log('duration:', aw.video?.duration, 'w/h:', aw.video?.width, aw.video?.height);
      const br = aw.video?.bit_rate || [];
      console.log('bit_rate count:', br.length);
      for (const b of br) console.log('gear:', b.gear_name, 'br:', b.bit_rate, 'w/h:', b.play_addr?.width, b.play_addr?.height, 'size:', b.play_addr?.data_size, 'codec:', b.play_addr?.codec_type || '');
      console.log('play_addr:', aw.video?.play_addr);
    } catch (e) { console.log('parse fail', e.message, data.text.slice(0, 300)); }
  }
  console.log('detailUrl?', !!detailUrl, 'hasSession', hasSession);
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
