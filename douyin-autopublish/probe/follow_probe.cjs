/**
 * 只读:打开抖音「关注」页,录下它自己发的 XHR,找出信息流接口
 * 约束:只读。不点赞、不评论、不关注、不发布。
 * 用法: node probe/follow_probe.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');

  const hits = [];
  cdp.on('Network.responseReceived', (e) => {
    const { url, mimeType, status } = e.response;
    if (!/douyin\.com/.test(url)) return;
    if (!/application\/json/.test(mimeType || '')) return;
    if (/\/aweme\/v1\/web\//.test(url) || /\/aweme\/v1\//.test(url)) {
      hits.push({ url: url.slice(0, 260), status, requestId: e.requestId });
    }
  });

  console.log('打开 https://www.douyin.com/follow …');
  await page.goto('https://www.douyin.com/follow', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(8000);
  // 滚两屏,触发信息流加载
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => {
      const sc = document.scrollingElement || document.documentElement;
      sc.scrollTop = sc.scrollHeight;
      const v = document.querySelector('video');
      if (v) v.play().catch(() => {});
    }).catch(() => {});
    await sleep(5000);
  }

  const dom = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    videoCount: document.querySelectorAll('video').length,
    // 信息流里通常每条卡片带 /video/<id> 链接
    links: [...new Set([...document.querySelectorAll('a[href*="/video/"]')].map((a) => a.getAttribute('href')))].slice(0, 30),
    text: (document.body.innerText || '').slice(0, 500),
  })).catch(() => ({}));

  console.log('\n页面:', dom.url);
  console.log('标题:', dom.title, '| video 元素', dom.videoCount);
  console.log('可见视频链接:', dom.links.length);
  for (const l of dom.links || []) console.log('   ', l);

  console.log('\n捕获到的接口:');
  const seen = new Set();
  const bodies = [];
  for (const h of hits) {
    const key = h.url.split('?')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    console.log(`  [${h.status}] ${key}`);
    try {
      const r = await cdp.send('Network.getResponseBody', { requestId: h.requestId });
      const body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
      let shape = null;
      try {
        const j = JSON.parse(body);
        shape = Array.isArray(j) ? `array(${j.length})` : Object.keys(j).slice(0, 14);
        bodies.push({ url: h.url, keys: Object.keys(j).slice(0, 20), len: body.length, body: body.slice(0, 300000) });
      } catch { shape = 'not-json'; }
      console.log(`        len=${body.length} shape=${JSON.stringify(shape)}`);
    } catch (e) {
      console.log(`        (读正文失败 ${e.message.slice(0, 60)})`);
    }
  }

  fs.writeFileSync(path.join(ROOT, 'out', 'probe_follow.json'), JSON.stringify({ dom, hits, bodies }, null, 1));
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
