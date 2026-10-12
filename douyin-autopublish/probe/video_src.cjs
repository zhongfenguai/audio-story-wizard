/**
 * 只读:打开抖音视频详情页,抓出该视频的真实媒体地址(play_addr / CDN mp4)
 * 约束:只读。不点赞、不评论、不发布。
 * 用法: node probe/video_src.cjs <aweme_id> [<aweme_id> ...]
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ids = process.argv.slice(2).filter((a) => !a.startsWith('--'));

async function probe(browser, awemeId) {
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  const media = [];
  const apis = [];

  cdp.on('Network.responseReceived', (e) => {
    const { url, mimeType, status } = e.response;
    if (/^video\//.test(mimeType || '') || /douyinvod|\.mp4(\?|$)/i.test(url)) {
      if (!media.some((m) => m.url === url)) media.push({ url, mimeType, status });
    }
    if (/aweme\/detail|aweme\/v1\/web\/aweme/i.test(url)) {
      apis.push({ url: url.slice(0, 300), requestId: e.requestId });
    }
  });

  await page.goto(`https://www.douyin.com/video/${awemeId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(9000);

  const el = await page.evaluate(() => {
    const v = document.querySelector('video');
    if (!v) return { hasVideo: false };
    v.muted = true;
    v.play().catch(() => {});
    return {
      hasVideo: true,
      duration: v.duration,
      w: v.videoWidth,
      h: v.videoHeight,
      src: v.src,
      currentSrc: v.currentSrc,
    };
  });

  // 从页面自身的资源时序里再捞一遍(有些流不走 Network 事件)
  const perf = await page.evaluate(() =>
    performance.getEntriesByType('resource')
      .map((r) => r.name)
      .filter((n) => /douyinvod|\/video\/tos\/|\.mp4|mime_type=video/i.test(n))
      .slice(0, 10)
  ).catch(() => []);

  // 尝试从 aweme detail 接口正文里取 play_addr(页面自己签的名)
  const apiBodies = [];
  for (const a of apis.slice(0, 3)) {
    try {
      const r = await cdp.send('Network.getResponseBody', { requestId: a.requestId });
      apiBodies.push({ url: a.url, len: (r.body || '').length, head: (r.body || '').slice(0, 400) });
    } catch (e) { /* body 可能已被丢弃 */ }
  }

  await page.close().catch(() => {});
  return { awemeId, el, media, perf, apiBodies };
}

(async () => {
  const browser = await connect();
  const out = [];
  for (const id of ids) {
    const r = await probe(browser, id);
    console.log(`\n=== ${id}`);
    console.log('  video 元素:', JSON.stringify(r.el));
    console.log('  Network 捕获到的媒体:');
    for (const m of r.media) console.log(`    [${m.status}] ${m.mimeType} ${m.url.slice(0, 160)}`);
    console.log('  performance 资源:');
    for (const p of r.perf) console.log(`    ${p.slice(0, 160)}`);
    console.log('  detail 接口正文:');
    for (const b of r.apiBodies) console.log(`    len=${b.len} ${b.url}`);
    out.push(r);
  }
  fs.writeFileSync(path.join(ROOT, 'out', 'probe_video_src.json'), JSON.stringify(out, null, 1));
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
