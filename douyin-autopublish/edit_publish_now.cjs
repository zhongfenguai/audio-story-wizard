#!/usr/bin/env node
/* 把定时发布的《围城》改成立即发布:内容管理 → 编辑作品 → 发布时间改"立即发布" → 保存
   用法: node edit_publish_now.cjs --account "<账号名>"
   🔴 它会真的把作品推出去，所以和 do_publish.cjs 一样：--account 必填 + 点击前核对 uid。 */
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { findPublishButton, clickRadio } = require('./lib/ui.cjs');
const { assertAccount } = require('./lib/account_guard.cjs');
const accounts = require('./lib/accounts.cjs');
const { ACCOUNT } = require('./lib/config.cjs');

accounts.requireExplicit();
console.log(accounts.banner(ACCOUNT, '⚠️ 即将改发布设置并保存到'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await connect();
  const page = await getCreatorPage(browser, 'https://creator.douyin.com/creator-micro/content/manage?enter_from=publish');
  await sleep(3000);

  const acct = await assertAccount(page, ACCOUNT);
  if (!acct.ok) {
    console.log('ACCOUNT_GUARD_ABORT 账号不符，未做任何改动');
    await browser.disconnect();
    process.exit(10);
  }
  // 找到围城那条的「编辑作品」
  const clicked = await page.evaluate(() => {
    const items = [...document.querySelectorAll('[class*="manage-item"], [class*="article"], li, div')]
      .filter((e) => e.offsetParent && (e.innerText || '').includes('围城'));
    const host = items.sort((a, b) => a.innerText.length - b.innerText.length).pop();
    if (!host) return 'NO_ITEM';
    const link = [...host.querySelectorAll('a, span, button, div')]
      .find((e) => /编辑作品|编辑/.test(e.innerText || '') && e.innerText.length < 8);
    if (!link) return 'NO_EDIT_LINK';
    link.click();
    return 'CLICKED';
  });
  console.log('EDIT_CLICK', clicked);
  if (clicked !== 'CLICKED') process.exit(2);
  await sleep(5000);
  console.log('URL_NOW', page.url());
  // 改发布时间:点「立即发布」radio
  // ⚠️ 走 lib/ui.cjs 的 clickRadio():此前在 div 里找文本会命中祖先容器,点了没反应且不报错
  const radio = await clickRadio(page, '立即发布');
  console.log('IMMEDIATE_RADIO', radio);
  await sleep(1500);
  // 保存/发布 —— 口径与 do_publish.cjs 统一走 findPublishButton,别再各写一份
  const pub = await findPublishButton(page);
  if (!pub) { console.log('SAVE NO_BUTTON'); await browser.disconnect(); process.exit(5); }
  const disabled = await pub.handle.evaluate((e) => e.disabled);
  if (disabled) { console.log('SAVE BUTTON_DISABLED', pub.text); await browser.disconnect(); process.exit(6); }
  await pub.handle.evaluate((e) => e.click());
  console.log('SAVED:' + pub.text);
  await sleep(4000);
  console.log('FINAL_URL', page.url());
  const txt = await page.evaluate(() => document.body.innerText.slice(0, 600));
  console.log('AFTER', txt.replace(/\n+/g, ' | '));
  await browser.disconnect();
})();
