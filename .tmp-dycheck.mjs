import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: null });
const pages = await browser.pages();
const page = pages.find(p => p.url().includes('douyin')) || pages[0];
const info = await page.evaluate(() => ({
  url: location.href,
  title: document.title.slice(0, 40),
  hasLoginBtn: Boolean([...document.querySelectorAll('button,div,span')].find(e => /登录|扫码登录/.test(e.textContent || '') && e.offsetParent)),
  hasAvatar: Boolean(document.querySelector('[data-e2e="user-avatar"], img[class*="avatar"]')),
}));
console.log(JSON.stringify(info, null, 1));
await browser.disconnect();
