/** 通过前缀联想选择真实话题链接，并逐项回读；调用前需已在编辑页填好正文。 */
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

/** 精确匹配编辑器外的可见候选容器；浮层是固定定位，不能按 offsetParent 判断可见性。 */
async function pickCandidate(page, tag) {
  return page.evaluate((t) => {
    const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
    const all = [];
    for (const el of document.querySelectorAll('[class*="tag-hash"],[role="option"]')) {
      const txt = (el.innerText || '').trim();
      if (!txt || txt.charAt(0) !== '#') continue;
      if (ed && ed.contains(el)) continue;
      all.push(el);
    }
    // 点击候选容器；内部文字节点可能不携带选中话题的事件处理。
    all.sort((a, b) => b.querySelectorAll('*').length - a.querySelectorAll('*').length);
    for (const el of all) {
      const name = (el.innerText || '').trim().split('\n')[0].replace(/^#\s*/, '').trim();
      if (name !== t) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const fiberKey = Object.keys(el).find(key => key.startsWith('__reactFiber'));
      let data = null;
      for (let fiber = el[fiberKey], depth = 0; fiber && depth < 6; fiber = fiber.return, depth++) {
        const candidate = fiber.memoizedProps?.data;
        if (candidate?.type === 'hash' && candidate.name === t) { data = candidate; break; }
      }
      // 有候选元信息时必须选已有话题，空 ID 的临时候选不能作为可保存链接。
      if (data && (!data.cid || String(data.cid) === '0')) continue;
      el.click();
      return { ok: true, cid: data?.cid || null };
    }
    return { ok: false };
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
      // 候选异步加载，先等待再轮询，避免点击上一批联想结果。
      await sleep(2500);
      for (let i = 0; i < 4 && !done; i++) {
        await sleep(1000);
        const picked = await pickCandidate(page, tag);
        if (picked.ok) {
          await sleep(500);
          done = await page.evaluate((tag) => [...document.querySelectorAll('div[contenteditable=true].editor-comp-publish [data-mention="#"]')]
            .some(e => (e.textContent || '').replace(/[#\u200b\s]/g, '') === tag), tag);
        }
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
