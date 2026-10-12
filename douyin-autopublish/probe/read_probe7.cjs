/**
 * 只读探测 7：实测从 JS 挖出的数据中心接口（全部只读）
 * 产出 out/probe7_data.json
 * 用法: node probe/read_probe7.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const CALLS = [
  ['fans_portrait', 'GET', '/janus/douyin/creator/bff/data/fans/summary/v2', null],
  ['dashboard_fans', 'POST', '/janus/douyin/creator/data/overview/dashboard/fans', { recent_days: 7 }],
  ['dashboard_all', 'POST', '/janus/douyin/creator/data/overview/dashboard', { recent_days: 7 }],
  ['fans_trend_30', 'POST', '/janus/douyin/creator/data/overview/dashboard/fans', { recent_days: 30 }],
  ['hot_billboard', 'POST', '/dp/douyin/v1/creator/item/hot_billboard', {}],
  ['hot_topic', 'POST', '/dp/douyin/v1/creator/item/hot_topic', {}],
  ['hot_video', 'POST', '/dp/douyin/v1/creator/item/hot_video', {}],
  ['author_diagnosis', 'POST', '/dp/douyin/v1/creator/item/author_diagnosis', {}],
  ['contribution_top', 'GET', '/janus/douyin/creator/data/overview/item_contribution_top?dimension=vv&recent_days=7', null],
];

(async () => {
  const browser = await connect();
  log('AUTH', (await getAuthCookies(browser)).map((c) => c.name).join(',') || 'NONE');
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  await page.goto('https://creator.douyin.com/creator-micro/data-center/content',
    { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(6000);

  const out = {};
  for (const [name, method, url, body] of CALLS) {
    const r = await page.evaluate(async (m, u, b) => {
      try {
        const opt = { credentials: 'include', method: m, headers: { 'Agw-Js-Conv': 'str' } };
        if (m === 'POST') { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(b ?? {}); }
        const res = await fetch(u, opt);
        const t = await res.text();
        return { status: res.status, len: t.length, body: t.slice(0, 3000) };
      } catch (e) { return { error: String(e).slice(0, 200) }; }
    }, method, url, body).catch((e) => ({ error: e.message }));
    out[name] = { method, url, ...r };
    log(`${name.padEnd(16)} ${method.padEnd(5)} ${String(r.status || r.error).padEnd(6)} len=${r.len || 0}`);
  }
  fs.writeFileSync(path.join(OUT, 'probe7_data.json'), JSON.stringify(out, null, 1));
  log('SAVED probe7_data.json');

  await page.close();
  await browser.disconnect();
  log('PROBE7_DONE');
})().catch((e) => { console.error('PROBE7_FAILED', e.message); process.exit(1); });
