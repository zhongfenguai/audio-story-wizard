/**
 * 抓取登录二维码 -> out/qr.png，供手机扫码。
 * 可重复执行以刷新二维码（二维码会过期）。
 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { OUT, LOGIN_URL } = require('./lib/config.cjs');

(async () => {
  const browser = await connect();

  const auth = await getAuthCookies(browser);
  if (auth.length) {
    console.log('ALREADY_LOGGED_IN', auth.map((c) => c.name).join(','));
    await browser.disconnect();
    return;
  }

  const page = await getCreatorPage(browser);
  await page.goto(LOGIN_URL, { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 3000));

  // 找二维码：抖音登录二维码 = 方形 base64 PNG（自然尺寸 512x512），
  // class 是 CSS-module 哈希不可依赖，故按 PNG 签名 + 尺寸打分。
  const handle = await page.evaluateHandle(() => {
    const cands = [];
    const all = document.querySelectorAll('canvas, img, [class*=qr], [class*=Qr], [class*=QR]');
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 80) continue;
      const ratio = r.width / r.height;
      if (ratio < 0.8 || ratio > 1.25) continue;

      const cls = String(el.className || '');
      const src = String((el.getAttribute && el.getAttribute('src')) || '');
      const nw = el.naturalWidth || 0;
      const nh = el.naturalHeight || 0;

      let score = 0;
      // 最可靠特征：抖音二维码是 512x512 的 base64 PNG
      if (/^data:image\/png;base64,iVBORw0KGgo/.test(src)) score += 5;
      if (nw >= 256 && nw === nh) score += 3;
      if (/qrcode|qr-code|qr_code/i.test(cls) || /qrcode|qr_code/i.test(src)) score += 5;
      if (r.width >= 120 && r.width <= 320) score += 2;
      const cx = r.x + r.width / 2;
      if (cx > window.innerWidth * 0.3 && cx < window.innerWidth * 0.75) score += 1;
      // 排除整屏装饰 canvas / 大背景图
      if (r.width > 500 || r.height > 500) score -= 10;
      if (cls.includes('ascii-canvas')) score -= 20;

      cands.push({ el, score });
    }
    cands.sort((a, b) => b.score - a.score);
    return cands.length && cands[0].score > 0 ? cands[0].el : null;
  });

  const el = handle.asElement();
  if (!el) {
    // 兜底：整页截图
    const full = path.join(OUT, 'qr_full.png');
    await page.screenshot({ path: full });
    console.log('QR_ELEMENT_NOT_FOUND');
    console.log('FALLBACK_FULL', full);
    await browser.disconnect();
    process.exit(2);
  }

  const info = await el.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { tag: e.tagName, cls: String(e.className || ''), w: Math.round(r.width), h: Math.round(r.height) };
  });

  // 稍微外扩，避免裁掉二维码边缘
  const box = await el.boundingBox();
  const pad = 8;
  const out = path.join(OUT, 'qr.png');
  await page.screenshot({
    path: out,
    clip: {
      x: Math.max(0, box.x - pad),
      y: Math.max(0, box.y - pad),
      width: box.width + pad * 2,
      height: box.height + pad * 2,
    },
  });

  fs.writeFileSync(path.join(OUT, 'qr_meta.json'), JSON.stringify({ info, box, at: new Date().toISOString() }, null, 2));
  console.log('QR_READY', out, JSON.stringify(info));
  await browser.disconnect();
})().catch((e) => {
  console.error('QR_FAILED', e.message);
  process.exit(1);
});
