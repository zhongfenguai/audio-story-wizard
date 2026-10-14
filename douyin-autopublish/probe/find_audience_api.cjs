/**
 * 只读探测：在数据中心子应用 JS 里找「观众画像/性别/年龄」相关接口
 * 产出 out/wa_find.json
 * 用法: node probe/find_audience_api.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

(async () => {
  const browser = await connect();
  log('AUTH', (await getAuthCookies(browser)).map((c) => c.name).join(',') || 'NONE');
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  await page.goto('https://creator.douyin.com/creator-micro/data-center/content', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(12000);

  const res = await page.evaluate(async () => {
    const files = [...new Set(performance.getEntriesByType('resource').map((e) => e.name))]
      .filter((u) => /data-center|item_analysis|creator.*\.js|\.js($|\?)/.test(u) && /\.js($|\?)/.test(u));
    const KEY = /观众|性别|年龄段|age_distribution|gender|audience|portrait|interest_distribution|地域|province/;
    const APIHINT = /\/janus\/|\/web\/api\/|\/dp\//;
    const out = [];
    for (const u of files) {
      try {
        const t = await (await fetch(u)).text();
        if (!KEY.test(t) && !/item_analysis|audience/.test(t)) continue;
        const endpoints = [...new Set((t.match(/["'`](\/(?:janus|web|dp|aweme)[^"'`\s]{3,120})["'`]/g) || []).map((s) => s.slice(1, -1)))];
        const matches = [];
        const re = new RegExp(KEY.source, 'g');
        let m;
        while ((m = re.exec(t)) && matches.length < 25) {
          matches.push(t.slice(Math.max(0, m.index - 80), m.index + 80).replace(/\s+/g, ' '));
        }
        out.push({ url: u, len: t.length, endpoints: endpoints.filter((e) => APIHINT.test(e)), matches });
      } catch (e) { out.push({ url: u, error: String(e).slice(0, 120) }); }
    }
    return out;
  });

  fs.writeFileSync(path.join(OUT, 'wa_find.json'), JSON.stringify(res, null, 1));
  for (const f of res) {
    log('\n###', f.url.replace('https://lf-fe-creator.douyinstatic.com/obj/douyn-creator-scm-cdn/', '').slice(0, 160), 'len', f.len || f.error);
    for (const e of (f.endpoints || [])) log('   EP', e.slice(0, 140));
    for (const m of (f.matches || []).slice(0, 12)) log('   ~', m.slice(0, 160));
  }
  await page.close();
  await browser.disconnect();
  log('\nFIND_DONE');
})().catch((e) => { console.error('FIND_FAILED', e.message); process.exit(1); });
