/**
 * 话题注入诊断 + 修复（一次性脚本，2026-10-12）
 *
 * 背景：publish.cjs 这一跑 5 个话题全部落成纯文本，并把打字碎片糊进了描述尾部
 *       （两字前缀触发 → 候选 [class*="tag-hash"] 没找着 → 逐个前缀失败 → 兜底打全词）。
 *       怀疑候选元素签名变了。本脚本：
 *         ① 清空描述框并重写干净正文
 *         ② 打一个两字前缀，把页面上所有可见候选 dump 出来，看真实签名是什么
 *         ③ --fix 模式：按新签名把指定话题逐个打成链接，并逐个回读校验
 *
 * 用法: node probe/fix_tags_desc.cjs --account "示例账号" --desc "正文" --tags a,b [--dump] [--fix]
 */
const { connect, getCreatorPage } = require('../lib/cdp.cjs');
const accounts = require('../lib/accounts.cjs');
accounts.requireExplicit();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argv = process.argv;
const argOf = (f) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] ? argv[i + 1] : null; };
const DESC = argOf('--desc') || '';
const TAGS = (argOf('--tags') || '').split(',').map((s) => s.trim()).filter(Boolean);
const DUMP = argv.includes('--dump');
const FIX = argv.includes('--fix');

// ⚠️ evaluate 内的模板串不许出现反引号
const EDITOR = 'div[contenteditable=true].editor-comp-publish';

async function clearEditor(page) {
  await page.evaluate(() => {
    const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
    if (!ed) return;
    ed.focus();
    const sel = getSelection();
    sel.selectAllChildren(ed);
    sel.collapseToStart();
    sel.selectAllChildren(ed);
  });
  await page.keyboard.down('Meta');
  await page.keyboard.press('a');
  await page.keyboard.up('Meta');
  await sleep(200);
  await page.keyboard.press('Backspace');
  await sleep(500);
}

async function readDesc(page) {
  return page.evaluate(() => {
    const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
    return ed ? ed.innerText.replace(/\u200b/g, '') : '';
  });
}

(async () => {
  const browser = await connect();
  const page = await getCreatorPage(browser);
  console.log('URL', page.url());

  if (DESC) {
    await clearEditor(page);
    await page.evaluate(() => document.querySelector('div[contenteditable=true].editor-comp-publish').focus());
    await page.keyboard.type(DESC, { delay: 12 });
    await sleep(600);
  }
  console.log('DESC_CLEAN', JSON.stringify(await readDesc(page)));

  if (DUMP) {
    await page.evaluate(() => {
      const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
      ed.focus();
      const sel = getSelection();
      sel.selectAllChildren(ed);
      sel.collapseToEnd();
    });
    await page.keyboard.type('#好', { delay: 120 });
    await sleep(2500);
    const dump = await page.evaluate(() => {
      const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
      const out = [];
      for (const el of document.querySelectorAll('*')) {
        const t = (el.innerText || '').trim();
        if (!t || t.length > 60) continue;
        if (t.indexOf('#') !== 0) continue;
        if (ed.contains(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const st = getComputedStyle(el);
        out.push({
          cls: String(el.className).slice(0, 80),
          tag: el.tagName,
          text: t.slice(0, 30),
          box: Math.round(r.width) + 'x' + Math.round(r.height),
          pos: Math.round(r.top) + ',' + Math.round(r.left),
          vis: st.visibility + '/' + st.opacity,
        });
      }
      return out.slice(0, 40);
    });
    console.log('CANDIDATE_DUMP', JSON.stringify(dump, null, 1));
    // 留着不删，让调用方决定
  }

  if (FIX && TAGS.length) {
    const results = [];
    for (const t of TAGS) {
      const prefix = t.slice(0, 2);
      await page.evaluate(() => {
        const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
        ed.focus();
        const sel = getSelection();
        sel.selectAllChildren(ed);
        sel.collapseToEnd();
      });
      await sleep(250);
      await page.keyboard.type('#' + prefix, { delay: 100 });
      await sleep(1800);
      const hit = await page.evaluate((tag) => {
        const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
        const all = [];
        for (const el of document.querySelectorAll('*')) {
          const txt = (el.innerText || '').trim();
          if (!txt || txt.indexOf('#') !== 0) continue;
          if (ed.contains(el)) continue;
          all.push(el);
        }
        // 叶子优先：找没有子元素包着同名候选的那个
        all.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
        for (const el of all) {
          const name = (el.innerText || '').trim().split('\n')[0].replace(/^#\s*/, '').trim();
          if (name === tag) {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) { el.click(); return { ok: true, box: Math.round(r.width) + 'x' + Math.round(r.height) }; }
          }
        }
        return { ok: false, seen: all.slice(0, 8).map((e) => (e.innerText || '').trim().split('\n')[0].slice(0, 20)) };
      }, t);
      console.log('PICK', t, JSON.stringify(hit));
      await sleep(900);
      results.push({ tag: t, hit });
    }
    const verify = await page.evaluate((tags) => {
      const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
      const nodes = [...ed.querySelectorAll('[data-mention="#"]')].map((e) => (e.textContent || '').replace(/[#\u200b\s]/g, ''));
      return Object.fromEntries(tags.map((t) => [t, nodes.includes(t)]));
    }, TAGS);
    console.log('VERIFY', JSON.stringify(verify));
    console.log('DESC_FINAL', JSON.stringify(await readDesc(page)));
  }

  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
