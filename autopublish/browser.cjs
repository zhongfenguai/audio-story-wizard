const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { connectSocket, getJSON } = require('./cdp.cjs');

/** 命令行模式优先于环境变量，日常发布默认无头。 */
function headlessMode(argv = process.argv, env = process.env) {
  if (argv.includes('--headed') && argv.includes('--headless')) throw new Error('BROWSER_MODE_CONFLICT');
  if (argv.includes('--headed')) return false;
  if (argv.includes('--headless')) return true;
  return env.HEADLESS !== '0';
}

/** 从实际浏览器读取模式，避免把扫码窗口误当成后台实例。 */
async function inspectBrowser(cdpURL) {
  const version = await getJSON(cdpURL + '/json/version');
  const cdp = await connectSocket(version.webSocketDebuggerUrl);
  try {
    const info = await cdp.send('Browser.getVersion');
    let args = null;
    try { args = (await cdp.send('Browser.getBrowserCommandLine')).arguments; } catch { /* 手动启动可能未启用此命令。 */ }
    const headless = args ? args.some((arg) => /^--headless(?:=|$)/.test(arg)) : /HeadlessChrome/.test(info.userAgent);
    return { headless, browser: info.product, args };
  } finally { cdp.close(); }
}

/** 视频号操作默认要求后台实例；人工排障需显式放行可见窗口。 */
async function assertBackgroundBrowser(cdpURL) {
  if (process.env.ALLOW_VISIBLE_BROWSER === '1') return;
  const info = await inspectBrowser(cdpURL);
  if (!info.headless) {
    throw new Error('BROWSER_VISIBLE 当前是扫码用的有头实例。保存或放弃当前表单后，运行 node serve.cjs --headless --restart；人工排障可设 ALLOW_VISIBLE_BROWSER=1。');
  }
}

/** 两个平台共用常驻实例管理；只有显式 --restart 才关闭已有浏览器。 */
async function serveBrowser(config) {
  const { CHROME, PROFILE, OUT, PORT, CDP, ACCOUNT_NAME } = config;
  const headless = headlessMode();
  let existing = null;
  // 端口有响应时必须完成检查，不能把检查失败当成未启动。
  try { existing = await inspectBrowser(CDP); }
  catch (error) { if (error.cause?.code !== 'ECONNREFUSED') throw error; }
  if (existing) {
    const profileArg = existing.args?.find((arg) => arg.startsWith('--user-data-dir='));
    if (!profileArg || path.resolve(profileArg.slice('--user-data-dir='.length)) !== path.resolve(PROFILE)) {
      throw new Error('BROWSER_PROFILE_MISMATCH 端口上的实例未确认使用当前账号 profile，拒绝复用或重启。');
    }
    if (process.argv.includes('--restart')) {
      const version = await getJSON(CDP + '/json/version');
      const cdp = await connectSocket(version.webSocketDebuggerUrl);
      try { await cdp.send('Browser.close').catch((error) => { if (error.message !== 'CDP_CLOSED') throw error; }); }
      finally { cdp.close(); }
      // 等 profile 锁释放；新进程不能与旧进程共用登录态目录。
      const until = Date.now() + 10000;
      while (true) {
        try { await getJSON(CDP + '/json/version'); }
        catch (error) {
          if (error.cause?.code === 'ECONNREFUSED') break;
          throw error;
        }
        if (Date.now() >= until) throw new Error('BROWSER_STOP_TIMEOUT');
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    } else {
      if (existing.headless !== headless) {
        throw new Error('BROWSER_MODE_MISMATCH 当前实例为' + (existing.headless ? '无头' : '有头')
          + '，目标为' + (headless ? '无头' : '有头') + '。保存或放弃当前表单后，加 --restart 切换。');
      }
      console.log('ALREADY_UP', CDP, existing.browser, '| HEADLESS', existing.headless);
      return;
    }
  }
  fs.mkdirSync(PROFILE, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless,
    userDataDir: PROFILE,
    args: [
      `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*',
      '--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--window-size=1440,960', '--lang=zh-CN',
      // 常驻实例访问视频站，HTTP 缓存不限会涨到数 GB；256MB 由 Chrome 自动淘汰，登录态不受影响。
      '--disk-cache-size=268435456', '--media-cache-size=268435456',
    ],
    defaultViewport: headless ? { width: 1440, height: 900 } : null,
    protocolTimeout: 300000,
  });
  fs.writeFileSync(path.join(OUT, 'ws.txt'), browser.wsEndpoint());
  console.log('BROWSER_UP', ACCOUNT_NAME, CDP, '| HEADLESS', headless);
  const shutdown = async () => { try { await browser.close(); } finally { process.exit(0); } };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  browser.once('disconnected', () => process.exit(0));
}

module.exports = { headlessMode, inspectBrowser, assertBackgroundBrowser, serveBrowser };
