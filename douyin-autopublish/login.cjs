/**
 * 扫码登录（自动刷新二维码版）—— 按账号执行，一个号一份登录态
 *
 * - 持续把最新二维码写入 <账号输出目录>/qr.png（多账号各写各的，不会互相覆盖）
 * - 检测到二维码失效自动刷新
 * - 登录成功 → **立刻核对是不是你要登的那个号**，不符直接停（扫错号是"发错号"的唯一入口）
 *
 * 用法: node login.cjs --account "示例账号" [总超时秒数]
 *   ⚠️ 先起对应实例，否则会报 BROWSER_NOT_UP：
 *       node serve.cjs --account "示例账号"      （另开一个终端）
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { assertAccount } = require('./lib/account_guard.cjs');
const accounts = require('./lib/accounts.cjs');
const { OUT, LOGIN_URL, CREATOR_HOME, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');

fs.mkdirSync(OUT, { recursive: true });
console.log(accounts.banner(ACCOUNT, '正在登录账号'));
console.log('二维码将写到', path.join(OUT, 'qr.png'));

// 超时秒数取**任意位置**的纯数字参数：写死 argv[2] 时，`login.cjs --account "X" 900`
// 会把 '--account' 当秒数 → NaN → while 条件恒假 → 一上来就 LOGIN_TIMEOUT（2026-10-12 踩到）
const TOTAL = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 900) * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const QR_FINDER = () => {
  const cands = [];
  for (const el of document.querySelectorAll('img, canvas')) {
    const r = el.getBoundingClientRect();
    if (r.width < 80 || r.height < 80) continue;
    const ratio = r.width / r.height;
    if (ratio < 0.8 || ratio > 1.25) continue;
    const src = String((el.getAttribute && el.getAttribute('src')) || '');
    const nw = el.naturalWidth || 0;
    const nh = el.naturalHeight || 0;
    let score = 0;
    if (/^data:image\/png;base64,iVBORw0KGgo/.test(src)) score += 5;
    if (nw >= 256 && nw === nh) score += 3;
    if (r.width >= 120 && r.width <= 320) score += 2;
    if (r.width > 500 || r.height > 500) score -= 10;
    cands.push({ el, score });
  }
  cands.sort((a, b) => b.score - a.score);
  return cands.length && cands[0].score > 0 ? cands[0].el : null;
};

(async () => {
  const browser = await connect();
  const started = Date.now();
  const page = await getCreatorPage(browser);

  let round = 0;
  while (Date.now() - started < TOTAL) {
    round += 1;
    await page.goto(LOGIN_URL, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {});
    await sleep(3500);

    // 抓码
    // 扫码成功会销毁登录页执行环境，抓码失败后继续检查跳转结果。
    const handle = await page.evaluateHandle(QR_FINDER).catch(() => null);
    const el = handle ? handle.asElement() : null;
    if (el) {
      const box = await el.boundingBox().catch(() => null);
      if (box) {
        const pad = 10;
        await page.screenshot({
          path: path.join(OUT, 'qr.png'),
          clip: {
            x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad),
            width: box.width + pad * 2, height: box.height + pad * 2,
          },
        }).catch(() => {});
        console.log(`QR_READY round=${round} at=${new Date().toISOString()}`);
      }
    } else {
      console.log(`QR_NOT_FOUND round=${round}（可能已是登录态，继续检测）`);
    }
    if (handle) await handle.dispose().catch(() => {});

    // 内层轮询：**原地等**，不许导航走 ——
    // 用户在 App 里确认登录时,登录态靠「当前页面自己跳转」种 cookie;
    // ep007 实测:循环里 goto CREATOR_HOME 每几秒拽走页面一次,握手被打断,
    // 扫码+确认也登录不上。只看 URL 与页面文本,失效才刷新二维码。
    const innerEnd = Date.now() + 240000;
    let needRefresh = false;
    let loggedIn = false;
    while (Date.now() < innerEnd && Date.now() - started < TOTAL) {
      await sleep(3000);
      const url = page.url();
      const head = await page.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => '');
      if (/creator-micro\/(home|content)/.test(url) && !/扫码登录/.test(head)) { loggedIn = true; break; }
      if (/已失效|已过期|二维码失效|点击刷新|重新获取|刷新二维码/.test(head)) { needRefresh = true; break; }
    }
    if (loggedIn) {
      await sleep(2500);
      console.log('LOGIN_OK', page.url());
      await page.screenshot({ path: path.join(OUT, 'home.png') }).catch(() => {});

      // 🔴 登录后立刻核对身份 —— 扫错号是"发错号"的唯一入口，这里必须拦
      const r = await assertAccount(page, ACCOUNT);
      if (!r.ok) {
        console.log('LOGIN_ACCOUNT_MISMATCH 你扫的这个号和登记表对不上，流程已停。');
        console.log('  → 若刚才扫错了：手机 App 里退出登录，重跑本命令再扫一次。');
        console.log('  → 若这就是你要的号：把它的 uid/抖音号 写进 accounts.json（或跑 node whoami.cjs --fix 自动回填），再继续。');
        await browser.disconnect();
        process.exit(4);
      }
      console.log('LOGIN_VERIFIED', ACCOUNT_NAME, 'uid=' + r.id.uid, '抖音号=' + (r.id.douyinId || '未知'));
      await browser.disconnect();
      return;
    }
    if (!needRefresh) console.log('QR_TIMEOUT_REFRESHING');
  }

  console.log('LOGIN_TIMEOUT');
  await browser.disconnect();
  process.exit(3);
})().catch((e) => { console.error('LOGIN_FAILED', e.message); process.exit(1); });
