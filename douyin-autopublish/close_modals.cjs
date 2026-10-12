/**
 * 关掉发布页上**挡路的弹窗层**（横封面编辑器 / 它的嵌套确认框等）。
 * 日期时间浮层（.semi-datepicker）**不碰** —— 那是 setSchedule 自己管的。
 *
 * 用法: node close_modals.cjs --account "示例账号" [--rounds 4]
 * 每轮：优先点语义明确的按钮（暂不设置 / 知道了 / 已启用可点的取消·关闭），
 *       其次点弹窗**头部右上角**的图标按钮（无文本的 button/svg）；
 *       最后兜底 Escape。每轮打印剩余可见弹窗。
 */
const path = require('path');
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { safeScreenshot } = require('./lib/ui.cjs');
const { OUT } = require('./lib/config.cjs');
const accounts = require('./lib/accounts.cjs');

accounts.requireExplicit();
const ROUNDS = Number((process.argv.find((a) => /^--rounds$/.test(a)) ? process.argv[process.argv.indexOf('--rounds') + 1] : 4)) || 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIS = `const vis=(e)=>{const r=e.getBoundingClientRect();if(!r.width||!r.height)return false;
  const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity||1)>0.01;};`;

/** 列出可见、且有文字的弹窗层（排除日期浮层） */
const PROBE = `(() => { ${VIS}
  const seen = new Set(); const out = [];
  for (const m of document.querySelectorAll('[class*="modal"]')) {
    if (!vis(m)) continue;
    const t = (m.innerText || '').replace(/\\s+/g, ' ').trim();
    if (!t) continue;
    const r = m.getBoundingClientRect();
    const key = Math.round(r.width) + 'x' + Math.round(r.height) + '|' + t.slice(0, 20);
    if (seen.has(key)) continue; seen.add(key);
    out.push({ cls: String(m.className).slice(0, 44), w: Math.round(r.width), h: Math.round(r.height), t: t.slice(0, 50) });
  }
  return out;
})()`;

(async () => {
  console.log(accounts.banner('清理', '关闭挡路弹窗'));
  const browser = await connect();
  const page = await getCreatorPage(browser);
  console.log('PAGE', page.url());

  for (let r = 1; r <= ROUNDS; r++) {
    const modals = await page.evaluate(PROBE);
    if (!modals.length) { console.log(`ROUND ${r} NO_MODAL 弹窗已清空`); break; }
    console.log(`ROUND ${r} MODALS`, JSON.stringify(modals));

    // 1) 语义按钮
    const clicked = await page.evaluate(`(() => { ${VIS}
      const TEXT = ['暂不设置', '知道了', '我知道了'];
      for (const t of TEXT) {
        const el = [...document.querySelectorAll('button,div,span')]
          .find((e) => vis(e) && e.children.length === 0 && (e.innerText || '').trim() === t
            && !(e.closest('button') || {}).disabled);
        if (el) { (el.closest('button') || el).click(); return 'TEXT:' + t; }
      }
      // 2) 弹窗头部右上角的图标按钮（无文本、带 svg、位于弹窗上部 1/3 且靠右）
      const modal = [...document.querySelectorAll('[class*="modal"]')].filter((m) => vis(m) && (m.innerText || '').trim())
        .sort((a, b) => b.querySelectorAll('*').length - a.querySelectorAll('*').length)[0];
      if (modal) {
        const mr = modal.getBoundingClientRect();
        const icons = [...modal.querySelectorAll('button,div,span')].filter((e) => {
          if (!vis(e)) return false;
          if ((e.innerText || '').trim()) return false;
          if (!e.querySelector('svg')) return false;
          const r = e.getBoundingClientRect();
          return r.width < 48 && r.height < 48 && r.y < mr.y + mr.height * 0.22 && r.x > mr.x + mr.width * 0.75;
        });
        if (icons.length) { icons[0].click(); return 'ICON_X'; }
      }
      return null;
    })()`);
    console.log(`ROUND ${r} CLICKED`, clicked);
    if (!clicked) {
      console.log(`ROUND ${r} NO_TARGET 找不到可点的关闭键，试 Escape`);
      await page.keyboard.press('Escape');
    }
    await sleep(1800);
  }

  const left = await page.evaluate(PROBE);
  console.log(left.length ? 'MODAL_STILL_OPEN ' + JSON.stringify(left) : 'MODALS_CLEAR');
  await safeScreenshot(page, path.join(OUT, 'close_modals.png'));
  await browser.disconnect();
  process.exit(left.length ? 3 : 0);
})().catch((e) => { console.error('CLOSE_MODALS_FAILED', e.message); process.exit(1); });
