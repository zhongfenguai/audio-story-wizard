/**
 * 只读:走首页搜索框 -> 用户 tab,抓取该关键词下的用户列表(昵称/粉丝/签名/sec_uid)。
 * 坑:直接访问 /search/ 会被验证码拦,必须走首页搜索框打字。
 * 只读,绝不点赞/评论/关注/发布。
 *
 * 用法: node probe/search_users.cjs "<关键词>" [--out out/users] [--dump /tmp/dump_dir]
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : 'out/users');
const dumpIdx = args.indexOf('--dump');
const dumpDir = dumpIdx >= 0 ? args[dumpIdx + 1] : '/tmp/dysearch_dump';
const kw = args.filter((a, i) => !a.startsWith('--') && !(outIdx >= 0 && i === outIdx + 1) && !(dumpIdx >= 0 && i === dumpIdx + 1))[0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!kw) { console.error('用法: node probe/search_users.cjs "<关键词>"'); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(dumpDir, { recursive: true });

  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const hits = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (/\.(png|jpg|jpeg|webp|gif|css|woff2?|js|mp4|m4s|ico)(\?|$)/i.test(u)) return;
    try {
      const t = await res.text();
      if (t && t.includes('sec_uid') && t.length > 200) hits.push({ url: u.split('?')[0], body: t });
    } catch {}
  });

  await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(7000);
  const el = await page.$('input[placeholder*="搜索"]');
  if (!el) { console.error('找不到搜索框'); process.exit(3); }
  await el.evaluate((e) => e.focus());
  await sleep(400);
  await page.keyboard.type(kw, { delay: 90 });
  await sleep(900);
  await page.keyboard.press('Enter');
  await sleep(9000);
  // 切到「用户」tab
  const clicked = await page.evaluate(() => {
    const t = Array.from(document.querySelectorAll('*')).find((x) => x.children.length === 0 && /^用户$/.test((x.innerText || '').trim()));
    if (t) { t.click(); return true; }
    return false;
  }).catch(() => false);
  await sleep(8000);
  await page.evaluate(() => window.scrollBy(0, 800)).catch(() => {});
  await sleep(4000);

  console.log(`关键词「${kw}」  用户tab点击=${clicked}  命中响应=${hits.length}`);
  const safeKw = kw.replace(/[^\w\u4e00-\u9fa5]/g, '_');
  const dumpFile = path.join(dumpDir, `${safeKw}.json`);
  fs.writeFileSync(dumpFile, JSON.stringify(hits, null, 1));
  console.log(`dump -> ${dumpFile}`);

  // 尽力直接提取:搜「昵称 + sec_uid + follower」的成对结构
  const users = [];
  const seen = new Set();
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    const nick = o.nickname || o.nick_name;
    const su = o.sec_uid;
    if (nick && su && !seen.has(su)) {
      seen.add(su);
      users.push({ nick, sec_uid: su, fans: o.follower_count ?? o.mplatform_followers_count ?? null, sig: (o.signature || '').slice(0, 60), unique_id: o.unique_id || o.short_id || null });
    }
    // 兼容 {user_info: {...}} 包装
    if (o.user_info) walk(o.user_info);
    if (o.user) walk(o.user);
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v);
  };
  for (const h of hits) { try { walk(JSON.parse(h.body)); } catch {} }
  users.sort((a, b) => (b.fans || 0) - (a.fans || 0));
  console.log(`提取到用户: ${users.length}`);
  for (const u of users.slice(0, 20)) console.log(`  ${String(u.fans ?? '?').padStart(8)}  ${u.nick.slice(0, 16).padEnd(18)} ${u.sec_uid}`);
  fs.writeFileSync(path.join(outDir, `users_${safeKw}.json`), JSON.stringify(users, null, 1));

  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
