/**
 * 轮询等待扫码登录完成，并把登录态固化在 profile 里。
 * 用法: node waitlogin.cjs [超时秒数]
 */
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { CREATOR_HOME } = require('./lib/config.cjs');

const TIMEOUT = Number(process.argv[2] || 300) * 1000;

(async () => {
  const browser = await connect();
  const started = Date.now();
  let logged = false;

  while (Date.now() - started < TIMEOUT) {
    const auth = await getAuthCookies(browser);
    if (auth.length) {
      logged = true;
      console.log('LOGIN_DETECTED', auth.map((c) => c.name).join(','));
      break;
    }
    const waited = Math.round((Date.now() - started) / 1000);
    if (waited % 15 < 6) console.log(`... waiting ${waited}s`);
    await new Promise((r) => setTimeout(r, 6000));
  }

  if (!logged) {
    console.log('LOGIN_TIMEOUT');
    await browser.disconnect();
    process.exit(3);
  }

  // 确认身份
  try {
    const page = await getCreatorPage(browser);
    await page.goto(CREATOR_HOME, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 4000));
    const who = await page.evaluate(() => {
      const txt = document.body.innerText.slice(0, 1500);
      return { url: location.href, head: txt };
    });
    console.log('LOGGED_IN_URL', who.url);
    console.log('PAGE_HEAD', who.head.replace(/\n+/g, ' | ').slice(0, 400));
  } catch (e) {
    console.log('WHOAMI_FAILED', e.message);
  }

  console.log('LOGIN_OK');
  await browser.disconnect();
})().catch((e) => {
  console.error('WAIT_FAILED', e.message);
  process.exit(1);
});
