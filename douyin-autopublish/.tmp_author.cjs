const fs = require('fs');
const puppeteer = require('puppeteer-core');
const id = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: { width: 1440, height: 900 }, protocolTimeout: 300000 });
  const page = await browser.newPage();
  await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(8000);
  const info = await page.evaluate(() => {
    const links = [...document.querySelectorAll('a[href]')].map((a) => ({ text: (a.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80), href: a.href })).filter((x) => /\/user\//.test(x.href));
    const body = (document.body.innerText || '').slice(0, 4000);
    return { url: location.href, links: links.slice(0, 30), body };
  });
  console.log(JSON.stringify(info, null, 1));
  fs.writeFileSync('/tmp/dyprobe/author_links.json', JSON.stringify(info, null, 1));
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
