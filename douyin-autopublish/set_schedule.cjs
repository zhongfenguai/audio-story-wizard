/**
 * 只重设「定时发布」的时间 —— **不重新上传**。
 *
 * 场景:发布表已填好、`publish.cjs` 已停在预览(READY_TO_PUBLISH),但定时时间没设上
 * (或要改时间)。重新跑 `publish.cjs` 会再传一遍视频并新开一份草稿,没必要。
 *
 * 用法: node set_schedule.cjs "2026-10-10 22:00" --account "示例账号"
 * 前提:该账号的浏览器实例在跑、且页面停在视频编辑页。
 *
 * 会先把挡路的浮层(封面上传失败常留一层「设置横封面」)关掉,再调 lib/publish_extras.cjs::setSchedule。
 * 判据 = 回读输入框的值同时含日期与时间(2026-10-10 修:旧版只判日期,时间错了也会"成功")。
 */
const path = require('path');
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { setSchedule } = require('./lib/publish_extras.cjs');
const { safeScreenshot } = require('./lib/ui.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');
const accounts = require('./lib/accounts.cjs');

accounts.requireExplicit();
const WHEN = process.argv[2];
if (!WHEN) { console.error('用法: node set_schedule.cjs "YYYY-MM-DD HH:mm" --account "<账号>"'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log(accounts.banner(ACCOUNT, '只重设「定时发布」的时间'));
  const browser = await connect();
  const page = await getCreatorPage(browser);
  console.log('PAGE', page.url());

  // 1) 关掉挡路的浮层(只点语义明确的关闭键;泛化的「取消」可能误关有用的层,不点)
  const dismissed = await page.evaluate(`(() => {
    const vis = (e) => { const r = e.getBoundingClientRect();
      if (!r.width || !r.height) return false; const s = getComputedStyle(e);
      return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity || 1) > 0.01; };
    const btns = [...document.querySelectorAll('button,div,span')]
      .filter((e) => vis(e) && e.children.length === 0 && /^(暂不设置|知道了|我知道了)$/.test((e.innerText || '').trim()));
    if (!btns.length) return 'NONE';
    btns[0].click();
    return 'CLOSED:' + btns[0].innerText.trim();
  })()`);
  console.log('MODAL_DISMISS', dismissed);
  await sleep(1500);

  // 2) 重设定时时间
  const ok = await setSchedule(page, WHEN);
  console.log(ok ? 'SCHEDULE_OK' : 'SCHEDULE_FAILED');

  await safeScreenshot(page, path.join(OUT, 'schedule_check.png'));
  await browser.disconnect();
  process.exit(ok ? 0 : 5);
})().catch((e) => { console.error('SET_SCHEDULE_FAILED', e.message); process.exit(1); });
