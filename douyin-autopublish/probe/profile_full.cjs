/**
 * 只读:滚动加载直到作品列表不再增长,尽量抓全某账号的全部公开作品。
 * 与 profile_read.cjs 的区别:那个只滚 3 屏(约 50 条),这个滚到底。
 * 只读,绝不发布/点赞/评论/关注。
 *
 * 用法: node probe/profile_full.cjs <sec_uid> [--out out/full] [--max-scroll 40]
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : 'out/full');
const maxIdx = args.indexOf('--max-scroll');
const MAX_SCROLL = maxIdx >= 0 ? Number(args[maxIdx + 1]) : 40;
const secUids = args.filter((a, i) => !a.startsWith('--') && !(outIdx >= 0 && i === outIdx + 1) && !(maxIdx >= 0 && i === maxIdx + 1));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readProfile(browser, secUid) {
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const captured = { profile: null, posts: [] };
  page.on('response', async (res) => {
    const u = res.url();
    try {
      if (/\/aweme\/v1\/web\/user\/profile\/other\//.test(u)) {
        captured.profileOther = JSON.parse(await res.text());
      } else if (/\/aweme\/v1\/web\/aweme\/post\//.test(u)) {
        const t = await res.text();
        const safe = String(t).replace(/"(\w*id)":\s*(\d{15,})/g, '"$1":"$2"');
        captured.posts.push(JSON.parse(safe));
      }
    } catch {}
  });

  const url = `https://www.douyin.com/user/${secUid}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(6000);

  const count = () => captured.posts.reduce((n, p) => n + ((p.aweme_list || []).length), 0);
  // 坑:抖音主页作品列表在内部滚动容器里,scrollTo(body) 无效(滚了也不加载)
  //     → 必须发真实滚轮事件,且先把指针移到列表区域
  await page.mouse.move(880, 520).catch(() => {});
  let last = -1, stall = 0;
  for (let i = 0; i < MAX_SCROLL; i++) {
    const c = count();
    if (c === last) { stall++; } else { stall = 0; }
    if (stall >= 4 && i > 5) break;         // 连续 4 次不长 → 到底
    last = c;
    await page.mouse.wheel(0, 1600).catch(() => {});
    await sleep(1800);
  }
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await sleep(1000);

  const title = await page.title().catch(() => '');
  await page.close().catch(() => {});
  return { secUid, finalUrl: url, title, ...captured };
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await connect();
  const results = [];
  for (const uid of secUids) {
    console.log(`\n=== 读取 ${uid} ===`);
    const r = await readProfile(browser, uid);
    const p = (r.profileOther && (r.profileOther.user || r.profileOther)) || null;
    const nick = p && (p.nickname || p.nick_name);
    const sig = p && p.signature;
    const fans = p && (p.follower_count ?? p.mplatform_followers_count);
    const awemeCount = p && p.aweme_count;
    const totalFavorited = p && p.total_favorited;   // 总获赞(权威字段)
    console.log(`昵称: ${nick || '(未取到)'}`);
    console.log(`签名: ${JSON.stringify(sig || '')}`);
    console.log(`粉丝: ${fans ?? '?'}  作品数: ${awemeCount ?? '?'}  总获赞: ${totalFavorited ?? '?'}`);

    const works = [];
    for (const pg of r.posts) for (const a of (pg.aweme_list || [])) works.push(a);
    const seen = new Set(); const uniq = [];
    for (const w of works) { if (seen.has(w.aweme_id)) continue; seen.add(w.aweme_id); uniq.push(w); }
    console.log(`作品抓取: ${uniq.length} / ${awemeCount ?? '?'} 条 (响应 ${r.posts.length} 页)`);

    const rows = uniq.map((a) => {
      const st = a.statistics || {};
      return {
        aweme_id: a.aweme_id,
        desc: (a.desc || '').replace(/\n/g, ' '),
        duration_ms: (a.video && a.video.duration) || a.duration || null,
        digg: st.digg_count, comment: st.comment_count, share: st.share_count, collect: st.collect_count,
        create_time: a.create_time ? new Date(a.create_time * 1000).toISOString().slice(0, 19).replace('T', ' ') : null,
        is_top: a.is_top || 0,
      };
    }).sort((x, y) => (y.digg || 0) - (x.digg || 0));

    for (const w of rows.slice(0, 12)) {
      const sec = w.duration_ms ? Math.round(w.duration_ms / 1000) : '?';
      console.log(`  ${String(sec).padStart(3)}s 赞${String(w.digg).padStart(7)} 评${String(w.comment).padStart(5)} 转${String(w.share).padStart(6)}  ${w.create_time || ''}  ${w.desc.slice(0, 44)}`);
    }
    results.push({ secUid: uid, nick, sig, fans, aweme_count: awemeCount, total_favorited: totalFavorited, title: r.title, works: rows });
  }
  const outFile = path.join(outDir, 'profiles_full.json');
  fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
  console.log(`\n原始数据 -> ${outFile}`);
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
