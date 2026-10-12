/**
 * 只读:读取指定抖音用户主页(他人)的公开信息与作品列表
 * 方式:打开主页,录页面自身发出的只读 XHR(profile/other + aweme/post),不伪造签名
 * 约束:只读,绝不发布/点赞/评论/关注
 *
 * 用法: node probe/profile_read.cjs <sec_uid> [<sec_uid> ...] --out out/bench
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { OUT, ROOT } = require('../lib/config.cjs');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : 'out/bench');
const secUids = args.filter((a, i) => !a.startsWith('--') && !(outIdx >= 0 && i === outIdx + 1));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readProfile(browser, secUid) {
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const captured = { profile: null, posts: [] };
  page.on('response', async (res) => {
    const u = res.url();
    try {
      // 关键:self 是登录者自己,other 才是目标博主。必须分开存,不能让 self 覆盖 other。
      if (/\/aweme\/v1\/web\/user\/profile\/other\//.test(u)) {
        captured.profileOther = JSON.parse(await res.text());
      } else if (/\/aweme\/v1\/web\/user\/profile\/self\//.test(u)) {
        captured.profileSelf = JSON.parse(await res.text());
      } else if (/\/aweme\/v1\/web\/aweme\/post\//.test(u)) {
        const t = await res.text();
        // 19 位 id 超过 2^53,先转字符串再 parse,避免精度截断
        const safe = String(t).replace(/"(\w*id)":\s*(\d{15,})/g, '"$1":"$2"');
        captured.posts.push(JSON.parse(safe));
      }
    } catch {}
  });

  const url = `https://www.douyin.com/user/${secUid}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(6000);
  // 滚两屏触发作品列表懒加载
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.scrollBy(0, 1200));
    await sleep(2500);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(1200);

  const shot = path.join(outDir, `profile_${secUid.slice(-8)}.png`);
  await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
  const title = await page.title().catch(() => '');

  await page.close().catch(() => {});
  return { secUid, finalUrl: url, title, shot, ...captured };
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
    const total = p && p.aweme_count;
    console.log(`昵称: ${nick || '(未取到)'}`);
    console.log(`签名: ${sig || '(空)'}`);
    console.log(`粉丝: ${fans ?? '(未取到)'}  作品数: ${total ?? '(未取到)'}`);
    console.log(`页面标题: ${r.title}`);
    const works = [];
    for (const pg of r.posts) for (const a of (pg.aweme_list || [])) works.push(a);
    const seen = new Set(); const uniq = [];
    for (const w of works) { if (seen.has(w.aweme_id)) continue; seen.add(w.aweme_id); uniq.push(w); }
    console.log(`作品抓取: ${uniq.length} 条 (响应 ${r.posts.length} 页)`);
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
    for (const w of rows.slice(0, 15)) {
      const sec = w.duration_ms ? Math.round(w.duration_ms / 1000) : '?';
      console.log(`  ${String(sec).padStart(3)}s 赞${String(w.digg).padStart(7)} 评${String(w.comment).padStart(5)} 转${String(w.share).padStart(6)}  ${w.create_time || ''}  ${w.desc.slice(0, 46)}`);
    }
    results.push({ secUid: uid, nick, sig, fans, total, title: r.title, shot: r.shot, works: rows, raw_profile: r.profileOther, profile_self_note: r.profileSelf ? ((r.profileSelf.user||{}).nickname || 'self') : null });
  }
  const outFile = path.join(outDir, 'profiles.json');
  fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
  console.log(`\n原始数据 -> ${outFile}`);
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
