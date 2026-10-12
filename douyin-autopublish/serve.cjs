/**
 * 长期驻留浏览器：固定 CDP 端口 + 持久化 profile（**按账号一套**）
 *
 * 多账号：一个抖音号起一个实例，端口与 profile 目录都在 accounts.json 里登记。
 *   node serve.cjs --account "示例账号"      # → 端口 9222 + profile/
 *   node serve.cjs --account "第二个号"      # → 端口 9223 + profile-b/（举例）
 * 省略 --account 时用 accounts.json 的 default。两个实例可以同时开着，互不干扰。
 *
 * ⚠️ 绝对不要把两个号登进同一个实例：creator.douyin.com 同域，cookie 只存一套，
 *    后登的会把前一个顶掉（表现为"号自己变了"）。
 *
 * HEADLESS=0 node serve.cjs --account "..."  -> 有头窗口（扫码登录时实时可见）
 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { CHROME, PROFILE, OUT, PORT, CDP, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');

const headless = process.env.HEADLESS !== '0';

(async () => {
  fs.mkdirSync(PROFILE, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });

  console.log('ACCOUNT', ACCOUNT_NAME, '| douyinId', ACCOUNT.douyinId || '未登记', '| uid', ACCOUNT.uid || '未登记');
  console.log('PORT', PORT, '| PROFILE', PROFILE);
  console.log('OUT', OUT);

  // 已经在跑就别重复启动（第二次启动会因 userDataDir 被占而失败，报错很难懂）
  try {
    const r = await fetch(`${CDP}/json/version`);
    if (r.ok) {
      const v = await r.json();
      console.log('ALREADY_UP', CDP, v.Browser);
      console.log('账号「' + ACCOUNT_NAME + '」的浏览器已经在跑了，不用重复启动。');
      console.log('（想确认它登的是哪个号： node whoami.cjs）');
      process.exit(0);
    }
  } catch { /* 没起就是正常的 */ }

  const args = [
    `--remote-debugging-port=${PORT}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1440,960',
    '--lang=zh-CN',
  ];
  if (!headless) {
    // 有头：放到屏幕左上角固定位置，保证可见
    args.push('--window-position=60,60', '--new-window');
  }

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless,
    userDataDir: PROFILE,
    args,
    defaultViewport: headless ? { width: 1440, height: 900 } : null,
    protocolTimeout: 300000,
  });

  const ws = browser.wsEndpoint();
  fs.writeFileSync(path.join(OUT, 'ws.txt'), ws);
  console.log('BROWSER_UP', ws);
  console.log('HEADLESS', headless);
  console.log('CDP', CDP);

  const shutdown = async () => {
    try { await browser.close(); } catch {}
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  setInterval(() => {}, 1 << 30);
})().catch((e) => {
  console.error('SERVE_FAILED', e.message);
  process.exit(1);
});
