/**
 * 只读探测 6：精确回放数据中心关键接口 + 长时间等待粉丝画像请求
 * 产出 out/probe6_replay.json / probe6_fans.json
 * 用法: node probe/read_probe6.cjs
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

  // ---------- A) 精确回放录到的关键接口 ----------
  const xhr = JSON.parse(fs.readFileSync(path.join(OUT, 'probe5_xhr.json'), 'utf8'));
  const want = xhr.filter((h) => /item\/list|item_analysis|author\/upgrade|item\/mix/.test(h.url));
  log('REPLAY_TARGETS', want.length);

  await page.goto('https://creator.douyin.com/creator-micro/data-center/content',
    { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(6000);

  const replay = {};
  for (const h of want) {
    const r = await page.evaluate(async (method, u, post) => {
      try {
        const opt = { credentials: 'include', method, headers: {} };
        if (method === 'POST') { opt.headers['content-type'] = 'application/json'; opt.body = post || '{}'; }
        const res = await fetch(u, opt);
        const t = await res.text();
        return { status: res.status, len: t.length, body: t.slice(0, 4000) };
      } catch (e) { return { error: String(e).slice(0, 200) }; }
    }, h.method, h.url, h.post).catch((e) => ({ error: e.message }));
    const key = h.method + ' ' + h.url.replace('https://creator.douyin.com', '').split('?')[0];
    if (!replay[key]) replay[key] = { ...r, url: h.url };
    log('REPLAY', key.slice(0, 80), '→', r.status || r.error, r.len || '');
  }
  fs.writeFileSync(path.join(OUT, 'probe6_replay.json'), JSON.stringify(replay, null, 1));

  // ---------- B) 粉丝页：长时间等待 + 抓所有请求（含非 creator 域） ----------
  const fansHits = [];
  const onReq = (req) => {
    const u = req.url();
    if (/\.js|\.css|static|\.png|\.jpg|\.woff/.test(u)) return;
    if (req.resourceType() === 'xhr' || req.resourceType() === 'fetch') {
      fansHits.push({ m: req.method(), u: u.replace(/msToken=[^&]*/, 'msToken=…').slice(0, 160) });
    }
  };
  page.on('request', onReq);

  await page.goto('https://creator.douyin.com/creator-micro/data-center/fans',
    { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(20000);
  // 试着点一下可见的 tab / 子项，触发画像请求
  const clicked = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('[role=tab], .semi-tabs-tab, li, button, div[class*=tab]')) {
      const t = (el.innerText || '').trim();
      if (t && t.length <= 8 && /粉丝|画像|性别|年龄|地域|活跃|趋势|分布/.test(t)) { out.push(t); el.click(); }
    }
    return out;
  }).catch(() => []);
  log('CLICKED', JSON.stringify(clicked));
  await sleep(12000);

  const fans = {
    url: page.url(),
    text: await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 1500)).catch(() => ''),
    hits: [...new Set(fansHits.map((h) => h.m + ' ' + h.u))],
  };
  fs.writeFileSync(path.join(OUT, 'probe6_fans.json'), JSON.stringify(fans, null, 1));
  log('FANS_PAGE', fans.url);
  log('FANS_HITS', fans.hits.length);
  for (const h of fans.hits) log('   ', h.slice(0, 130));

  await page.close();
  await browser.disconnect();
  log('PROBE6_DONE');
})().catch((e) => { console.error('PROBE6_FAILED', e.message); process.exit(1); });
