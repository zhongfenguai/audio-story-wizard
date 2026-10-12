/**
 * 临时排障：首页搜索 → 用户 tab，抓「所有」响应里含目标昵称的那一条，从中提 sec_uid。
 * 只读：只打字/切 tab，不点开、不点赞/评论/关注/发布。
 * 用法: node probe/tmp_find2.cjs "<关键词>" "<昵称>"
 */
const fs = require('fs');
const { connect } = require('../lib/cdp.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const kw = process.argv[2];
const nick = process.argv[3];
const hits = [];

(async () => {
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  page.on('response', async (res) => {
    const u = res.url();
    if (/\.(png|jpg|jpeg|webp|gif|css|woff2?|js|mp4|m4s)(\?|$)/i.test(u)) return;
    try {
      const t = await res.text();
      if (t && t.includes(nick)) hits.push({ url: u.split('?')[0], body: t });
    } catch {}
  });

  await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(7000);
  const el = await page.$('input[placeholder*="搜索"]');
  await el.evaluate((e) => e.focus());
  await sleep(400);
  await page.keyboard.type(kw, { delay: 90 });
  await sleep(900);
  await page.keyboard.press('Enter');
  await sleep(9000);
  await page.evaluate(() => {
    const t = Array.from(document.querySelectorAll('*')).find((x) => x.children.length === 0 && /^用户$/.test((x.innerText || '').trim()));
    if (t) t.click();
  }).catch(() => {});
  await sleep(7000);
  await page.evaluate(() => window.scrollBy(0, 500)).catch(() => {});
  await sleep(4000);

  console.log('HITS:', hits.length);
  for (const h of hits) console.log(`  ${h.body.length}\t${h.url}`);
  fs.writeFileSync('/tmp/dy_nick_hits.json', JSON.stringify(hits, null, 1));

  if (hits.length) {
    const re = /"sec_uid"\s*:\s*"([^"]+)"/g;
    const all = new Set();
    for (const h of hits) { let m; while ((m = re.exec(h.body))) all.add(m[1]); }
    console.log('SEC_UIDS:', all.size);
    for (const s of all) console.log('  ', s);
    const re2 = /"nickname"\s*:\s*"([^"]{0,40})"/g;
    const nicks = new Set();
    for (const h of hits) { let m; while ((m = re2.exec(h.body))) nicks.add(m[1]); }
    console.log('NICKS:', [...nicks].slice(0, 20).join(' | '));
  }

  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
