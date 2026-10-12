/**
 * 只重传封面 —— 不重传视频、不重填表。
 *
 * 用法: node set_cover.cjs v <图片路径> --account "示例账号"
 *       node set_cover.cjs h <图片路径> --account "示例账号"
 *
 * 场景(2026-10-10 ep013 实测):publish.cjs 跑完后,**先传的竖封面被后传的横封面流程覆盖**,
 * 两个槽位都变成横版图 —— 竖槽位读回 1440x1079(横),而源文件 cover_vertical.jpg 是 1080x1440 竖版。
 * 这种"槽位被覆盖"在日志里看不出来(两次都报 COVER_SAVED/COVER_NOT_APPLIED,但槽位图 src 变了),
 * 只能靠**把槽位图下载下来亲眼看**才能发现。
 *
 * 判据 = 槽位 img 的 naturalWidth x naturalHeight 等于源图尺寸(竖 = 1080x1440)。
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { uploadCover } = require('./lib/publish_extras.cjs');
const { safeScreenshot } = require('./lib/ui.cjs');
const { OUT } = require('./lib/config.cjs');
const accounts = require('./lib/accounts.cjs');

accounts.requireExplicit();
const KIND = process.argv[2];
const IMG = process.argv[3];
if (!/^[vh]$/.test(KIND || '') || !IMG || !fs.existsSync(IMG)) {
  console.error('用法: node set_cover.cjs <v|h> <图片绝对路径> --account "<账号>"');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIS = `const vis=(e)=>{const r=e.getBoundingClientRect();if(!r.width||!r.height)return false;
  const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity||1)>0.01;};`;

const readSlots = (page) => page.evaluate(`(() => {
  const txt = (e) => (e ? (e.innerText || '').trim() : '');
  return [...document.querySelectorAll('[class*="coverControl"]')].map((s) => {
    const i = s.querySelector('img');
    return { slot: txt(s.querySelector('[class*="cover-tip"]')),
      nat: i ? i.naturalWidth + 'x' + i.naturalHeight : 'none',
      box: i ? Math.round(i.getBoundingClientRect().width) + 'x' + Math.round(i.getBoundingClientRect().height) : 'none' };
  });
})()`);

(async () => {
  console.log(accounts.banner(KIND === 'v' ? '竖封面' : '横封面', '只重传封面'));
  const browser = await connect();
  const page = await getCreatorPage(browser);
  console.log('PAGE', page.url());

  // 1) 清掉挡路弹窗（AI封面那条提示 / 横封面的嵌套确认框）
  await page.evaluate(`(() => { ${VIS}
    const btns = [...document.querySelectorAll('button,div,span')]
      .filter((e) => vis(e) && e.children.length === 0 && /^(暂不设置|知道了|我知道了)$/.test((e.innerText || '').trim()));
    if (btns.length) btns[0].click();
  })()`);
  await sleep(1500);

  console.log('BEFORE', JSON.stringify(await readSlots(page)));

  const ok = await uploadCover(page, IMG, KIND);
  const after = await readSlots(page);
  console.log('AFTER ', JSON.stringify(after));
  console.log(ok ? 'COVER_RETRY_OK' : 'COVER_RETRY_FAILED');

  await safeScreenshot(page, path.join(OUT, 'cover_retry_' + KIND + '.png'));
  await browser.disconnect();
  process.exit(ok ? 0 : 5);
})().catch((e) => { console.error('SET_COVER_FAILED', e.message); process.exit(1); });
