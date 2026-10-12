/**
 * 只读:判断一条长视频的画面是"静态"还是"轮播/有变化"
 * 关键:每次 seek 后必须读回 currentTime 确认生效,并校验页面没被推荐流切走;
 *       用 PNG 的 md5 比较不同时间点的画面是否真的相同。
 * 约束:只读。不点赞、不评论、不发布。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : 'out/bench');
const ids = args.filter((a, i) => !a.startsWith('--') && !(outIdx >= 0 && i === outIdx + 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex').slice(0, 12);

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await connect();
  for (const id of ids) {
    const page = await browser.newPage();
    await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await sleep(7000);
    // 停掉自动播放,避免推荐流把视频换掉
    await page.evaluate(() => { const v = document.querySelector('video'); if (v) { v.pause(); v.muted = true; } }).catch(() => {});

    const urlAfter = page.url();
    const info = await page.evaluate(() => {
      const v = document.querySelector('video');
      return v ? { duration: v.duration, w: v.videoWidth, h: v.videoHeight } : null;
    });
    console.log(`\n=== ${id}`);
    console.log(`  打开后 URL: ${urlAfter.slice(0, 70)}`);
    console.log(`  视频: ${info ? `${info.w}x${info.h}, ${Math.round(info.duration)}s` : '未找到 video 元素'}`);

    const rows = [];
    for (const t of [5, 300, 900, Math.max(5, Math.floor((info?.duration || 100) - 30))]) {
      const actual = await page.evaluate(async (tt) => {
        const v = document.querySelector('video');
        if (!v) return null;
        v.pause();
        v.currentTime = tt;
        await new Promise((r) => setTimeout(r, 2500));
        return v.currentTime;
      }, t).catch(() => null);
      if (actual == null) continue;
      const el = await page.$('video');
      const f = path.join(outDir, `static_${id}_${t}s.png`);
      if (el) await el.screenshot({ path: f }).catch(() => {});
      rows.push({ target: t, actual: Number(actual).toFixed(1), file: path.basename(f), md5: md5(f) });
    }
    for (const r of rows) console.log(`  目标 ${String(r.target).padStart(5)}s  实际 ${String(r.actual).padStart(7)}s  md5=${r.md5}  ${r.file}`);
    const uniq = new Set(rows.map((r) => r.md5));
    console.log(`  >>> 不同画面数: ${uniq.size} / ${rows.length}  ${uniq.size === 1 ? '(画面全程相同 = 静态图)' : '(画面有变化)'}`);
    await page.close().catch(() => {});
  }
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
