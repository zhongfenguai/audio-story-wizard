/**
 * 长期驻留浏览器（视频号）——固定 CDP 端口 + 持久化 profile。
 *
 *   node serve.cjs --account "可燃冰冰冰-"        # headless
 *   HEADLESS=0 node serve.cjs --account "..."     # 有头窗口（扫码/快捷登录时用）
 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { CHROME, PROFILE, OUT, PORT, CDP, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');

const headless = process.env.HEADLESS !== '0';

(async () => {
  fs.mkdirSync(PROFILE, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });

  console.log('ACCOUNT', ACCOUNT_NAME, '| finderId', ACCOUNT.finderId || '未登记');
  console.log('PORT', PORT, '| PROFILE', PROFILE);
  console.log('OUT', OUT);

  try {
    const r = await fetch(`${CDP}/json/version`);
    if (r.ok) {
      const v = await r.json();
      console.log('ALREADY_UP', CDP, v.Browser);
      process.exit(0);
    }
  } catch { /* 没起就正常 */ }

  const args = [
    `--remote-debugging-port=${PORT}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1440,960',
    '--lang=zh-CN',
  ];
  if (!headless) args.push('--window-position=60,60', '--new-window');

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
  console.log('BROWSER_UP', ws, '| HEADLESS', headless);

  const shutdown = async () => { try { await browser.close(); } catch {} process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  setInterval(() => {}, 1 << 30);
})().catch((e) => { console.error('SERVE_FAILED', e.message); process.exit(1); });
