/**
 * 视频号作品审计 —— 逐条打开（列表 → 修改并重新发表 / 修改描述和封面）只读回读：
 * 描述 / 短标题 / 视频标注(AI声明) / 定时 / 报错文案。**不做任何提交**。
 * 2026-10-24 起规则：新作品视频标注应为空（不带 AI 标注）；存量旧作品带标注记 legacy。
 *
 *   node audit_posts.cjs --account "可燃冰冰冰-"
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('./lib/cdp.cjs');
const { sleep } = require('./lib/ui.cjs');
const { ACCOUNT_NAME } = require('./lib/config.cjs');
const { resolveChannelsSpec } = require('../autopublish/copy.cjs');

const LIST_URL = 'https://channels.weixin.qq.com/platform/post/list';
const SPEC_DIR = path.join(__dirname, 'spec');

function loadTargets() {
  const out = [];
  for (const f of fs.readdirSync(SPEC_DIR)) {
    if (!f.endsWith('.json')) continue;
    const s = resolveChannelsSpec(JSON.parse(fs.readFileSync(path.join(SPEC_DIR, f), 'utf8')));
    out.push({ ep: f.replace('.json', ''), prefix: s.desc.slice(0, 10), want: s.shortTitle });
  }
  out.push({ ep: 'ep014', prefix: '「一道门，隔着两个世界', want: '一道门，隔开了他和她一辈子' });
  return out;
}

(async () => {
  const targets = loadTargets();
  const browser = await connect();
  const page = (await browser.pages())[0] || (await browser.newPage());
  const listFrame = () => page.frames().find((f) => /micro\/content\/post\/list/.test(f.url()));
  const formFrame = () => page.frames().find((f) => /micro\/content\/post\/create/.test(f.url()));

  const rows = [];
  for (const t of targets) {
    try {
      if (!/platform\/post\/list/.test(page.url())) {
        await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await sleep(500);
        await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await sleep(7000);
      }
      const lf = listFrame();
      if (!lf) { rows.push({ ep: t.ep, err: 'NO_LIST_FRAME' }); continue; }
      const hit = await lf.evaluate((pre) => {
        const btns = [...document.querySelectorAll('a,button,div,span')]
          .filter((e) => ['修改并重新发表', '修改描述和封面'].includes((e.innerText || '').trim()));
        let best = null;
        for (const btn of btns) {
          let n = btn;
          for (let h = 0; h < 8 && n; h++) {
            if ((n.innerText || '').includes(pre)) {
              const L = (n.innerText || '').length;
              if (!best || L < best.L) best = { el: btn, L, label: (btn.innerText || '').trim() };
              break;
            }
            n = n.parentElement;
          }
        }
        if (!best) return 'NOT_FOUND';
        best.el.click();
        return 'CLICKED:' + best.label;
      }, t.prefix);
      if (hit === 'NOT_FOUND') { rows.push({ ep: t.ep, err: 'LIST_NOT_FOUND' }); continue; }
      await sleep(7000);
      const fr = formFrame();
      if (!fr) { rows.push({ ep: t.ep, err: 'NO_FORM_FRAME', hit }); continue; }
      const r = await fr.evaluate((pre) => {
        const ed = document.querySelector('.input-editor');
        const title = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('短标题'));
        const mark = document.querySelector('.mark-tag-select .select-display');
        const di = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('请选择发表时间'));
        const txt = document.body.innerText;
        return {
          descMatch: ed ? (ed.textContent || '').includes(pre) : false,
          descLen: ed ? (ed.textContent || '').length : 0,
          hasTags: /#好书分享/.test(ed ? (ed.textContent || '') : ''),
          shortTitle: title ? title.value : null,
          markTag: mark ? (mark.innerText || '').trim() : null,
          schedule: di ? di.value : null,
          titleWarn: (txt.match(/标题[^\n]{0,30}限制|标题包含特殊字符[^\n]{0,20}/) || [])[0] || null,
        };
      }, t.prefix);
      rows.push({ ep: t.ep, ...r, want: t.want, hit });
    } catch (e) {
      rows.push({ ep: t.ep, err: String(e.message).slice(0, 60) });
    }
    const last = rows[rows.length - 1];
    if (last) {
      if (last.err) console.log('ROW', last.ep, 'ERR', last.err);
      else console.log('ROW', last.ep, `desc=${last.descMatch}/${last.descLen} tags=${last.hasTags} 短标题=${JSON.stringify(last.shortTitle)} 标注=${last.markTag} 定时=${last.schedule} warn=${last.titleWarn || '-'}`);
    }
  }

  console.log('\n===== AUDIT =====');
  for (const r of rows) {
    if (r.err) { console.log(`${r.ep}: ERR ${r.err}`); continue; }
    // 2026-10-24 起不带 AI 标注：带 = 旧规则时期的存量作品（legacy），不带 = ok。
    const markOk = /(AI|人工智能)/.test(r.markTag || '') ? 'legacy' : 'ok';
    const titleOk = r.shortTitle && r.shortTitle.length <= 16 && !r.shortTitle.includes('，') && !r.shortTitle.includes(',') ? 'ok' : 'BAD';
    console.log(`${r.ep}: descMatch=${r.descMatch} len=${r.descLen} tags=${r.hasTags} | 短标题=${JSON.stringify(r.shortTitle)}(${titleOk}) | 标注=${r.markTag}(${markOk}) | 定时=${r.schedule} | warn=${r.titleWarn || '-'}`);
  }
  fs.writeFileSync(path.join(__dirname, 'out', 'audit.json'), JSON.stringify(rows, null, 2));
  process.exit(0);
})().catch((e) => { console.error('AUDIT_FAILED', e.message); process.exit(1); });
