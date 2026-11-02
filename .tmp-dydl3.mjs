import puppeteer from 'puppeteer-core';
const id = process.argv[2];
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  userDataDir: '/tmp/cprof',
  headless: 'new',
  args: ['--no-sandbox','--disable-blink-features=AutomationControlled','--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36');
await page.setViewport({width:1280,height:900});
const urls = new Set();
page.on('response', r => { const u=r.url(); if (/douyinvod|\.mp4/.test(u)) urls.add(u); });
try { await page.goto(`https://www.douyin.com/video/${id}`, {waitUntil:'domcontentloaded', timeout:45000}); } catch(e){ console.error('goto', e.message); }
await new Promise(r=>setTimeout(r,12000));
const info = await page.evaluate(() => {
  const v=document.querySelector('video');
  return v ? {w: v.videoWidth, h: v.videoHeight, dur: v.duration, src:(v.currentSrc||v.src||'').slice(0,120)} : null;
});
const logged = await page.evaluate(() => document.cookie.includes('sessionid') || Boolean(document.querySelector('[data-e2e="user-avatar"]')));
console.log(JSON.stringify({info, logged, urls:[...urls].slice(0,6).map(u=>u.slice(0,110))}, null, 1));
await browser.close();
