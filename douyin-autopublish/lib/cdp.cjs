const puppeteer = require('puppeteer-core');
const { CDP, ACCOUNT_NAME } = require('./config.cjs');

/**
 * 🔴 把 puppeteer 的 `ElementHandle.click()` 换成「页面内 DOM click」（全局 patch，幂等，只装一次）。
 *
 * 为什么必须换（2026-10-10 ep012 实测，与 2026-10-08 headless 那次填标题超时同源）：
 *   抖音编辑页 = 视频播放器 + 「Ai智能推荐封面生成中…」，把渲染（合成）线程占死。
 *   而原生 `click()` 要先算**元素坐标**（`clickablePoint` / `scrollIntoViewIfNeeded`）——这一步走渲染线程
 *   → **>15s 永不返回**，协议超时 300s 后抛 `Runtime.callFunctionOn timed out`。
 *   实测对照（同一页面、同一时刻）：
 *     evaluate + DOM focus  9ms   ✅
 *     keyboard.type         117ms ✅
 *     page.evaluate 读值    8ms   ✅
 *     ElementHandle.click() **超时** ❌   ← 只有它卡
 *   `publish.cjs`（死在 fillTitle）、`do_publish.cjs`（死在 target.click()）、以及 lib
 *   （tags/collection/covers/declare）**全都**栽在这一个点上。
 *
 * 换成页面内 `dispatchMouseEvent(mousedown/mouseup)` + `el.click()` 后，React 的 onClick 照常响应，
 * 产线 lib **一行不改**全部生效（ep012 用这套端到端发布成功）。坐标计算被彻底绕开。
 *
 * 代价与注意：
 *   - 依赖真实**鼠标坐标**的场景不适用（如 HTML5 拖拽、hover 才展开的菜单、需要三击选中的输入框）。
 *     所以 `publish.cjs::fillTitle` 的「三击清空」已改为 `evaluate` 里 `el.select()`。
 *   - 逃生开关：`DOM_CLICK=0` → 保持原生坐标点击（默认关）。
 */
let _domClickInstalled = false;
function installDomClick() {
  if (_domClickInstalled) return;
  if (process.env.DOM_CLICK === '0') { console.log('DOM_CLICK_DISABLED 用原生坐标点击'); return; }
  const EH = puppeteer.ElementHandle;
  if (!EH || !EH.prototype || typeof EH.prototype.click !== 'function') {
    console.log('DOM_CLICK_PATCH_UNAVAILABLE');
    return;
  }
  const orig = EH.prototype.click;
  EH.prototype.click = async function patchedClick(...args) {
    try {
      await this.evaluate((el) => {
        el.scrollIntoView({ block: 'center', inline: 'center' });
        if (typeof el.focus === 'function') el.focus();
        const o = { bubbles: true, cancelable: true, view: window };
        el.dispatchEvent(new MouseEvent('mousedown', o));
        el.dispatchEvent(new MouseEvent('mouseup', o));
        if (typeof el.click === 'function') el.click();
      });
    } catch (e) {
      // 元素已 detached / evaluate 本身失败时才回原生（会卡，但至少语义正确，留日志便于定位）
      console.log('DOM_CLICK_FALLBACK', String(e.message).slice(0, 80));
      return orig.apply(this, args);
    }
  };
  _domClickInstalled = true;
  console.log('DOM_CLICK_PATCHED');
}

// require 本模块即装 patch —— 所有脚本都从这里取 getCreatorPage/getAuthCookies，
// 不依赖它是否走 connect()（do_publish.cjs / edit_publish_now.cjs 就是自己 puppeteer.connect，
// 走不到 connect()，装在模块顶层才能全覆盖）。
installDomClick();

/**
 * 连接**本账号**长期驻留的浏览器实例。
 *
 * ⚠️ 多账号下最常见的失败是"连错端口"：账号 B 的脚本连上 9222（账号 A）→ 整个流程
 *    在 A 的浏览器里跑完，日志一切正常，视频发到了 A 上。所以这里把端口写进错误信息，
 *    并且 lib/account_guard.cjs 还会再核对一次页面上的 uid（双保险）。
 */
async function connect() {
  try {
    return await puppeteer.connect({
      browserURL: CDP,
      defaultViewport: { width: 1440, height: 900 },
      // 视频编辑器很重：headless 无 GPU 时页面线程会被渲染阻塞，默认 180s 的
      // protocolTimeout 实测会被 evaluate 撑爆（2026-10-08 填标题时 Runtime.callFunctionOn timed out）。
      protocolTimeout: 300000,
    });
  } catch (e) {
    throw new Error(
      `BROWSER_NOT_UP 账号「${ACCOUNT_NAME}」的浏览器连不上（${CDP}）。\n`
      + `  → 先另开一个终端跑：  node serve.cjs --account "${ACCOUNT_NAME}"\n`
      + `  → 或者端口配错了：用 node whoami.cjs 看本机各账号实际在哪。\n`
      + `  原始错误：${e.message}`
    );
  }
}

/** 找到已打开的创作者平台标签页，没有就新建 */
async function getCreatorPage(browser, url) {
  const pages = await browser.pages();
  let page = pages.find((p) => /creator\.douyin\.com/.test(p.url()));
  if (!page) page = pages[0] || (await browser.newPage());
  if (url && page.url() !== url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }
  return page;
}

/**
 * 读取全部 Cookie。
 * Chrome 156 起，连上 CDP 后 `browser.cookies()`（browser 级 Storage.getCookies）
 * 会报 "Browser context management is not supported"；改为退到页面级 `page.cookies()`，
 * 它走页面 target 的 Network.getCookies，能拿到 httpOnly 的 sessionid。
 * 常驻浏览器可能一个标签页都没有，这里会按需新建一个 douyin 页面。
 */
async function getSafeCookies(browser) {
  try {
    return await browser.cookies();
  } catch (e) {
    let pages = [];
    try { pages = await browser.pages(); } catch { pages = []; }
    let page = pages.find((p) => /douyin\.com/.test(p.url()));
    if (!page) page = await browser.newPage();
    if (!/douyin\.com/.test(page.url())) {
      await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    }
    return await page.cookies('https://www.douyin.com');
  }
}

/** 读取登录态 */
async function getAuthCookies(browser) {
  const { AUTH_COOKIES } = require('./config.cjs');
  const cookies = await getSafeCookies(browser);
  return cookies.filter((c) => AUTH_COOKIES.includes(c.name) && /douyin\.com$/.test(c.domain.replace(/^\./, '')));
}

module.exports = { connect, getCreatorPage, getAuthCookies, getSafeCookies, installDomClick };
