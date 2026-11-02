/* 只读：抓单个抖音视频页的媒体地址与页面数据 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const id = process.argv[2];
const outDir = process.argv[3] || '/tmp/dyprobe';
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: { width: 1440, height: 900 }, protocolTimeout: 300000 });
  const page = await browser.newPage();
  page.on('dialog', (d) => d.accept().catch(() => {}));
  const media = [];
  const apis = [];
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  cdp.on('Network.responseReceived', (e) => {
    const { url, mimeType, status } = e.response;
    if (/^video\//.test(mimeType || '') || /douyinvod|\.mp4(\?|$)/i.test(url)) {
      if (!media.find((m) => m.url === url)) media.push({ url, mimeType, status });
    }
    if (/aweme\/detail|aweme\/v1\/web\/aweme/i.test(url)) apis.push({ url, requestId: e.requestId });
  });
  await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => console.log('goto', e.message));
  await sleep(10000);
  const info = await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) { v.muted = true; v.play().catch(() => {}); }
    const scripts = [...document.querySelectorAll('script')].map((s) => ({ id: s.id, type: s.type, len: (s.textContent || '').length }));
    return {
      url: location.href,
      title: document.title,
      body: (document.body.innerText || '').slice(0, 2000),
      video: v ? { w: v.videoWidth, h: v.videoHeight, dur: v.duration, src: v.currentSrc || v.src, poster: v.poster } : null,
      scripts: scripts.filter((s) => s.len > 1000),
      hasUniversal: Boolean(window.__UNIVERSAL_DATA_FOR_REHYDRATION__),
      routerKeys: window._ROUTER_DATA ? Object.keys(window._ROUTER_DATA) : null,
    };
  });
  await sleep(3000);
  const perf = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /douyinvod|\/video\/tos\/|\.mp4|mime_type=video/i.test(n)));
  const bodies = [];
  for (const a of apis.slice(0, 5)) {
    try {
      const r = await cdp.send('Network.getResponseBody', { requestId: a.requestId });
      bodies.push({ url: a.url, body: r.body });
    } catch (e) { bodies.push({ url: a.url, error: e.message }); }
  }
  fs.writeFileSync(path.join(outDir, 'media.json'), JSON.stringify({ info, media, perf, apis, bodies }, null, 1));
  console.log(JSON.stringify({ title: info.title, video: info.video, mediaCount: media.length, perfCount: perf.length, apis: apis.map((a) => a.url.slice(0, 160)), hasUniversal: info.hasUniversal, routerKeys: info.routerKeys, scripts: info.scripts }, null, 1));
  console.log('MEDIA URLS:');
  for (const m of media) console.log(m.status, m.mimeType, m.url.slice(0, 400));
  console.log('PERF URLS:');
  for (const u of perf.slice(0, 20)) console.log(u.slice(0, 400));
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
