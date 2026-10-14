/**
 * 只读：拉「数据中心 → 作品分析」全量接口（overview / item_performance / content_type / content_analysis / involved_vertical）
 * 并额外探测是否有观众画像（性别/年龄）维度。
 * 产出 out/analysis_*.json
 * 用法: node probe/fetch_item_analysis.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT, ACCOUNTS, ACCOUNT } = require('../lib/config.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const UID = '<uid>';
const B = '/janus/douyin/creator/data/item_analysis';

(async () => {
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  await page.goto('https://creator.douyin.com/creator-micro/data-center/content', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(7000);

  const call = (url, body, method = 'POST') => page.evaluate(async (u, b, m) => {
    try {
      const res = await fetch(u, { credentials: 'include', method: m, headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' }, body: m === 'POST' ? JSON.stringify(b || {}) : undefined });
      return { status: res.status, text: await res.text() };
    } catch (e) { return { status: -1, text: String(e) }; }
  }, url, body, method).catch((e) => ({ status: -2, text: e.message }));

  const today = new Date();
  const fmt = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
  const end = fmt(today), start = fmt(new Date(today.getTime() - 29 * 864e5));

  const results = {};
  const jparse = (t) => { try { return JSON.parse(t.replace(/"(\w*id)":\s*(\d{15,})/g, '"$1":"$2"')); } catch { return { _raw: t.slice(0, 300) }; } };

  let r;
  r = await call(`${B}/involved_vertical?start_date=${start}&end_date=${end}`, null, 'GET');
  results.involved_vertical = jparse(r.text);
  log('involved_vertical', r.status, JSON.stringify(results.involved_vertical).slice(0, 200));

  const pv = results.involved_vertical.primary_verticals || [];
  const base = { user_id: UID, start_date: start, end_date: end, genres: [], primary_verticals: pv };

  for (const [name, extra] of [
    ['overview', {}],
    ['item_performance', { metric_type: 0 }],
    ['content_type', { metric_type: 0 }],
  ]) {
    r = await call(`${B}/${name}`, { ...base, ...extra });
    results[name] = jparse(r.text);
    log(name, r.status, 'len', r.text.length, 'status_code', results[name].status_code ?? '-', 'msg', results[name].status_msg ?? '-');
  }

  // content_analysis：探测不同轴（看是否含人群维度）
  const axes = [
    ['duration', 'play_cnt'],
    ['content_tag', 'play_cnt'],
    ['gender', 'play_cnt'],
    ['age', 'play_cnt'],
    ['metric', 'metric'],
  ];
  results.content_analysis = {};
  for (const [h, v] of axes) {
    r = await call(`${B}/content_analysis`, { ...base, horizontal_axis: h, vertical_axis: v, metric_type: 0, content_type_request_catalog: [] });
    const j = jparse(r.text);
    results.content_analysis[`${h}_${v}`] = j;
    log(`content_analysis[${h} x ${v}]`, r.status, 'status_code', j.status_code ?? '-', 'msg', j.status_msg ?? '-', 'len', r.text.length);
    if (j.status_code === 0) log('   keys:', JSON.stringify(Object.keys(j)));
  }

  fs.writeFileSync(path.join(OUT, 'analysis_full.json'), JSON.stringify({ start, end, results }, null, 1));
  log('SAVED out/analysis_full.json');

  await page.close();
  await browser.disconnect();
  log('ITEM_ANALYSIS_DONE');
})().catch((e) => { console.error('ITEM_ANALYSIS_FAILED', e.message); process.exit(1); });
