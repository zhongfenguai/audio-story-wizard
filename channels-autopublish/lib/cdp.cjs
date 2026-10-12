const puppeteer = require('puppeteer-core');
const { CDP, ACCOUNT_NAME, FORM_FRAME_RE } = require('./config.cjs');

/**
 * 把 puppeteer 的 ElementHandle.click() 换成页面内 DOM click（幂等，只装一次）。
 *
 * 起因同抖音侧：React/Vue 受控组件对原生坐标点击（clickablePoint，走渲染线程）
 * 在重页面上会卡；DOM 内 dispatchMouseEvent + el.click() 更稳。
 * 逃生开关：DOM_CLICK=0 恢复原生坐标点击。
 */
let _installed = false;
function installDomClick() {
  if (_installed) return;
  if (process.env.DOM_CLICK === '0') { console.log('DOM_CLICK_DISABLED'); return; }
  const EH = puppeteer.ElementHandle;
  if (!EH || !EH.prototype || typeof EH.prototype.click !== 'function') return;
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
      console.log('DOM_CLICK_FALLBACK', String(e.message).slice(0, 80));
      return orig.apply(this, args);
    }
  };
  _installed = true;
  console.log('DOM_CLICK_PATCHED');
}
installDomClick();

async function connect() {
  try {
    const browser = await puppeteer.connect({
      browserURL: CDP,
      defaultViewport: null,
      // 120s：够重页面用；再长会把"卡死"变成"挂 5 分钟不报错"（2026-10-10 踩过）
      protocolTimeout: 120000,
    });
    // 发布页有未保存内容时导航会弹「将此次编辑保留?」确认框，不接住会把脚本挂死
    browser.on('dialog', async (d) => { try { await d.accept(); } catch { /* ignore */ } });
    return browser;
  } catch (e) {
    throw new Error(
      `BROWSER_NOT_UP 视频号「${ACCOUNT_NAME}」的浏览器连不上（${CDP}）。\n`
      + `  → 先另开一个终端跑： node serve.cjs --account "${ACCOUNT_NAME}"\n`
      + `  原始错误：${e.message}`
    );
  }
}

/** 复用已有的发布页标签，没有就新建 */
async function getPostPage(browser, url) {
  const pages = await browser.pages();
  let page = pages.find((p) => /channels\.weixin\.qq\.com\/platform/.test(p.url()));
  if (!page) page = await browser.newPage();
  if (url && page.url() !== url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  }
  return page;
}

/** 等发布表单的同域 iframe 出现，返回该 frame */
async function waitFormFrame(page, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const fr = page.frames().find((f) => FORM_FRAME_RE.test(f.url()));
    if (fr) return fr;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('FORM_FRAME_TIMEOUT 没找到发布表单 iframe（micro/content/post/create）');
}

/**
 * 给 iframe 里的 file input 塞文件。
 *
 * ⚠️ 本页三个坑（2026-10-10 实测）：
 *   ① `frame.$('input[type=file]')` 恒返回 **null**（`$$` 恒 []），但 `evaluate` 里 querySelectorAll 正常
 *      —— 查元素一律走 evaluateHandle。
 *   ② 由 evaluateHandle 得到的 ElementHandle 调 `.uploadFile()` **不生效**（回读 files.length 仍 0）。
 *   ③ 自己 `createCDPSession()` 后拿 handle 的 objectId 调 `DOM.setFileInputFiles` 会报
 *      "Could not find object with given id"（objectId 只在创建它的 session 里有效）。
 * 正解：走 **file chooser 拦截** —— 先把 waitForFileChooser 挂上，再让页面内 `input.click()` 触发选择框。
 * 返回 true/false，以回读 files.length 为准。
 */
async function setFileInput(page, frame, selector, absPath) {
  const chooserP = page.waitForFileChooser({ timeout: 15000 }).catch(() => null);
  await frame.evaluate((sel) => { const el = document.querySelector(sel); if (el) el.click(); }, selector).catch(() => {});
  const chooser = await chooserP;
  if (!chooser) return false;
  await chooser.accept([absPath]).catch(() => {});
  // ⚠️ 不要用 input.files.length 判成功：antd 读完文件会 **重置 input.files 为 0**。
  //    成功与否看调用方轮询「上传框占位消失 / 出现 <video>」。
  return true;
}

module.exports = { connect, getPostPage, waitFormFrame, setFileInput, installDomClick, FORM_FRAME_RE };
