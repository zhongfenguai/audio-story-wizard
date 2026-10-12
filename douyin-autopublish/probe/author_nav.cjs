/**
 * 只读:从视频页点进作者主页,读取真实 sec_uid 与主页数据
 * 约束:只读。不点赞、不评论、不关注、不发布。
 * 用法: node probe/author_nav.cjs <aweme_id>
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');
const { ROOT } = require('../lib/config.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const id = process.argv[2];

(async () => {
  const browser = await connect();
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  const seen = new Map();
  page.on('response', async (res) => {
    const u = res.url();
    if (/profile\/other|aweme\/post/.test(u)) {
      try { seen.set(u.split('?')[0], JSON.parse(await res.text())); } catch {}
    }
  });

  await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(8000);

  // 点作者名/头像 -> 让页面自己跳转
  const clicked = await page.evaluate(() => {
    const cands = [
      '[data-e2e="video-author-name"]',
      '[data-e2e="video-author-avatar"]',
      'a[href*="/user/"]:not([href*="/user/self"])',
    ];
    for (const sel of cands) {
      const el = document.querySelector(sel);
      if (el) {
        const a = el.closest('a') || el;
        a.click();
        return sel;
      }
    }
    return null;
  }).catch(() => null);
  console.log('点击选择器:', clicked);

  await sleep(9000);
  const url = page.url();
  console.log('跳转后 URL:', url);

  const info = await page.evaluate(() => ({
    title: document.title,
    body: (document.body.innerText || '').slice(0, 400),
    notFound: (document.body.innerText || '').includes('用户不存在'),
  })).catch(() => ({}));
  console.log('标题:', info.title, '| 用户不存在:', info.notFound);
  console.log('页面文本:', (info.body || '').replace(/\n+/g, ' | ').slice(0, 300));

  fs.mkdirSync(path.join(ROOT, 'out', 'bench2'), { recursive: true });
  await page.screenshot({ path: path.join(ROOT, 'out', 'bench2', 'author_nav.png') }).catch(() => {});
  fs.writeFileSync(path.join(ROOT, 'out', 'bench2', 'author_nav.json'), JSON.stringify({ url, info, apis: [...seen.keys()] }, null, 1));
  console.log('接口:', [...seen.keys()].join('\n       '));

  await page.close().catch(() => {});
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
