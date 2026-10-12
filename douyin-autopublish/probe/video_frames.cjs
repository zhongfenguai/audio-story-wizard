/**
 * 只读:打开指定抖音视频详情页,在若干时间点截帧,判断画面形式(静态封面 / 图片轮播 / 实拍)
 * 约束:只读。不点赞、不评论、不发布。
 * 用法: node probe/video_frames.cjs <aweme_id> [<aweme_id> ...] --out out/bench
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : 'out/bench');
const ids = args.filter((a, i) => !a.startsWith('--') && !(outIdx >= 0 && i === outIdx + 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function frames(browser, awemeId) {
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  await page.goto(`https://www.douyin.com/video/${awemeId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(7000);

  const meta = await page.evaluate(() => {
    const v = document.querySelector('video');
    if (!v) return { hasVideo: false };
    v.muted = true;
    v.play().catch(() => {});
    return { hasVideo: true, duration: v.duration, w: v.videoWidth, h: v.videoHeight, src: (v.src || '').slice(0, 120), poster: v.poster };
  });

  const shots = [];
  const targets = [3, 60, 300, 900];
  for (const t of targets) {
    const ok = await page.evaluate(async (tt) => {
      const v = document.querySelector('video');
      if (!v || !isFinite(v.duration) || v.duration <= tt) return false;
      v.currentTime = tt;
      await new Promise((r) => setTimeout(r, 1500));
      return true;
    }, t).catch(() => false);
    if (!ok) continue;
    const f = path.join(outDir, `frame_${awemeId}_${t}s.png`);
    // 只截播放器区域,避免把整页 UI 截进去
    const el = await page.$('video');
    if (el) await el.screenshot({ path: f }).catch(() => {});
    else await page.screenshot({ path: f });
    shots.push({ at: t, file: f });
  }
  await page.close().catch(() => {});
  return { awemeId, meta, shots };
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await connect();
  const all = [];
  for (const id of ids) {
    const r = await frames(browser, id);
    console.log(`\n=== ${id}`);
    console.log('  元数据:', JSON.stringify(r.meta));
    for (const s of r.shots) console.log(`  截帧 ${s.at}s -> ${s.file}`);
    all.push(r);
  }
  fs.writeFileSync(path.join(outDir, 'frames.json'), JSON.stringify(all, null, 1));
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
