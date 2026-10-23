/**
 * 只读:抓取指定抖音用户主页的**完整**作品列表(原始 aweme 对象),用于对标拆解。
 * 方式:打开主页,录页面自身发出的只读 XHR(aweme/post),持续滚动直到不再翻页或达上限。
 * 约束:只读,绝不发布/点赞/评论/关注。
 *
 * 用法: node probe/bench_profile_full.cjs <sec_uid> [--out DIR] [--max-pages N] [--scrolls N]
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : 'out/bench');
const maxIdx = args.indexOf('--max-pages');
const maxPages = maxIdx >= 0 ? Number(args[maxIdx + 1]) : 30;
const scIdx = args.indexOf('--scrolls');
const maxScrolls = scIdx >= 0 ? Number(args[scIdx + 1]) : 40;
const secUid = args.find((a, i) => !a.startsWith('--') && i !== outIdx + 1 && i !== maxIdx + 1 && i !== scIdx + 1);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!secUid) throw new Error('需要 sec_uid');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const captured = { profileOther: null, posts: [] };
  page.on('response', async (res) => {
    const u = res.url();
    try {
      if (/\/aweme\/v1\/web\/user\/profile\/other\//.test(u)) {
        captured.profileOther = JSON.parse(await res.text());
      } else if (/\/aweme\/v1\/web\/aweme\/post\//.test(u)) {
        const t = await res.text();
        const safe = String(t).replace(/"(\w*id)":\s*(\d{15,})/g, '"$1":"$2"');
        const j = JSON.parse(safe);
        captured.posts.push({ url: u.slice(0, 200), count: (j.aweme_list || []).length, has_more: j.has_more, max_cursor: j.max_cursor });
        captured.__list = captured.__list || [];
        for (const a of (j.aweme_list || [])) captured.__list.push(a);
      }
    } catch {}
  });

  await page.goto(`https://www.douyin.com/user/${secUid}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(7000);

  let lastCount = -1, stagnant = 0;
  for (let i = 0; i < maxScrolls; i++) {
    await page.evaluate(() => window.scrollBy(0, 2000)).catch(() => {});
    await sleep(2200);
    const n = (captured.__list || []).length;
    if (n === lastCount) { stagnant++; if (stagnant >= 4) break; } else { stagnant = 0; }
    lastCount = n;
    if (captured.posts.length >= maxPages) break;
    console.log(`  scroll ${i + 1}: 累计 ${n} 条 (${captured.posts.length} 页)`);
  }

  const title = await page.title().catch(() => '');
  const shot = path.join(outDir, 'profile_top.png');
  await page.screenshot({ path: shot }).catch(() => {});
  await page.close().catch(() => {});

  // 去重
  const seen = new Set(); const list = [];
  for (const a of (captured.__list || [])) {
    if (!a || seen.has(a.aweme_id)) continue;
    seen.add(a.aweme_id); list.push(a);
  }

  const out = {
    secUid, title, shot,
    fetched_at: new Date().toISOString(),
    pages: captured.posts,
    user: captured.profileOther && captured.profileOther.user,
    count: list.length,
    aweme_list: list,
  };
  const f = path.join(outDir, 'works_raw.json');
  fs.writeFileSync(f, JSON.stringify(out, null, 1));
  console.log(`\n标题: ${title}`);
  console.log(`作品: ${list.length} 条 / ${captured.posts.length} 页`);
  console.log(`原始 -> ${f}`);
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
