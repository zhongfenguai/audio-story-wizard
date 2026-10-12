/**
 * 裸 CDP 客户端（不用 puppeteer）。
 *
 * 为什么要它：puppeteer 的 connect 会先 `Network.enable`，视频号发布页一忙就把它卡死，
 * 表现成"整个浏览器僵住"；而裸 CDP 只发需要的命令，实测同一页面立刻可用（2026-10-11）。
 * 另外 `Input.dispatchMouseEvent` 发的是**可信事件**，用来治页面里那些
 * "合成点击改得动显示、改不动 Vue 模型"的控件（定时、视频标注）。
 *
 * 同域 iframe 的取巧点：主文档里 `iframe.contentDocument` 直接可达，
 * 所以**只要主 frame 的执行环境**就能读/操作子文档，不用管 executionContextId。
 */
const http = require('node:http');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 取一个可用标签页；没有就自己开一个（浏览器还活着时不该把流程卡死） */
async function firstPage(port) {
  const list = await getJSON(`http://127.0.0.1:${port}/json/list`);
  let page = list.find((t) => t.type === 'page');
  if (page) return page;
  await new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
    req.end();
  });
  await sleep(1500);
  const again = await getJSON(`http://127.0.0.1:${port}/json/list`);
  page = again.find((t) => t.type === 'page');
  if (!page) throw new Error('NO_PAGE 且新建标签页失败（浏览器可能已退出，跑 node serve.cjs 重启）');
  return page;
}

/**
 * 重置标签页：先新建 about:blank，再关掉旧的。
 * ⚠️ 顺序不能反 —— 关掉**最后一个**标签页会让 Chrome for Testing 整个退出、登录态一起没。
 * 用途：上一轮残留的发布表单有 beforeunload，Page.navigate 会被它挡成 CDP_TIMEOUT。
 */
async function resetTab(port) {
  const list = await getJSON(`http://127.0.0.1:${port}/json/list`);
  const old = list.filter((t) => t.type === 'page').map((t) => t.id);
  await new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
    req.end();
  });
  await sleep(1500);
  for (const id of old) {
    await getJSON(`http://127.0.0.1:${port}/json/close/${id}`).catch(() => {});
  }
  await sleep(1200);
  return { closed: old.length };
}

async function connect(port) {
  const page = await firstPage(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('WS_ERROR'));
    setTimeout(() => reject(new Error('WS_OPEN_TIMEOUT')), 8000);
  });
  let seq = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const q = pending.get(m.id);
      pending.delete(m.id);
      m.error ? q.rej(new Error(JSON.stringify(m.error))) : q.res(m.result);
    } else if (m.method) {
      listeners.forEach((f) => f(m));
    }
  };
  const send = (method, params, timeoutMs = 20000) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { res: resolve, rej: reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP_TIMEOUT ' + method)); } }, timeoutMs);
  });
  return {
    send,
    close: () => { try { ws.close(); } catch (e) {} },
    on: (fn) => listeners.push(fn),
    startUrl: page.url,
  };
}

/** 在主 frame 执行环境里求值（returnByValue） */
async function evalMain(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS_EX ' + JSON.stringify(r.exceptionDetails).slice(0, 200));
  return r.result && r.result.value;
}

/**
 * 取「同域 iframe 里某个元素」在**整页视口**中的中心坐标（可信点击要用绝对坐标）。
 * urlPart：iframe **内容文档 URL** 里含这段字串即命中。
 *   ⚠️ 不能用 `iframe.src` 属性匹配 —— 视频号微应用把 src 留在 empty.html，真地址只在
 *      contentDocument.location 里（2026-10-11 实测，按 src 匹配永远找不到）。
 *   ⚠️ 命中可能有**多个**：SPA 换页后旧表单帧会留在 DOM 里（尺寸更小、不可见），
 *      用 find() 取第一个就会操作到隐藏帧（2026-10-11 封面塞图"成功"却看不见、点确定没反应，
 *      实际全打在隐藏帧上）。规则统一为**取可见面积最大的那个帧**。
 * fnSrc：`(d)=>el` 的函数源码，d 是 iframe 的 document。
 */
function frameSrc(urlPart) {
  return `(function(){const A=function(e){const r=e.getBoundingClientRect();return r.width*r.height;};`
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
    return JSON.stringify({ x: Math.round(fr.x + r.x + r.width / 2), y: Math.round(fr.y + r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) });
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
  await cdp.send('Page.navigate', { url });
}

/** 截图（排障用；失败不致命） */
async function shot(cdp, path) {
  try {
    const s = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
    require('node:fs').writeFileSync(path, Buffer.from(s.data, 'base64'));
    return path;
  } catch (e) { return 'SHOT_FAIL ' + e.message.slice(0, 40); }
}

/**
 * 命中测试：页面坐标 (x,y) 上**实际**接收事件的元素是谁。
 * 主文档命中 iframe 时再钻进去查一层 —— 视频号这个页面有多个同 URL 的帧
 * （SPA 换页留下的隐藏副本），坐标算错就点到副本上，2026-10-11 封面的「点了没反应」就是这么来的。
 */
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

module.exports = { connect, evalMain, box, click, clickByBox, navigate, resetTab, shot, hit, sleep, getJSON, frameSrc };
