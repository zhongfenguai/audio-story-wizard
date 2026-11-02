import puppeteer from 'puppeteer-core';
const url = process.argv[2];
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
});
const page = await browser.newPage();
const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
await page.setUserAgent(ua);
const found = new Set();
page.on('response', (r) => {
  const u = r.url();
  if (/\.mp4|video\/tos|aweme\/v1\/play/i.test(u)) found.add(u);
});
try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }); } catch (e) { console.error('goto', e.message); }
await new Promise(r => setTimeout(r, 8000));
const domSrc = await page.evaluate(() => {
  const v = document.querySelector('video');
  return v ? (v.currentSrc || v.src || '') : '';
});
const perf = await page.evaluate(() => performance.getEntriesByType('resource').map(e => e.name).filter(n => /\.mp4|video\/tos/.test(n)));
console.log(JSON.stringify({ domSrc, perf: perf.slice(0, 5), net: [...found].slice(0, 8) }, null, 2));
await browser.close();
