const fs = require('fs');
const puppeteer = require('puppeteer-core');
const url = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: { width: 1440, height: 900 }, protocolTimeout: 300000 });
  const page = await browser.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(8000);
  const info = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    body: (document.body.innerText || '').slice(0, 6000),
    links: [...document.querySelectorAll('a[href*="/video/"]')].slice(0, 60).map((a) => ({ text: (a.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 120), href: a.href })),
  }));
  console.log(JSON.stringify(info, null, 1));
  fs.writeFileSync('/tmp/dyprobe/author_profile.json', JSON.stringify(info, null, 1));
  await page.screenshot({ path: '/tmp/dyprobe/author_profile.png', fullPage: false });
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
