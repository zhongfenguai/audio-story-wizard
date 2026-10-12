/**
 * 只读:从视频详情页里取出作者的真实主页链接(sec_uid 已被页面 JS 解好)
 * 约束:只读。不点赞、不评论、不关注、不发布。
 * 用法: node probe/author_link.cjs <aweme_id> [<aweme_id> ...]
 */
const { connect } = require('../lib/cdp.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ids = process.argv.slice(2).filter((a) => /^\d{6,}$/.test(a));

(async () => {
  const browser = await connect();
  for (const id of ids) {
    const page = await browser.newPage();
    page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
    await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await sleep(7000);
    const info = await page.evaluate(() => {
      const hrefs = [...document.querySelectorAll('a[href*="/user/"]')].map((a) => a.getAttribute('href'));
      const uniq = [...new Set(hrefs)];
      const txt = document.body.innerText || '';
      return { hrefs: uniq, sample: txt.slice(0, 300) };
    }).catch(() => ({ hrefs: [] }));
    console.log(`\n=== ${id}`);
    console.log('  用户链接:', JSON.stringify(info.hrefs));
    // 页面里也常以 data 属性挂 sec_uid
    const alt = await page.evaluate(() => {
      const out = new Set();
      document.querySelectorAll('*').forEach((el) => {
        for (const a of el.attributes || []) {
          const v = a.value || '';
          if (/^MS4wLjABAAAA/.test(v)) out.add(v);
        }
      });
      return [...out].slice(0, 6);
    }).catch(() => []);
    console.log('  页面内 sec_uid 候选:', JSON.stringify(alt));
    await page.close().catch(() => {});
  }
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
