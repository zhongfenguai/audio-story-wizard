#!/usr/bin/env node
/**
 * 自动创建抖音「作品合集」
 *
 * 用法: node create_collection.cjs "合集名" [--account "账号名"] [--intro "合集简介"] [--cover 方形图.jpg] [--dry]
 *   --account 可省略（用 accounts.json 的 default），但进页面后会回读 uid 核对，
 *   不符就中止 —— 合集是建在账号上的，不该靠猜。
 *
 * 页面实测(2026-10-08, creator.douyin.com):
 *  - 列表页: /creator-micro/content/manage?enter_from=publish&tab=collections
 *            (从内容管理点「作品合集 (N)」tab 进来,URL 会带 tab=collections)
 *  - 创建页: /creator-micro/content/collection/create
 *  - 合集标题*: input[placeholder="请输入合集的标题"]  上限 20 字(页面计数 0/20)
 *  - 合集简介 : textarea[placeholder="请输入合集的简介"] 上限 200 字(页面计数 0/200)
 *  - 设置封面*: 「选择封面」→ input[type=file][accept="image/png,image/jpeg,image/jpg"]
 *              ⚠️ 封面是**必填**,不传建不了;官方建议 1080*1080、≤5M
 *  - 合集内作品: 「点击添加作品」(选填 —— 发布时再选合集也行,所以这里不碰)
 *  - 按钮: 「创建」/「取消」
 *
 * ⚠️ 为什么单独一个脚本、不嵌进 publish.cjs:
 *    创建合集要**跳离发布页**,而编辑页内容未保存 —— 发布流程中途跳走会把已填的表单弄丢。
 *    正确顺序 = 先跑本脚本把合集建好 → 再跑 publish.cjs --collection "合集名"。
 *
 * 安全:只点文本精确等于「创建合集」「选择封面」「创建」的按钮,绝不碰
 *      「删除合集」「编辑合集」「设为私密」。--dry 只探查不提交。
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { assertAccount } = require('./lib/account_guard.cjs');
const accounts = require('./lib/accounts.cjs');
const { OUT, ROOT, ACCOUNT } = require('./lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIST_URL = 'https://creator.douyin.com/creator-micro/content/manage?enter_from=publish&tab=collections';
const CREATE_URL = 'https://creator.douyin.com/creator-micro/content/collection/create';
// 默认封面是账号无关的素材。多账号后 OUT 分目录了，所以先找本账号的，
// 找不到就回退到项目根 out/（现成那张就在那儿，1080x1080 / 57KB）。
const DEFAULT_COVER = [path.join(OUT, 'collection_cover.jpg'), path.join(ROOT, 'out', 'collection_cover.jpg')]
  .find((p) => fs.existsSync(p)) || path.join(OUT, 'collection_cover.jpg');
const NAME_MAX = 20;
const INTRO_MAX = 200;

const NAME = process.argv[2];
const argOf = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const INTRO = argOf('--intro') || '';
const COVER = argOf('--cover') || DEFAULT_COVER;
const DRY = process.argv.includes('--dry');

/** 按精确可见文本点一个叶子元素(不碰按钮以外的东西) */
async function clickText(page, text, tags = 'button,div,span') {
  return page.evaluate(([t, sel]) => {
    const el = [...document.querySelectorAll(sel)]
      .filter((e) => e.offsetParent && (e.innerText || '').trim() === t && e.children.length === 0);
    if (!el.length) return 'NOT_FOUND';
    el[0].click();
    return 'CLICKED';
  }, [text, tags]);
}

/** 合集列表里有哪些合集名 */
async function listCollections(page) {
  await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(4000);
  return page.evaluate(() => {
    const txt = document.body.innerText || '';
    // 列表项形如「N个作品\n示例账号·好书金句\n编辑合集\n设为私密\n删除合集」
    const names = [];
    const re = /(\d+)个作品\n([^\n]+)\n编辑合集/g;
    let m;
    while ((m = re.exec(txt))) names.push({ count: Number(m[1]), name: m[2].trim() });
    return names;
  });
}

