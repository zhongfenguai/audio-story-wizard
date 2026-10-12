/**
 * 发布页通用 UI 操作 —— 按钮定位 / 浮层关闭 / 单选框点击
 *
 * 2026-10-08 抽出:此前 findButton('发布') 在 publish.cjs / do_publish.cjs / edit_publish_now.cjs
 * 三个脚本里各写一份,口径还不一致(do_publish 只认「发布」,edit_publish_now 认四个文案),
 * 编辑态按钮文案会变,单点漏一个就卡死。现在统一从这里出。
 *
 * 原则(踩过的坑):
 *  - 一律按**语义文本/属性**定位,不依赖 CSS-module 哈希 class(button-dhlUZE 之类会随版本变)。
 *  - 找文本时**必须过滤祖先容器**:`document.querySelectorAll('div')` 里 innerText 能匹配的元素
 *    一大堆祖先都在列,取第一个点下去往往没反应(点了个大容器)。叶子优先 / 就近上溯。
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 发布按钮的候选文案,按优先级排列(编辑态/二次确认弹窗文案不同) */
const PUBLISH_TEXTS = ['发布', '确认发布', '保存修改', '保存'];

/**
 * 找发布按钮。返回 { handle, text } 或 null。
 * 精确全等匹配 —— 页面上还有「作品发布」(顶部 header)会被 startsWith 误伤。
 */
async function findPublishButton(page) {
  const infos = [];
  for (const h of await page.$$('button')) {
    const t = await h.evaluate((e) => (e.innerText || '').trim()).catch(() => '');
    infos.push({ handle: h, text: t });
  }
  for (const want of PUBLISH_TEXTS) {
    const m = infos.find((i) => i.text === want);
    if (m) return m;
  }
  return null;
}

/** 按可见文本找 button（精确全等，不依赖哈希 class） */
async function findButton(page, text) {
  for (const h of await page.$$('button')) {
    const t = await h.evaluate((e) => (e.innerText || '').trim()).catch(() => '');
    if (t === text) return h;
  }
  return null;
}

/** 关掉「我知道了 / 知道了」这类挡视线的浮层 */
async function dismissPopovers(page) {
  for (const label of ['我知道了', '知道了']) {
    const h = await findButton(page, label);
    if (h) {
      await h.click().catch(() => {});
      console.log('DISMISSED', label);
      await sleep(700);
    }
  }
}

/**
 * 关掉「发文助手」面板 —— 它挂在页面上不关会挡住发布按钮。
 * ⚠️ 面板的确认键叫「完成」,封面弹窗的确认键**也叫「完成」**,
 *    所以必须限定在发文助手面板**内部**找,不能全局抓第一个「完成」(会误关封面弹窗)。
 */
async function dismissAssistant(page) {
  const r = await page.evaluate(() => {
    const hit = (e) => e.offsetParent && /我是发文助手|快速检测/.test(e.innerText || '');
    // 取**最短**的命中容器 = 面板本体(再往上的祖先会连带整页)
    const panel = [...document.querySelectorAll('div')]
      .filter(hit)
      .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
    if (!panel) return 'NO_PANEL';
    const btn = [...panel.querySelectorAll('button, div, span')]
      .find((b) => b.offsetParent && (b.innerText || '').trim() === '完成');
    if (!btn) return 'NO_DONE_BTN';
    btn.click();
    return 'DISMISSED';
  });
  console.log('ASSISTANT_PANEL', r);
  if (r === 'DISMISSED') await sleep(800);
  return r === 'DISMISSED';
}

/**
 * 点单选框(「定时发布」/「立即发布」等)。
 *
 * ⚠️ 此前写法在 `div` 里找 innerText === '定时发布' —— div 祖先一大堆,第一个命中的
 *    常常是外层容器,点下去毫无反应,且日志不报错(症状是"定时没生效")。
 *    正确做法:先找文本精确匹配的**叶子**元素(span),再就近上溯到 label 点它。
 * 返回 'CLICKED:xxx' / 'NOT_FOUND',并附带 input 的 checked 回读(React 受控组件要点中才生效)。
 */
async function clickRadio(page, label) {
  const r = await page.evaluate((t) => {
    const leaves = [...document.querySelectorAll('span, label, div')]
      .filter((e) => e.offsetParent && (e.innerText || '').trim() === t && e.children.length === 0);
    if (!leaves.length) return 'NOT_FOUND';
    // 优先 SPAN(semi-radio 的文字节点),其次 LABEL,最后才考虑 DIV
    const el = leaves.find((e) => e.tagName === 'SPAN')
      || leaves.find((e) => e.tagName === 'LABEL')
      || leaves[0];
    const host = el.closest('label') || el.closest('[role=radio]') || el.parentElement;
    (host || el).click();
    return 'CLICKED:' + ((host && host.tagName) || el.tagName);
  }, label);

  // 回读:真选中了才算数(半秒后读,React 要重渲染)
  await sleep(600);
  const checked = await page.evaluate((t) => {
    const inp = [...document.querySelectorAll('input[type=radio], input[type=checkbox]')]
      .find((i) => {
        const host = i.closest('label') || i.parentElement;
        return host && (host.innerText || '').trim() === t;
      });
    return inp ? inp.checked : null;
  }, label);
  console.log('RADIO', label, r, 'checked=' + checked);
  if (checked === false) {
    // 点 label 没生效(受控组件常见)—— 直接点 input 本身
    const ok = await page.evaluate((t) => {
      const inp = [...document.querySelectorAll('input[type=radio], input[type=checkbox]')]
        .find((i) => {
          const host = i.closest('label') || i.parentElement;
          return host && (host.innerText || '').trim() === t;
        });
      if (!inp) return false;
      inp.click();
      return true;
    }, label);
    await sleep(500);
    const again = await page.evaluate((t) => {
      const inp = [...document.querySelectorAll('input[type=radio], input[type=checkbox]')]
        .find((i) => {
          const host = i.closest('label') || i.parentElement;
          return host && (host.innerText || '').trim() === t;
        });
      return inp ? inp.checked : null;
    }, label);
    console.log('RADIO_RETRY', label, 'input_click=' + ok, 'checked=' + again);
    return again !== false;
  }
  return r !== 'NOT_FOUND';
}

/**
 * 截图（带超时保护）。
 *
 * 🔴 本环境下 `page.screenshot({ fullPage: true })` 会**卡死**（2026-10-10 实测，连内容管理页也超时）：
 *   fullPage 要先算整页尺寸 → 同样依赖被占死的渲染线程。所以这里：
 *   - 默认**非** fullPage（编辑页可见区足够留证，且无需算整页）；
 *   - 用 `Promise.race` 加硬超时，超时就放弃截图，**不挡发布流程**（截图只是留证，不是判据）。
 * 判据永远以 DOM 回读为准（截图不可用时它照样准）。
 * 返回 true/false，调用方无需 try。
 */
async function safeScreenshot(page, file, { timeout = 15000, fullPage = false } = {}) {
  try {
    await Promise.race([
      page.screenshot({ path: file, fullPage }),
      new Promise((_, rj) => setTimeout(() => rj(new Error('SCREENSHOT_TIMEOUT')), timeout)),
    ]);
    console.log('SCREENSHOT_OK', file);
    return true;
  } catch (e) {
    console.log('SCREENSHOT_SKIP', String(e.message).slice(0, 60));
    return false;
  }
}

module.exports = {
  sleep,
  PUBLISH_TEXTS,
  findPublishButton,
  findButton,
  dismissPopovers,
  dismissAssistant,
  clickRadio,
  safeScreenshot,
};
