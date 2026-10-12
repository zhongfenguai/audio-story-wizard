/**
 * 只读:在抖音「用户」搜索里找账号,拿可直接访问的 sec_uid
 * 约束:只读。不点赞、不评论、不关注、不发布。
 * 用法: node probe/user_search.cjs "<关键词>"
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const kw = process.argv[2];

(async () => {
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const bodies = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (/search/.test(u) && /douyin\.com/.test(u)) {
      try {
        const t = await res.text();
        if (t.startsWith('{')) bodies.push({ url: u.split('?')[0], json: JSON.parse(t) });
      } catch {}
    }
  });

  const url = `https://www.douyin.com/search/${encodeURIComponent(kw)}?type=user`;
  console.log('打开', url);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(9000);
  await page.evaluate(() => { const s = document.scrollingElement; if (s) s.scrollTop = 400; }).catch(() => {});
  await sleep(4000);

  const users = [];
  for (const b of bodies) {
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach(walk); return; }
      const nick = o.nickname || o.nick_name;
      const sec = o.sec_uid || o.secUid;
      if (nick && sec) users.push({ nick, sec_uid: sec, fans: o.follower_count ?? o.fans_count ?? null, unique_id: o.unique_id || o.short_id || null });
      Object.values(o).forEach(walk);
    };
    walk(b.json);
  }
  const uniq = [...new Map(users.map((u) => [u.sec_uid, u])).values()];
  console.log(`\n命中账号 ${uniq.length} 个:`);
  for (const u of uniq) console.log(`  ${u.nick}  fans=${u.fans}  ${u.sec_uid}`);

  fs.writeFileSync(path.join(ROOT, 'out', 'bench2', 'user_search.json'), JSON.stringify({ kw, users: uniq }, null, 1));
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
