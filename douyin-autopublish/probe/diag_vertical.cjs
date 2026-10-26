/**
 * 只读诊断 · 第三轮：抓「平台判定本号的垂类」与账号状态字段。
 *
 * 为什么要专门抓 involved_vertical：
 *   上一轮发现 data-center 加载时会调用
 *     janus/douyin/creator/data/item_analysis/involved_vertical
 *   「involved vertical」直译就是「涉及的垂类」——这是平台对账号/作品内容属性的
 *   直接判定，比人猜「算法把号打成三农」可靠。之前判断「垂类标签被打歪」缺的就是它。
 *
 * 同时收：
 *   item_analysis/overview        作品分析总览
 *   item_analysis/item_performance 单条表现
 *   creator/data/overview/all     数据总览
 *   account/api/v1/user/account/info 账号信息（含 status）
 *
 * 只读，不开新写请求。
 * 用法: node probe/diag_vertical.cjs --account "示例账号"
 * 产出: out/diag_vertical.json
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');
const accounts = require('../lib/accounts.cjs');

accounts.requireExplicit();

const WANT = [
  'item_analysis/involved_vertical',
  'item_analysis/overview',
  'item_analysis/item_performance',
  'creator/data/overview/all',
  'user/account/info',
  'creator/data/guide',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const got = [];
const seen = new Set();

(async () => {
  const browser = await connect();
  const page = await browser.newPage();

  page.on('response', async (res) => {
    const url = res.url();
    if (!/douyin\.com/.test(url)) return;
    if (!WANT.some((w) => url.includes(w))) return;
    const key = url.split('?')[0];
    const ct = (res.headers()['content-type'] || '').toLowerCase();
    if (!/json/.test(ct)) return;
    try {
      const txt = await res.text();
      if (!txt) return;
      got.push({ url: key, full: url, len: txt.length, body: txt });
      seen.add(key);
    } catch {}
  });

  for (const u of [
    'https://creator.douyin.com/creator-micro/data-center/content',
    'https://creator.douyin.com/creator-micro/data-center/operation',
  ]) {
    console.log(`打开 ${u}`);
    try {
      await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (e) {
      console.log('  导航异常:', String(e.message).slice(0, 70));
    }
    await sleep(10000);
  }

  console.log(`\n抓到 ${got.length} 个目标响应`);
  for (const g of got) console.log(`  ${g.len.toString().padStart(7)} B  ${g.url}`);

  console.log('\n=== involved_vertical 内容 ===');
  let foundVertical = false;
  for (const g of got) {
    if (!g.url.includes('involved_vertical')) continue;
    foundVertical = true;
    try {
      const o = JSON.parse(g.body);
      console.log(JSON.stringify(o, null, 2).slice(0, 3000));
    } catch {
      console.log(g.body.slice(0, 2000));
    }
  }
  if (!foundVertical) console.log('  本次未触发该接口');

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(
    path.join(OUT, 'diag_vertical.json'),
    JSON.stringify({ at: new Date().toISOString(), got }, null, 2)
  );
  console.log(`\n落盘: ${path.join(OUT, 'diag_vertical.json')}`);

  await page.close();
  await browser.disconnect();
})().catch((e) => {
  console.error('FAIL', e.message);
  process.exit(1);
});
