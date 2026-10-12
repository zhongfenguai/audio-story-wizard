/**
 * 探针:把「定时发布」日期时间浮层的**真实 DOM 结构**打出来。
 * 只读,不点任何东西(除了可选地点击输入框展开浮层,由 --open 控制)。
 *
 * 用法: node probe_schedule.cjs --account "示例账号" [--open]
 */
const path = require('path');
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { safeScreenshot } = require('./lib/ui.cjs');
const { OUT } = require('./lib/config.cjs');
const accounts = require('./lib/accounts.cjs');

accounts.requireExplicit();
const OPEN = process.argv.includes('--open');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIS = `const vis=(e)=>{const r=e.getBoundingClientRect();if(!r.width||!r.height)return false;
  const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity||1)>0.01;};`;

(async () => {
  console.log(accounts.banner('探针', '定时发布浮层 DOM'));
  const browser = await connect();
  const page = await getCreatorPage(browser);
  console.log('PAGE', page.url());

  // 1) radio 状态
  const radios = await page.evaluate(`(() => { ${VIS}
    return [...document.querySelectorAll('input[type=radio],input[type=checkbox]')].map((i) => {
      const host = i.closest('label') || i.parentElement;
      return { t: host ? (host.innerText || '').trim().slice(0, 20) : '', checked: i.checked, vis: vis(i) };
    });
  })()`);
  console.log('RADIOS', JSON.stringify(radios, null, 1));

  // 2) 所有跟日期/时间有关的 input
  const inputs = await page.evaluate(`(() => { ${VIS}
    return [...document.querySelectorAll('input')].filter((i) => /日期|时间|date|time/i.test(i.placeholder || ''))
      .map((i) => ({ ph: i.placeholder, val: i.value, cls: String(i.className).slice(0, 60), vis: vis(i) }));
  })()`);
  console.log('INPUTS', JSON.stringify(inputs, null, 1));

  // 3) 找可见的浮层容器(日期/日历/picker/popup/panel)
  const containers = await page.evaluate(`(() => { ${VIS}
    const sel = '[class*="datepicker"],[class*="calendar"],[class*="picker"],[class*="popup"],[class*="panel"],[class*="dropdown"]';
    return [...document.querySelectorAll(sel)].filter(vis).map((e) => ({
      tag: e.tagName, cls: String(e.className).slice(0, 90),
      rect: (() => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); })(),
      txt: (e.innerText || '').replace(/\\s+/g, ' ').slice(0, 60),
    }));
  })()`);
  console.log('CONTAINERS', JSON.stringify(containers, null, 1));

  if (OPEN) {
    // 点开输入框展开浮层
    const opened = await page.evaluate(`(() => { ${VIS}
      const i = [...document.querySelectorAll('input')].find((x) => vis(x) && /日期|时间/.test(x.placeholder || ''));
      if (!i) return 'NO_INPUT';
      i.scrollIntoView({ block: 'center' });
      i.focus(); i.click();
      return 'CLICKED ' + i.placeholder;
    })()`);
    console.log('OPEN_INPUT', opened);
    await sleep(2000);

    // 4) 展开后:日期浮层里所有「类 cell」的候选(不筛 innerText,先把结构看清楚)
    const cells = await page.evaluate(`(() => { ${VIS}
      const out = [];
      const roots = [...document.querySelectorAll('[class*="datepicker"],[class*="calendar"],[class*="picker"]')].filter(vis);
      for (const root of roots) {
        out.push({ __root: String(root.className).slice(0, 80), n: root.querySelectorAll('*').length });
        const kids = [...root.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.innerText || '').trim());
        for (const k of kids.slice(0, 80)) {
          out.push({ tag: k.tagName, cls: String(k.className).slice(0, 80), txt: (k.innerText || '').trim().slice(0, 12), vis: vis(k) });
        }
      }
      return out;
    })()`);
    console.log('CELLS', JSON.stringify(cells, null, 1));

    // 5) 浮层容器(展开后)
    const containers2 = await page.evaluate(`(() => { ${VIS}
      const sel = '[class*="datepicker"],[class*="calendar"],[class*="picker"],[class*="popup"],[class*="panel"]';
      return [...document.querySelectorAll(sel)].filter(vis).map((e) => ({
        tag: e.tagName, cls: String(e.className).slice(0, 90),
        rect: (() => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); })(),
        txt: (e.innerText || '').replace(/\\s+/g, ' ').slice(0, 80),
      }));
    })()`);
    console.log('CONTAINERS_OPEN', JSON.stringify(containers2, null, 1));
  }

  if (process.argv.includes('--time')) {
    const r = await page.evaluate(`(() => { ${VIS}
      const sw = [...document.querySelectorAll('.semi-datepicker-switch-time')].find(vis);
      if (!sw) return 'NO_SWITCH';
      sw.click(); return 'CLICKED';
    })()`);
    console.log('TIME_SWITCH', r);
    await sleep(1800);
    const dump = await page.evaluate(`(() => { ${VIS}
      const panels = [...document.querySelectorAll('.semi-datepicker')].filter(vis)
        .sort((a, b) => b.querySelectorAll('*').length - a.querySelectorAll('*').length);
      const p = panels[0];
      if (!p) return [];
      return [...p.querySelectorAll('*')].slice(0, 200).map((e) => ({
        tag: e.tagName, cls: String(e.className).slice(0, 70),
        txt: (e.innerText || '').trim().slice(0, 8), vis: vis(e),
      }));
    })()`);
    console.log('TIME_PANEL', JSON.stringify(dump, null, 1));
  }

  if (process.argv.includes('--ui')) {
    const ui = await page.evaluate(`(() => { ${VIS}
      const btns = [...document.querySelectorAll('button')].filter(vis)
        .map((b) => ({ t: (b.innerText || '').trim().slice(0, 16), dis: b.disabled,
          rect: (() => { const r = b.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y); })() }));
      const modals = [...document.querySelectorAll('[class*="modal"]')].filter(vis)
        .filter((m) => (m.innerText || '').trim())
        .map((m) => ({ cls: String(m.className).slice(0, 50),
          rect: (() => { const r = m.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); })(),
          t: (m.innerText || '').replace(/\\s+/g, ' ').slice(0, 70) }));
      const leaves = [...document.querySelectorAll('div,span')].filter((e) => vis(e) && e.children.length === 0
        && /^(取消|关闭|暂不设置|完成|确定)$/.test((e.innerText || '').trim()))
        .map((e) => ({ t: (e.innerText || '').trim(), tag: e.tagName,
          rect: (() => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y); })() }));
      return { btns, modals, leaves };
    })()`);
    console.log('UI_BUTTONS', JSON.stringify(ui.btns, null, 1));
    console.log('UI_MODALS', JSON.stringify(ui.modals, null, 1));
    console.log('UI_CANCEL_LEAVES', JSON.stringify(ui.leaves, null, 1));
  }

  if (process.argv.includes('--close')) {
    const cl = await page.evaluate(`(() => { ${VIS}
      return [...document.querySelectorAll('*')].filter((e) => vis(e) && /close|Close/i.test(String(e.className) || ''))
        .map((e) => ({ tag: e.tagName, cls: String(e.className).slice(0, 60),
          rect: (() => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); })(),
          inModal: !!e.closest('[class*="modal"]') }));
    })()`);
    console.log('CLOSE_CANDIDATES', JSON.stringify(cl, null, 1));
  }

  await safeScreenshot(page, path.join(OUT, 'probe_schedule.png'));
  await browser.disconnect();
  process.exit(0);
})().catch((e) => { console.error('PROBE_FAILED', e.message); process.exit(1); });
