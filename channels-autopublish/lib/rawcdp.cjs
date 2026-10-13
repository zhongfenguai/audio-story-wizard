/** 视频号轻量 CDP 操作：同域 iframe 回读、可信鼠标点击和后台标签页管理。 */
const { connectSocket, getJSON } = require('../../autopublish/cdp.cjs');
const { assertBackgroundBrowser } = require('../../autopublish/browser.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isPlatformPage = (page) => /^https:\/\/channels\.weixin\.qq\.com\/platform(?:\/|$)/.test(page.url || '');

/** 在已有窗口后台创建标签页，不激活桌面窗口。 */
async function createTab(port) {
  await assertBackgroundBrowser(`http://127.0.0.1:${port}`);
  const version = await getJSON(`http://127.0.0.1:${port}/json/version`);
  const browser = await connectSocket(version.webSocketDebuggerUrl);
  try {
    const { targetId } = await browser.send('Target.createTarget', {
      url: 'about:blank', background: true, newWindow: false,
    });
    for (let attempt = 0; attempt < 20; attempt++) {
      const pages = await getJSON(`http://127.0.0.1:${port}/json/list`);
      const page = pages.find((item) => item.id === targetId && item.type === 'page');
      if (page) return page;
      await sleep(100);
    }
    await browser.send('Target.closeTarget', { targetId });
    throw new Error('NEW_TAB_TIMEOUT');
  } finally { browser.close(); }
}

/** 只关闭指定标签页；调用方负责保留至少一个其他页面。 */
async function closeTab(port, targetId) {
  const version = await getJSON(`http://127.0.0.1:${port}/json/version`);
  const browser = await connectSocket(version.webSocketDebuggerUrl);
  try { await browser.send('Target.closeTarget', { targetId }); }
  finally { browser.close(); }
}

/** 指定 URL 时必须匹配现有页面，防止去定位或提交误接空白页。 */
async function firstPage(port, urlPart) {
  const list = await getJSON(`http://127.0.0.1:${port}/json/list`);
  const pages = list.filter((page) => page.type === 'page');
  if (urlPart) {
    const page = pages.find((item) => isPlatformPage(item) && item.url.includes(urlPart));
    if (!page) throw new Error('PAGE_NOT_FOUND ' + urlPart + '；先打开目标表单');
    return page;
  }
  return pages.find(isPlatformPage) || pages.find((page) => page.url === 'about:blank') || createTab(port);
}

/** 先创建后台页，再关闭视频号旧页；其他站点页面保持原样。 */
async function resetTab(port) {
  const list = await getJSON(`http://127.0.0.1:${port}/json/list`);
  const old = list.filter((page) => page.type === 'page' && (isPlatformPage(page) || page.url === 'about:blank'));
  const page = await createTab(port);
  for (const item of old) await closeTab(port, item.id);
  return { closed: old.length, targetId: page.id };
}

/** 模拟页面焦点供 Vue 过渡继续运行，不调用 bringToFront。 */
async function connect(port, urlPart, targetId) {
  await assertBackgroundBrowser(`http://127.0.0.1:${port}`);
  const page = targetId
    ? (await getJSON(`http://127.0.0.1:${port}/json/list`)).find((item) => item.id === targetId && item.type === 'page')
    : await firstPage(port, urlPart);
  if (!page) throw new Error('PAGE_NOT_FOUND ' + targetId);
  const cdp = await connectSocket(page.webSocketDebuggerUrl);
  try {
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  } catch (error) { cdp.close(); throw error; }
  return Object.assign(cdp, { startUrl: page.url, targetId: page.id });
}

/** 在主 frame 执行环境里求值（returnByValue） */
async function evalMain(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS_EX ' + JSON.stringify(r.exceptionDetails).slice(0, 200));
  return r.result && r.result.value;
}

/** 按内容 URL 选择可见微应用；Wujie 的可见 DOM 在主页面 Shadow DOM 中。 */
function frameSrc(urlPart) {
  return `(function(){const A=function(e){try{const host=e.contentWindow.__WUJIE?.shadowRoot?.host;const r=(host||e).getBoundingClientRect();return r.width*r.height;}catch{return 0;}};`
    + `return [...document.querySelectorAll('iframe')].filter(function(x){try{return x.contentDocument&&(x.contentDocument.location.href||'').includes(${JSON.stringify(urlPart)});}catch(e){return false;}})`
    + `.sort(function(a,b){return A(b)-A(a);})[0];})()`;
}

async function box(cdp, urlPart, fnSrc) {
  const e = `(function(){
    const f = ${frameSrc(urlPart)};
    if (!f || !f.contentDocument) return JSON.stringify({ err: 'NO_FRAME' });
    const d = f.contentDocument;
    let el = null;
    try { el = (${fnSrc})(d); } catch (x) { return JSON.stringify({ err: 'FN_EX ' + x.message }); }
    if (!el) return JSON.stringify({ err: 'NO_EL' });
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    const fr = f.getBoundingClientRect();
    const host = f.contentWindow.__WUJIE?.shadowRoot?.host;
    const mainDOM = host && host.ownerDocument === document;
    if (r.width <= 0 || r.height <= 0 || (!mainDOM && (fr.width <= 0 || fr.height <= 0))) return JSON.stringify({ err: 'EL_NOT_VISIBLE' });
    // 沙箱 iframe 不参与布局；其代理元素坐标已经属于主页面，不能再加 iframe 偏移。
    return JSON.stringify({ x: Math.round((mainDOM ? 0 : fr.x) + r.x + r.width / 2), y: Math.round((mainDOM ? 0 : fr.y) + r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) });
  })()`;
  return JSON.parse(await evalMain(cdp, e));
}

/** 可信鼠标点击（CSS 像素，相对主 frame 视口） */
async function click(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await sleep(60);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await sleep(60);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

/** 按文本可信点击 iframe 里的元素 */
async function clickByBox(cdp, urlPart, fnSrc) {
  const b = await box(cdp, urlPart, fnSrc);
  if (b.err) return b;
  await click(cdp, b.x, b.y);
  return { ok: true, box: b };
}

async function navigate(cdp, url) {
  const result = await cdp.send('Page.navigate', { url });
  if (result.errorText) throw new Error('NAVIGATE_FAILED ' + result.errorText);
  const target = new URL(url);
  const routes = {
    '/platform/post/create': { frame: 'micro/content/post/create', entry: '发表视频' },
    '/platform/post/list': { frame: 'micro/content/post/list', entry: '全部视频' },
  };
  const route = target.hostname === 'channels.weixin.qq.com' && routes[target.pathname];
  if (!route) return;
  // 初次加载可能回主页；等微应用初始化后从可见入口进入目标路由。
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const ready = await evalMain(cdp, `(() => {
      const frame = ${frameSrc(route.frame)};
      if (!frame || !frame.contentDocument) return false;
      const host = frame.contentWindow.__WUJIE?.shadowRoot?.host;
      const rect = (host || frame).getBoundingClientRect();
      return location.pathname === ${JSON.stringify(target.pathname)} && rect.width > 0 && rect.height > 0;
    })()`).catch(() => false);
    if (ready) return;
    const currentPath = await evalMain(cdp, 'location.pathname').catch(() => null);
    if (currentPath === '/platform') {
      await clickByBox(cdp, 'micro/content/iframe/post-card.html', `d => {
        const elements = [...d.querySelectorAll('button,a,span,div')].filter(e => {
          const rect = e.getBoundingClientRect();
          return (e.innerText || '').trim() === ${JSON.stringify(route.entry)} && rect.width > 0 && rect.height > 0;
        });
        return elements.find(e => e.children.length === 0) || elements[0];
      }`);
    }
    await sleep(500);
  }
  throw new Error('PLATFORM_ROUTE_TIMEOUT ' + target.pathname);
}

/** 截图（排障用；失败不致命） */
async function shot(cdp, path) {
  try {
    const s = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
    require('node:fs').writeFileSync(path, Buffer.from(s.data, 'base64'));
    return path;
  } catch (e) { return 'SHOT_FAIL ' + e.message.slice(0, 40); }
}

/** 检查视口坐标实际命中的元素；命中同域 iframe 时继续查其子文档。 */
async function hit(cdp, x, y) {
  const e = `(function(){
    const el = document.elementFromPoint(${x}, ${y});
    const desc = (n, d) => { if (!n) return null; const r = n.getBoundingClientRect(); let t = (n.innerText || '').trim().slice(0, 24); if (!t && d) t = ''; return { tag: n.tagName, cls: String(n.className || '').slice(0, 60), txt: (n.innerText || '').trim().slice(0, 24), rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }; };
    if (el && el.tagName === 'IFRAME' && el.contentDocument) {
      const r = el.getBoundingClientRect();
      return JSON.stringify({ outer: desc(el, 1), frameUrl: ((el.contentDocument.location || {}).href || '').slice(0, 70), inner: desc(el.contentDocument.elementFromPoint(${x} - r.x, ${y} - r.y), 1) });
    }
    return JSON.stringify({ outer: desc(el, 1) });
  })()`;
  return JSON.parse(await evalMain(cdp, e));
}

module.exports = { connect, createTab, closeTab, evalMain, box, click, clickByBox, navigate, resetTab, shot, hit, sleep, getJSON, frameSrc };
