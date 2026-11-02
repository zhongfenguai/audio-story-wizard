import puppeteer from 'puppeteer-core';
const id = process.argv[2];
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: null });
const pages = await browser.pages();
const page = pages.find(p => p.url().includes('douyin')) || pages[0];
const before = await page.evaluate(() => ({
  hasAvatar: Boolean(document.querySelector('[data-e2e="user-avatar"], img[class*="avatar"]')),
  cookieHasSession: document.cookie.includes('sessionid') || document.cookie.includes('sid_guard'),
}));
const urls = new Set();
page.on('response', r => { const u = r.url(); if (/douyinvod|\.mp4/.test(u)) urls.add(u); });
await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await new Promise(r => setTimeout(r, 9000));
// 尝试点一下播放
try { await page.evaluate(() => { const v=document.querySelector('video'); if (v) { v.muted = true; v.play().catch(()=>{}); } }); } catch {}
await new Promise(r => setTimeout(r, 5000));
const info = await page.evaluate(() => {
  const v = document.querySelector('video');
  return v ? { w: v.videoWidth, h: v.videoHeight, dur: v.duration, src: (v.currentSrc || v.src || '') } : null;
});
console.log(JSON.stringify({ before, info, urls: [...urls] }, null, 1));
await browser.disconnect();
