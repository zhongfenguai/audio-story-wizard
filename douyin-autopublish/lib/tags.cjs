/**
 * 抖音话题注入 —— 往发布编辑器里把话题打成**真话题链接**(不是纯文本)
 *
 * 用法: const { injectTags } = require('./tags.cjs'); await injectTags(page, ['好书分享', ...]);
 * 前提: 已在编辑页,描述已填好,编辑器选择器与 publish.cjs 一致。
 *
 * ⚠️ 关键机制(2026-10-06 ep007 实测,别"优化"掉):
 *  1. 打**全词**(如 `#情感共鸣`)时联想浮层**确定性不弹**(4 次重试、轮询 8s 全失败);
 *     打**两字前缀**(如 `#情感`)浮层稳定弹出。所以必须「前缀触发 → 候选里点全名精确匹配」。
 *  2. 候选元素签名 = 编辑器外可见的 `[class*="tag-hash"]`,innerText 形如 `#情感共鸣\n6004.8亿`。
 *  3. 弹窗是 fixed 定位,`offsetParent` 为 null —— 元素查找**不能**用 offsetParent 过滤可见性。
 */
const EDITOR_SEL = 'div[contenteditable=true].editor-comp-publish';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function caretToEnd(page) {
  await page.evaluate(() => {
    const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
    if (!ed) return;
    ed.focus();
    const sel = getSelection();
    sel.selectAllChildren(ed);
    sel.collapseToEnd();
  });
}

/**
 * 在联想浮层里找「话题名完全等于 tag」的候选并点击;返回是否点到。
 *
 * 🔴 2026-10-12 重写（此前 5 个话题全部落成纯文本，并把打字碎片糊进描述）:
 *    旧实现只认 `[class*="tag-hash"]` 且**不看可见性**,命中不到真实候选容器
 *    （实测容器 class = `tag-dVUDkJ tag-hash-o0tpyE`,容器才是可点元素;里面套的
 *     `#` SPAN / 文本 DIV 点了没用）。现在改成:
 *      ① 全库找 innerText 以 `#` 开头的元素(**排除编辑器内部**)+ 必须有可视盒;
 *      ② 按「子元素少的优先」排序 —— 取容器而不是它内部的碎片节点;
 *      ③ 名字按第一行去 `#` 后**全等**才点。
 *    配套:调用方把首轮轮询从 1s 延到 1.8s(浮层异步替换内容,太早读到的还是上一批候选)。
 */
async function pickCandidate(page, tag) {
  return page.evaluate((t) => {
    const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
    const all = [];
    for (const el of document.querySelectorAll('*')) {
      const txt = (el.innerText || '').trim();
      if (!txt || txt.charAt(0) !== '#') continue;
      if (ed && ed.contains(el)) continue;
      all.push(el);
    }
    all.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
    for (const el of all) {
      const name = (el.innerText || '').trim().split('\n')[0].replace(/^#\s*/, '').trim();
      if (name !== t) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { el.click(); return true; }
    }
    return false;
  }, tag);
}

async function injectTags(page, tags) {
  const results = [];
  for (const tag of tags) {
    let done = false;
    // 依次试:两字前缀 → 三字前缀 → 全词(兜底)
    for (const cut of [2, 3, tag.length]) {
      const prefix = tag.slice(0, cut);
      if (!done) await caretToEnd(page);
      await sleep(250);
      await page.keyboard.type('#' + prefix, { delay: 100 });
      // 轮询浮层 —— 🔴 首轮必须 ≥2.5s:浮层是异步拉候选的,**第一个话题尤其慢**
      //   (2026-10-12 ep017 实测:第 1 个话题 1.8s 时候选还没到 → 失败;后面 4 个都成功)。
      //   太早读到的是上一批/空候选,此前每次都挂在第 1 个话题上正是这个原因。
      await sleep(2500);
      for (let i = 0; i < 4 && !done; i++) {
        await sleep(1000);
        done = await pickCandidate(page, tag);
      }
      if (done) break;
      // 这个前缀没弹出候选:清掉已输入的「#前缀」再试下一个长度
      for (let i = 0; i < prefix.length + 1; i++) { await page.keyboard.press('Backspace'); await sleep(80); }
    }
    if (done) {
      await sleep(700);
      results.push({ tag, linked: true });
      console.log('TAG_LINKED', tag);
    } else {
      // 全部失败:落纯文本,保证描述里至少有 #词 展示
      await caretToEnd(page);
      await page.keyboard.type('#' + tag + ' ', { delay: 60 });
      results.push({ tag, linked: false });
      console.log('TAG_PLAINTEXT', tag);
    }
  }
  // 校验:编辑器内选中后的话题是 div[data-mention="#"] 节点(ep007 实测签名),按名字逐一核对
  await sleep(500);
  const linked = await page.evaluate((tags) => {
    const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
    const nodes = [...ed.querySelectorAll('[data-mention="#"]')].map((e) => (e.textContent || '').replace(/[#\u200b\s]/g, ''));
    return Object.fromEntries(tags.map((t) => [t, nodes.includes(t)]));
  }, tags);
  const desc = await page.evaluate(() => document.querySelector('div[contenteditable=true].editor-comp-publish').innerText.replace(/\u200b/g, ''));
  console.log('TAG_VERIFY', JSON.stringify(linked));
  console.log('DESC_NOW', JSON.stringify(desc));
  return { results, linked, desc };
}

module.exports = { injectTags, EDITOR_SEL };
