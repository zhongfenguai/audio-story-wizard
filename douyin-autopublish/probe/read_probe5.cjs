/**
 * 只读探测 5：数据中心（粉丝画像 / 账号趋势）
 * 录下数据中心页面自身发的 XHR，并回放，产出 out/probe5_xhr.json / probe5_replay.json
 * 用法: node probe/read_probe5.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const ROUTES = [
  'https://creator.douyin.com/creator-micro/data-center/content',
  'https://creator.douyin.com/creator-micro/data-center/fans',
];

(async () => {
  const browser = await connect();
  log('AUTH', (await getAuthCookies(browser)).map((c) => c.name).join(',') || 'NONE');
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const hits = [];
  page.on('request', (req) => {
    const u = req.url();
    const rt = req.resourceType();
    if ((rt === 'xhr' || rt === 'fetch') && /creator\.douyin\.com|amemv\.com/.test(u) && !/\.js|static/.test(u)) {
      hits.push({ method: req.method(), url: u, post: (req.postData() || '').slice(0, 400) });
    }
  });

  const pages = {};
  for (const r of ROUTES) {
    await page.goto(r, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => log('GOTO_FAIL', r, e.message));
    await sleep(11000);
    pages[r] = await page.evaluate(() => ({
      url: location.href, title: document.title,
      text: document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 900),
      tabs: [...document.querySelectorAll('[role=tab], .semi-tabs-tab, li')].map((e) => (e.innerText || '').trim()).filter((t) => t && t.length < 14).slice(0, 20),
    })).catch((e) => ({ err: e.message }));
    log('PAGE', r, '→', pages[r].url);
  }
  fs.writeFileSync(path.join(OUT, 'probe5_pages.json'), JSON.stringify(pages, null, 1));

  const uniq = [];
  const seen = new Set();
  for (const h of hits) {
    const key = h.method + h.url.split('?')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(h);
  }
  fs.writeFileSync(path.join(OUT, 'probe5_xhr.json'), JSON.stringify(uniq, null, 1));
  log('XHR_ENDPOINTS', uniq.length);
  for (const h of uniq) log('  ', h.method, h.url.replace('https://creator.douyin.com', '').slice(0, 130));

  // 回放（GET 直接重放；POST 也重放一次看结构）
  const replay = {};
  for (const h of uniq.slice(0, 14)) {
    const r = await page.evaluate(async (method, u, post) => {
      try {
        const opt = { credentials: 'include', method, headers: {} };
        if (method === 'POST') { opt.headers['content-type'] = 'application/json'; opt.body = post || '{}'; }
        const res = await fetch(u, opt);
        const t = await res.text();
        return { status: res.status, len: t.length, head: t.slice(0, 600) };
      } catch (e) { return { error: String(e).slice(0, 150) }; }
    }, h.method, h.url, h.post).catch((e) => ({ error: e.message }));
    replay[h.method + ' ' + h.url.replace('https://creator.douyin.com', '').slice(0, 110)] = r;
  }
  fs.writeFileSync(path.join(OUT, 'probe5_replay.json'), JSON.stringify(replay, null, 1));
  log('REPLAY_DONE');

  await page.close();
  await browser.disconnect();
  log('PROBE5_DONE');
})().catch((e) => { console.error('PROBE5_FAILED', e.message); process.exit(1); });
