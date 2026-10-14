/**
 * 只读：抓「作品分析」页面真实发出的请求体（item_analysis/*），用于复现接口参数。
 * 产出 out/wa_req.json，并直接把返回完整落盘 out/wa_analysis.json
 * 用法: node probe/capture_analysis_req.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

(async () => {
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const reqs = [];
  page.on('request', (req) => {
    const u = req.url();
    if (/item_analysis|creator\/item\/list/.test(u)) {
      reqs.push({ method: req.method(), url: u.replace('https://creator.douyin.com', ''), post: req.postData() || '' });
    }
  });

  await page.goto('https://creator.douyin.com/creator-micro/data-center/content', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(14000);

  fs.writeFileSync(path.join(OUT, 'wa_req.json'), JSON.stringify(reqs, null, 1));
  log('CAPTURED', reqs.length);
  for (const r of reqs) log(' ', r.method, r.url.slice(0, 70), '| body:', r.post.replace(/msToken=[^&"]*/g, 'msToken=…').slice(0, 300));

  // 用页面内 fetch 直接拿完整响应（带捕获到的请求体）
  const grab = (t) => { try { return JSON.parse(t.replace(/"(\w*id)":\s*(\d{15,})/g, '"$1":"$2"')); } catch { return { _raw: t.slice(0, 500) }; } };
  const out = {};
  for (const r of reqs) {
    const res = await page.evaluate(async (u, m, b) => {
      try { const rr = await fetch(u, { credentials: 'include', method: m, headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' }, body: m === 'POST' ? (b || '{}') : undefined }); return { status: rr.status, text: await rr.text() }; }
      catch (e) { return { status: -1, text: String(e) }; }
    }, r.url, r.method, r.post).catch((e) => ({ status: -2, text: e.message }));
    out[r.method + ' ' + r.url.split('?')[0]] = { reqBody: r.post.slice(0, 800), status: res.status, data: grab(res.text) };
  }
  fs.writeFileSync(path.join(OUT, 'wa_analysis.json'), JSON.stringify(out, null, 1));
  log('SAVED out/wa_analysis.json');

  await page.close();
  await browser.disconnect();
  log('CAPTURE_DONE');
})().catch((e) => { console.error('CAPTURE_FAILED', e.message); process.exit(1); });
