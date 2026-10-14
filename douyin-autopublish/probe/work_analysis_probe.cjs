/**
 * 只读探测：数据中心 → 作品分析（观众画像：性别/年龄/地域）
 * 目的：录下「作品分析」页面自身发的 XHR，并回放，找出观众画像接口。
 * 产出 out/wa_pages.json / wa_xhr.json / wa_replay.json / wa_scripts.json
 * 只读，不改任何东西。用法: node probe/work_analysis_probe.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const ROUTES = [
  'https://creator.douyin.com/creator-micro/data-center/content',
  'https://creator.douyin.com/creator-micro/data-center/content/analysis',
  'https://creator.douyin.com/creator-micro/data-center/content/data',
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
      hits.push({ method: req.method(), url: u, post: (req.postData() || '').slice(0, 600) });
    }
  });

  const pages = {};
  for (const r of ROUTES) {
    await page.goto(r, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => log('GOTO_FAIL', r, e.message));
    await sleep(10000);
    pages[r] = await page.evaluate(() => ({
      url: location.href, title: document.title,
      text: document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 1500),
      tabs: [...document.querySelectorAll('[role=tab], .semi-tabs-tab, li, button, a')]
        .map((e) => (e.innerText || '').trim()).filter((t) => t && t.length < 14).slice(0, 40),
    })).catch((e) => ({ err: e.message }));
    log('PAGE', r, '→', pages[r].url, '| tabs:', JSON.stringify(pages[r].tabs || []));
  }
  fs.writeFileSync(path.join(OUT, 'wa_pages.json'), JSON.stringify(pages, null, 1));

  const seen = new Set();
  const uniq = [];
  for (const h of hits) {
    const key = h.method + h.url.split('?')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(h);
  }
  fs.writeFileSync(path.join(OUT, 'wa_xhr.json'), JSON.stringify(uniq, null, 1));
  log('XHR_ENDPOINTS', uniq.length);
  for (const h of uniq) log('  ', h.method, h.url.replace('https://creator.douyin.com', '').slice(0, 150));

  const replay = {};
  for (const h of uniq) {
    const r = await page.evaluate(async (method, u, post) => {
      try {
        const opt = { credentials: 'include', method, headers: { 'Agw-Js-Conv': 'str' } };
        if (method === 'POST') { opt.headers['content-type'] = 'application/json'; opt.body = post || '{}'; }
        const res = await fetch(u, opt);
        const t = await res.text();
        return { status: res.status, len: t.length, head: t.slice(0, 1500) };
      } catch (e) { return { error: String(e).slice(0, 150) }; }
    }, h.method, h.url, h.post).catch((e) => ({ error: e.message }));
    replay[h.method + ' ' + h.url.replace('https://creator.douyin.com', '').split('?')[0]] = r;
  }
  fs.writeFileSync(path.join(OUT, 'wa_replay.json'), JSON.stringify(replay, null, 1));
  log('REPLAY_DONE');

  // 抓 data-center / content 相关 JS bundle 名，便于后续 grep 接口
  const scripts = await page.evaluate(() => [...document.scripts].map((s) => s.src).filter(Boolean));
  fs.writeFileSync(path.join(OUT, 'wa_scripts.json'), JSON.stringify(scripts, null, 1));
  log('SCRIPTS', scripts.length);

  await page.close();
  await browser.disconnect();
  log('WA_PROBE_DONE');
})().catch((e) => { console.error('WA_PROBE_FAILED', e.message); process.exit(1); });
