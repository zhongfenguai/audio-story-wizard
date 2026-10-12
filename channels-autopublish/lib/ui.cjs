/**
 * 视频号发布页通用 UI 操作 —— 按语义文本定位，不依赖哈希 class。
 * （与抖音版同口径，文案不同：发布键叫「发表」。）
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PUBLISH_TEXTS = ['发表'];

async function findButtonIn(scope, text) {
  // ⚠️ 视频号发布页 frame.$ / $$ 会返回 null/0，改用 evaluateHandle + asElement
  const h = await scope
    .evaluateHandle((t) => [...document.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === t) || null, text)
    .catch(() => null);
  return h ? h.asElement() : null;
}

/** 在 iframe 里按可见文本点一个 button/div/span（叶子优先） */
async function clickByText(scope, text) {
  return scope.evaluate((t) => {
    const leaves = [...document.querySelectorAll('button, span, label, div, a')]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (e.innerText || '').trim() === t;
      });
    if (!leaves.length) return 'NOT_FOUND';
    // 叶子优先（children 最少 / 无子元素）
    const el = leaves.find((e) => e.children.length === 0) || leaves[0];
    el.click();
    return 'CLICKED:' + el.tagName;
  }, text);
}

/** 截图（带硬超时，失败只记日志、不挡流程） */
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

module.exports = { sleep, PUBLISH_TEXTS, findButtonIn, clickByText, safeScreenshot };
