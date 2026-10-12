/**
 * 只读探测 3：录下创作者中心「内容管理」页自己发的 XHR，拿到真实接口+参数
 * 结果写 out/probe3_xhr.json 与 out/probe3_replay.json
 * 用法: node probe/read_probe3.cjs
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

  const hits = [];
  page.on('request', (req) => {
    const u = req.url();
    const rt = req.resourceType();
    if ((rt === 'xhr' || rt === 'fetch') && /aweme|creator|douyin\.com\/aweme/i.test(u)) {
      hits.push({ method: req.method(), url: u, post: (req.postData() || '').slice(0, 300) });
    }
  });

  await page.goto('https://creator.douyin.com/creator-micro/content/manage',
    { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => log('GOTO_FAIL', e.message));
  await sleep(12000);

  // 去重，只留业务接口
  const uniq = [];
  const seen = new Set();
  for (const h of hits) {
    const key = h.url.split('?')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(h);
  }
  fs.writeFileSync(path.join(OUT, 'probe3_xhr.json'), JSON.stringify(uniq, null, 1));
  log('XHR_ENDPOINTS', uniq.length);
  for (const h of uniq) log('  ', h.method, h.url.slice(0, 150));

  // 回放最可能的作品列表接口（同源 fetch，保留页面上下文）
  const replay = await page.evaluate(async (urls) => {
    const out = {};
    for (const u of urls) {
      try {
        const r = await fetch(u, { credentials: 'include' });
        const t = await r.text();
        out[u.slice(0, 120)] = { status: r.status, len: t.length, head: t.slice(0, 700) };
      } catch (e) { out[u.slice(0, 120)] = { error: String(e).slice(0, 150) }; }
    }
    return out;
  }, uniq.map((h) => h.url).slice(0, 12));
  fs.writeFileSync(path.join(OUT, 'probe3_replay.json'), JSON.stringify(replay, null, 1));
  log('REPLAY_DONE');

  await page.close();
  await browser.disconnect();
  log('PROBE3_DONE');
})().catch((e) => { console.error('PROBE3_FAILED', e.message); process.exit(1); });
