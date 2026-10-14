#!/usr/bin/env node
/**
 * 改「已提交、定时中」作品的发布时间 —— **不重新上传、不动内容**。
 *
 * 用法:
 *   node reschedule.cjs --match "红楼梦" --when "2026-10-17 12:30" --account "示例账号"
 *   node reschedule.cjs --match "红楼梦" --when "2026-10-17 12:30" --account "示例账号" --dry-run
 *
 * 链路: 内容管理 → 定位含 --match 且「定时发布中」的卡片 → 点「修改定时」
 *       → 复用 lib/publish_extras.cjs::setSchedule 选日期/时间 → 点「确定」
 *       → 回读卡片上的「定时: …」与目标一致才算成功。
 *
 * ⚠️ 只有匹配到**唯一**一张卡片才动手；0 条或多条直接停（改错作品不可逆）。
 * ⚠️ 平台限制「支持当前到未来 14 天」，超出范围会失败退出。
 * ⚠️ 「修改定时」比「继续编辑」轻：不进内容编辑页，不触发内容重审。
 */
const path = require('path');
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { assertAccount } = require('./lib/account_guard.cjs');
const { setSchedule } = require('./lib/publish_extras.cjs');
const { safeScreenshot } = require('./lib/ui.cjs');
const accounts = require('./lib/accounts.cjs');
const { OUT, ACCOUNT } = require('./lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
accounts.requireExplicit();

function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : null;
}
const MATCH = argOf('--match');
const WHEN = argOf('--when');
const DRY = process.argv.includes('--dry-run');
if (!MATCH || !WHEN) {
  console.error('用法: node reschedule.cjs --match "<作品关键字>" --when "YYYY-MM-DD HH:mm" --account "<账号>" [--dry-run]');
  process.exit(2);
}
if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(WHEN)) { console.error('WHEN_FORMAT 需要 "YYYY-MM-DD HH:mm"'); process.exit(2); }

const VIS_FN = `const vis=(e)=>{const r=e.getBoundingClientRect();if(!r.width||!r.height)return false;const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity||1)>0.01;};`;

/** 定位含关键字、仍在「定时发布中」、且带「修改定时」按钮的最小卡片集合。 */
function locateFn(match) {
  return `(() => { ${VIS_FN}
    const cards = [...document.querySelectorAll('div,li')]
      .filter((e) => vis(e)
        && (e.innerText || '').includes(${JSON.stringify(match)})
        && (e.innerText || '').includes('定时发布中')
        && [...e.querySelectorAll('*')].some((x) => (x.innerText || '').trim() === '修改定时'));
    // 去掉「包含其它候选」的祖先，只留真正的卡片
    const minimal = cards.filter((c) => !cards.some((o) => o !== c && c.contains(o)));
    return minimal.map((c) => {
      const t = (c.innerText || '').replace(/\\s+/g, ' ');
      return { when: (t.match(/定时: ?([0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日 [0-9]{1,2}:[0-9]{2})/) || [])[1] || '',
               first: t.slice(0, 46) };
    });
  })()`;
}

