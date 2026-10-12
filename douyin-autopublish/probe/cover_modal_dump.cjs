/**
 * 封面弹窗体检 + 收尾（一次性脚本）
 *   无参：dump 当前可见封面弹窗的按钮/文本/槽位读回
 *   --close：先 dump，再按语义点关（确认键优先，其次 X / Escape），收尾后复读数版封面
 */
const { connect, getCreatorPage } = require('../lib/cdp.cjs');
const accounts = require('../lib/accounts.cjs');
accounts.requireExplicit();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CLOSE = process.argv.includes('--close');

const dump = (page) => page.evaluate(() => {
  const m = [...document.querySelectorAll('[class*="modal"]')]
    .find((x) => /封面/.test(x.innerText || '') && (x.getBoundingClientRect().width > 100));
  if (!m) return { open: false };
  const btns = [...m.querySelectorAll('button')].map((b) => ({
    t: (b.innerText || '').trim().slice(0, 12),
    disabled: b.disabled,
    cls: String(b.className).slice(0, 40),
  }));
  const imgs = [...m.querySelectorAll('img')].map((i) => i.naturalWidth + 'x' + i.naturalHeight).slice(0, 6);
  return { open: true, cls: String(m.className).slice(0, 60), text: (m.innerText || '').trim().slice(0, 300), btns, imgs };
});

const slots = (page) => page.evaluate(() => [...document.querySelectorAll('[class*="coverControl"]')].map((s) => {
  const tip = (s.querySelector('[class*="cover-tip"]') || {}).innerText || '';
  const i = s.querySelector('img');
  return (tip.trim().slice(0, 8)) + '=' + (i ? i.naturalWidth + 'x' + i.naturalHeight : 'none');
}));

(async () => {
  const browser = await connect();
  const page = await getCreatorPage(browser);
  console.log('MODAL', JSON.stringify(await dump(page), null, 1));
  console.log('SLOTS', JSON.stringify(await slots(page)));

  if (CLOSE) {
    for (let i = 0; i < 6; i++) {
      const st = await dump(page);
      if (!st.open) break;
      const ok = await page.evaluate(() => {
        const m = [...document.querySelectorAll('[class*="modal"]')]
          .find((x) => /封面/.test(x.innerText || '') && x.getBoundingClientRect().width > 100);
        if (!m) return 'no-modal';
        const b = [...m.querySelectorAll('button')]
          .find((x) => !x.disabled && /^(完成|保存|确定|使用|应用)$/.test((x.innerText || '').trim()));
        if (b) { b.click(); return 'clicked:' + (b.innerText || '').trim(); }
        const x = [...m.querySelectorAll('[class*="close"],[class*="Close"],svg')]
          .find((e) => e.getBoundingClientRect && e.getBoundingClientRect().width > 8 && e.getBoundingClientRect().width < 40);
        if (x) { x.click(); return 'close-x'; }
        return 'no-button';
      });
      console.log('  ROUND' + i, ok);
      await sleep(2500);
    }
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(1500);
    console.log('AFTER_MODAL', JSON.stringify(await dump(page)));
    console.log('AFTER_SLOTS', JSON.stringify(await slots(page)));
  }
  await browser.disconnect();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
