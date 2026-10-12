/**
 * 用真实浏览器渲染抖音开放平台文档（SPA，普通抓取拿不到正文）
 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = process.env.CHROME_BIN;
const OUT = path.join(__dirname, '..', 'out');

const URLS = [
  ['permission-list', 'https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/account-permission/permission-list'],
  ['video-create', 'https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/video-create/video-create'],
  ['video-upload', 'https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/video-upload/video-upload'],
];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'shell',
    args: ['--no-sandbox'],
    defaultViewport: { width: 1440, height: 1000 },
  });
  fs.mkdirSync(OUT, { recursive: true });
  const results = {};

  for (const [name, url] of URLS) {
    const page = await browser.newPage();
    try {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
      await new Promise((r) => setTimeout(r, 4000));
      const text = await page.evaluate(() => document.body.innerText);
      results[name] = { url, len: text.length, text: text.slice(0, 12000) };
      console.log(`--- ${name}: ${text.length} chars ---`);
    } catch (e) {
      results[name] = { url, error: String(e.message) };
      console.log(`--- ${name}: ERROR ${e.message}`);
    }
    await page.close();
  }

  fs.writeFileSync(path.join(OUT, 'docs.json'), JSON.stringify(results, null, 2));
  await browser.close();
})();
