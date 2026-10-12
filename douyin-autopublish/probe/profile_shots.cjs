/**
 * 临时排障：打开他人主页，按几个滚动位置截图（看布局/排版/配色/行距）。只读。
 * 用法: node probe/tmp_profile_shots.cjs <sec_uid> [width] [height]
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const uid = process.argv[2];
const W = Number(process.argv[3] || 1440);
const H = Number(process.argv[4] || 900);
const outDir = '/tmp/dyshots';
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });

  await page.goto(`https://www.douyin.com/user/${uid}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(9000);

  const tag = `${W}x${H}`;
  const shots = [];
  for (const [i, y] of [0, 500, 1000, 1600].entries()) {
    await page.evaluate((yy) => window.scrollTo(0, yy), y).catch(() => {});
    await sleep(2200);
    const p = path.join(outDir, `p_${tag}_y${y}.png`);
    await page.screenshot({ path: p, fullPage: false }).catch(() => {});
    shots.push(p);
  }

  const head = await page.evaluate(() => {
    const t = (document.body && document.body.innerText) || '';
    const imgs = Array.from(document.querySelectorAll('img')).map((i) => ({
      w: i.naturalWidth, h: i.naturalHeight, src: (i.src || '').slice(0, 90), box: i.getBoundingClientRect().width > 0,
    })).filter((i) => i.box).slice(0, 24);
    const fonts = Array.from(document.querySelectorAll('*')).slice(0, 4000).map((e) => getComputedStyle(e).fontFamily).filter(Boolean);
    const uniqFont = [...new Set(fonts)].slice(0, 8);
    return { text: t.slice(0, 1200), imgs, fonts: uniqFont };
  }).catch(() => ({}));

  console.log('TITLE:', await page.title().catch(() => ''));
  console.log('--- HEADER TEXT ---');
  console.log((head.text || '').slice(0, 900));
  console.log('--- FONTS ---', JSON.stringify(head.fonts || []));
  console.log('--- IMGs ---');
  for (const i of (head.imgs || [])) console.log(`  ${i.w}x${i.h}  ${i.src}`);
  console.log('SHOTS:', shots.join(' '));

  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
