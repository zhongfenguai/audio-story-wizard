/**
 * 视频号「改定时」——在列表里对已排期的作品点「修改并重新发表」，只改发表时间后重发。
 * 用于修复 setSchedule 旧坑（只点 li 不派发事件 → 时间回落默认 01:00）。
 *
 *   node edit_reschedule.cjs --account "可燃冰冰冰-" --spec spec/ep004.json --spec spec/ep006.json ...
 *
 * 定位靠 desc 前缀：从每个「修改并重新发表」按钮向上找**最小的**包含该前缀的祖先（避免抓到大容器）。
 */
const fs = require('fs');
const path = require('path');
const { connect, waitFormFrame, FORM_FRAME_RE } = require('./lib/cdp.cjs');
const { sleep, safeScreenshot, findButtonIn } = require('./lib/ui.cjs');
const { setSchedule } = require('./lib/schedule.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');
const { resolveChannelsSpec } = require('../autopublish/copy.cjs');

function argsOf(name) {
  const out = [];
  process.argv.forEach((a, i) => {
    const v = process.argv[i + 1];
    if (a === name && v && !v.startsWith('--')) out.push(v);
  });
  return out;
}
const SPECS = argsOf('--spec').map((p) => resolveChannelsSpec(JSON.parse(fs.readFileSync(path.resolve(p), 'utf8'))));
if (!SPECS.length) { console.error('SPEC_REQUIRED 用 --spec 指定要改时的 spec（可多个）'); process.exit(2); }

const LIST_URL = 'https://channels.weixin.qq.com/platform/post/list';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await connect();
  const page = (await browser.pages())[0] || (await browser.newPage());
  const curFrame = () => page.frames().find((f) => FORM_FRAME_RE.test(f.url()));
  const listFrame = () => page.frames().find((f) => /micro\/content\/post\/list/.test(f.url()));

  const FAIL = [];
  for (const spec of SPECS) {
    const prefix = spec.desc.slice(0, 10);
    const when = spec.schedule;
    console.log('##### 改时', prefix, '→', when);

    // 1. 回列表（已在列表就不重导航）
    if (!/platform\/post\/list/.test(page.url())) {
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await sleep(500);
      await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await sleep(7000);
    }
    const lf = listFrame();
    if (!lf) { console.log('NO_LIST_FRAME'); FAIL.push(prefix); continue; }

    // 2. 点这条的「修改并重新发表」（找最小祖先含前缀的那个按钮）
    const hit = await lf.evaluate((pre) => {
      const btns = [...document.querySelectorAll('a,button,div,span')].filter((e) => (e.innerText || '').trim() === '修改并重新发表');
      let best = null;
      for (const btn of btns) {
        let n = btn;
        for (let hop = 0; hop < 8 && n; hop++) {
          if ((n.innerText || '').includes(pre)) {
            const len = (n.innerText || '').length;
            if (!best || len < best.len) best = { el: btn, len };
            break;
          }
          n = n.parentElement;
        }
      }
      if (!best) return 'NOT_FOUND n=' + btns.length;
      best.el.click();
      return 'CLICKED len=' + best.len;
    }, prefix);
    console.log('  ITEM', hit);
    if (hit.startsWith('NOT_FOUND')) { FAIL.push(prefix); continue; }
    await sleep(7000);

    // 3. 校验打开的是这条（描述前缀对得上），否则跳过
    const fr = curFrame();
    if (!fr) { console.log('  NO_FORM_FRAME'); FAIL.push(prefix); continue; }
    const descOk = await fr.evaluate((pre) => {
      const ed = document.querySelector('.input-editor');
      return ed ? (ed.textContent || '').includes(pre) : false;
    }, prefix);
    if (!descOk) { console.log('  DESC_MISMATCH 打开的不是这条，跳过'); FAIL.push(prefix); continue; }

    // 4. 改时间
    const r = await setSchedule(fr, when);
    console.log('  SCHEDULE', JSON.stringify(r));
    if (!r.ok) { FAIL.push(prefix); continue; }

    // 5. 发表 —— 🔴 点完**必须等发布落地再走**，否则导航会中断提交（2026-10-21 实测：
    //    立刻 goto 下一页 → 8 条全部没生效，时间回落到旧值）。
    const btn = await findButtonIn(fr, '发表');
    if (!btn) { console.log('  NO_PUBLISH_BTN'); FAIL.push(prefix); continue; }
    await btn.click();
    console.log('  CLICKED 发表');
    let ok = false;
    for (let i = 0; i < 30; i++) {
      await sleep(2500);
      if (/platform\/post\/list/.test(page.url())) { ok = true; break; }
    }
    if (!ok) await sleep(8000);
    console.log('  AFTER', page.url(), '| landed_on_list=' + ok);
    await safeScreenshot(page, path.join(OUT, 'reschedule_' + prefix.slice(0, 4) + '.png'));
  }

  // 6. 回读整张列表
  await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await sleep(500);
  await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(8000);
  const lf2 = listFrame();
  const listText = lf2 ? await lf2.evaluate(() => (document.body ? document.body.innerText : '')) : '(no list)';
  const times = [...listText.matchAll(/将于(\d{4})年(\d{2})月(\d{2})日 (\d{2}:\d{2})发表/g)].map((m) => `${m[2]}-${m[3]} ${m[4]}`);
  console.log('LIST_TIMES', JSON.stringify(times));
  console.log('RESCHEDULE_DONE failed:', FAIL.length ? FAIL.join(',') : 'none');
  process.exit(FAIL.length ? 9 : 0);
})().catch((e) => { console.error('RESCHEDULE_FAILED', e.message); process.exit(1); });