(async () => {
  if (!NAME) { console.error('USAGE: node create_collection.cjs "合集名" [--intro "简介"] [--cover 方形图.jpg] [--dry]'); process.exit(1); }
  if (NAME.length > NAME_MAX) console.log('NAME_TOO_LONG', NAME.length, '>', NAME_MAX);
  if (INTRO.length > INTRO_MAX) console.log('INTRO_TOO_LONG', INTRO.length, '>', INTRO_MAX);
  if (!fs.existsSync(COVER)) { console.error('COVER_NOT_FOUND', COVER); process.exit(2); }
  console.log(accounts.banner(ACCOUNT, '合集将建在'));
  console.log('COVER', COVER, `${(fs.statSync(COVER).size / 1024).toFixed(0)}KB`);

  const browser = await connect();
  const auth = await getAuthCookies(browser);
  if (!auth.length) { console.log('NOT_LOGGED_IN'); await browser.disconnect(); process.exit(3); }
  console.log('AUTH_OK', auth.map((c) => c.name).join(','));

  const page = await getCreatorPage(browser);

  // 账号核对 —— 合集建在账号上，先确认是哪个号
  const acct = await assertAccount(page, ACCOUNT);
  if (!acct.ok) {
    console.log('ACCOUNT_GUARD_ABORT 账号不符，未创建任何合集');
    await browser.disconnect();
    process.exit(10);
  }

  // 0) 先看现有合集 —— 同名已存在就别重复建
  const existing = await listCollections(page);
  console.log('EXISTING_COLLECTIONS', JSON.stringify(existing));
  const dup = existing.find((c) => c.name === NAME);
  if (dup) {
    console.log('ALREADY_EXISTS', NAME, `(${dup.count}个作品) —— 已跳过,发布时直接 --collection "${NAME}" 即可`);
    await browser.disconnect();
    process.exit(0);
  }

  // 1) 进创建页
  await page.goto(CREATE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(4000);
  console.log('ON_CREATE_PAGE', page.url());

  if (DRY) {
    console.log('DRY_RUN 到此为止,未填未提交');
    await page.screenshot({ path: path.join(OUT, 'collection_create_dry.png') });
    await browser.disconnect();
    return;
  }

  // 2) 标题(React 受控 → 必须真实键入)
  const nameEl = await page.$('input[placeholder="请输入合集的标题"]');
  if (!nameEl) { console.log('NAME_INPUT_NOT_FOUND'); await browser.disconnect(); process.exit(4); }
  await nameEl.click();
  await sleep(300);
  await nameEl.type(NAME, { delay: 40 });
  const nameVal = await nameEl.evaluate((e) => e.value);
  console.log('NAME_AFTER', JSON.stringify(nameVal));

  // 3) 简介(选填)
  if (INTRO) {
    const ta = await page.$('textarea[placeholder="请输入合集的简介"]');
    if (!ta) { console.log('INTRO_TEXTAREA_NOT_FOUND'); }
    else {
      await ta.click();
      await sleep(300);
      await ta.type(INTRO, { delay: 15 });
      console.log('INTRO_AFTER', JSON.stringify(await ta.evaluate((e) => e.value)));
    }
  }

  // 4) 封面(必填)
  const coverBtn = await clickText(page, '选择封面');
  console.log('COVER_BTN', coverBtn);
  await sleep(2000);
  const fi = await page.$('input[type=file][accept*="image"]');
  if (!fi) { console.log('COVER_FILE_INPUT_NOT_FOUND'); await browser.disconnect(); process.exit(5); }
  await fi.uploadFile(COVER);
  await sleep(4000);
  // 合集封面弹窗的确认键是「保存」(视频封面弹窗才是「完成」)—— 两个都试,兼容版本差异
  let saved = await clickText(page, '保存', 'button');
  if (saved !== 'CLICKED') saved = await clickText(page, '完成', 'button');
  console.log('COVER_CONFIRM', saved);
  await sleep(2500);

  await page.screenshot({ path: path.join(OUT, 'collection_create_filled.png'), fullPage: false });

  // 5) 创建
  const created = await clickText(page, '创建', 'button');
  console.log('CREATE_CLICK', created);
  await sleep(5000);
  console.log('URL_AFTER_CREATE', page.url());

  // 6) 回列表页校验
  const after = await listCollections(page);
  const hit = after.find((c) => c.name === NAME);
  console.log('COLLECTIONS_AFTER', JSON.stringify(after));
  console.log(hit ? 'CREATE_SUCCESS ' + NAME : 'CREATE_UNVERIFIED ' + NAME);

  await page.screenshot({ path: path.join(OUT, 'collection_after_create.png'), fullPage: false });
  await browser.disconnect();
  if (!hit) process.exit(6);
})().catch((e) => { console.error('CREATE_COLLECTION_FAILED', e.message); process.exit(1); });