(async () => {
  console.log(accounts.banner(ACCOUNT, DRY ? '（预演）定位待改档的作品' : '⚠️ 即将修改发布时间'));
  const browser = await connect();
  const page = await getCreatorPage(browser, 'https://creator.douyin.com/creator-micro/content/manage');
  await sleep(3000);

  const acct = await assertAccount(page, ACCOUNT);
  if (!acct.ok) { console.log('ACCOUNT_GUARD_ABORT 账号不符，未做任何改动'); await browser.disconnect(); process.exit(10); }

  await sleep(10000); // 列表异步加载（§46）
  let hits = await page.evaluate(locateFn(MATCH));
  if (!hits.length) { console.log('MATCH_NONE 没找到含「' + MATCH + '」且定时中的作品'); await browser.disconnect(); process.exit(3); }
  if (hits.length > 1) { console.log('MATCH_AMBIGUOUS 命中 ' + hits.length + ' 条，拒绝动手：', JSON.stringify(hits, null, 1)); await browser.disconnect(); process.exit(4); }
  const before = hits[0].when;
  console.log('MATCH_ONE', JSON.stringify(hits[0]));
  console.log('TARGET', WHEN, '| 当前', before || '(未读到)');
  if (DRY) { console.log('DRY_RUN 未做任何改动'); await browser.disconnect(); return; }

  // 1) 点「修改定时」，打开浮层
  const opened = await page.evaluate(`(() => { ${VIS_FN}
    const cards = [...document.querySelectorAll('div,li')]
      .filter((e) => vis(e)
        && (e.innerText || '').includes(${JSON.stringify(MATCH)})
        && (e.innerText || '').includes('定时发布中')
        && [...e.querySelectorAll('*')].some((x) => (x.innerText || '').trim() === '修改定时'));
    const minimal = cards.filter((c) => !cards.some((o) => o !== c && c.contains(o)));
    const card = minimal[0];
    if (!card) return 'NO_CARD';
    const btn = [...card.querySelectorAll('*')].find((x) => (x.innerText || '').trim() === '修改定时');
    if (!btn) return 'NO_BTN';
    btn.click();
    return 'CLICKED';
  })()`);
  console.log('RESCHED_OPEN', opened);
  if (opened !== 'CLICKED') { await browser.disconnect(); process.exit(5); }
  await sleep(3500);

  const modalUp = await page.evaluate(`(() => { ${VIS_FN}
    return [...document.querySelectorAll('input')].some((i) => vis(i) && /日期|时间/.test(i.placeholder || ''));
  })()`);
  if (!modalUp) { console.log('MODAL_NOT_OPEN 浮层没出来'); await safeScreenshot(page, path.join(OUT, 'reschedule_fail.png')); await browser.disconnect(); process.exit(6); }

  // 2) 选日期 + 时间（复用发布链路同一套实现，含滚动列表双副本的坑）
  const ok = await setSchedule(page, WHEN);
  if (!ok) { console.log('SET_SCHEDULE_FAILED'); await safeScreenshot(page, path.join(OUT, 'reschedule_fail.png')); await browser.disconnect(); process.exit(7); }

  // 3) 点浮层里的「确定」（语义键，按文本取）
  const confirmed = await page.evaluate(`(() => { ${VIS_FN}
    const btns = [...document.querySelectorAll('button,span,div')]
      .filter((e) => vis(e) && (e.innerText || '').trim() === '确定' && e.children.length <= 1);
    if (!btns.length) return 'NO_CONFIRM';
    btns.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
    btns[0].click();
    return 'CLICKED';
  })()`);
  console.log('RESCHED_CONFIRM', confirmed);
  if (confirmed !== 'CLICKED') { await browser.disconnect(); process.exit(8); }
  await sleep(5000);
  await safeScreenshot(page, path.join(OUT, 'reschedule_after.png'));

  // 4) 回读：列表卡片上的「定时: …」必须等于目标（只信回读，不信 toast）
  const targetCn = WHEN.replace(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/,
    (m, y, mo, d, h, mi) => `${y}年${Number(mo)}月${Number(d)}日 ${Number(h)}:${mi}`);
  let after = '';
  for (let i = 0; i < 6; i++) {
    await sleep(3000);
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(9000);
    const now = await page.evaluate(locateFn(MATCH));
    if (now.length === 1) { after = now[0].when; if (after) break; }
  }
  console.log('READBACK', JSON.stringify({ target: targetCn, after }));
  const done = after === targetCn;
  console.log(done ? 'RESCHEDULE_OK' : 'RESCHEDULE_MISMATCH');
  await browser.disconnect();
  process.exit(done ? 0 : 9);
})().catch((e) => { console.error('RESCHEDULE_FAILED', e.message); process.exit(1); });
