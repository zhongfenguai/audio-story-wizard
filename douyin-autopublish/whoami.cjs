#!/usr/bin/env node
/**
 * 本机抖音账号体检 —— 一条命令看清「有几个号、各自登的是谁、实例起没起」
 *
 * 用法: node whoami.cjs [--fix]
 *
 * 只读账号，不改任何线上状态。它读三处：
 *   ① accounts.json           登记了哪些号
 *   ② 各账号的调试端口          对应 Chrome 实例在不在
 *   ③ 页面接口的 uid / 昵称     实例里**实际**登的是哪个号
 *      （走 lib/account_guard.cjs 的 fetch，不读 DOM —— 发布页 DOM 里没有昵称）
 *
 * --fix：把线上查到的 uid / 抖音号 回填进 accounts.json（只改本地登记表，不动账号）。
 *
 * 另附一份「未登记的 profile 目录」清单：项目下任何含 Default/Cookies 的目录都列出来，
 * 防止出现"某个号登着但没登记，发布时找不到"的情况。
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const { all, paths, bindIdentity, ROOT } = require('./lib/accounts.cjs');
const { readLoggedInIdentity, compare } = require('./lib/account_guard.cjs');
const { UPLOAD_URL } = require('./lib/config.cjs');

const FIX = process.argv.includes('--fix');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function portUp(cdp) {
  try {
    const r = await fetch(`${cdp}/json/version`);
    if (!r.ok) return null;
    const v = await r.json();
    return v.Browser || 'up';
  } catch { return null; }
}

/** 连上实例读真实身份；必要时开一个临时标签页读完就关（不动用户已开的页面） */
async function liveIdentity(account) {
  const p = paths(account);
  const browser = await puppeteer.connect({ browserURL: p.cdp, defaultViewport: { width: 1440, height: 900 } });
  let temp = null;
  try {
    const pages = await browser.pages();
    let page = pages.find((x) => /creator\.douyin\.com/.test(x.url()));
    if (!page) {
      temp = await browser.newPage();
      await temp.goto(UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await sleep(5000);
      page = temp;
    }
    const cookies = await browser.cookies();
    const authed = cookies.some((c) => ['sessionid', 'sessionid_ss', 'sid_tt'].includes(c.name) && /douyin\.com$/.test(c.domain.replace(/^\./, '')));
    if (!authed) return { authed: false, id: null };
    return { authed: true, id: await readLoggedInIdentity(page) };
  } finally {
    if (temp) await temp.close().catch(() => {});
    await browser.disconnect();
  }
}

/** 项目下还有哪些目录像 Chrome profile（含 Default/Cookies），但没登记 */
function unregisteredProfileDirs() {
  const registered = new Set(all().map((a) => a.profileDir));
  const out = [];
  for (const name of fs.readdirSync(ROOT)) {
    if (registered.has(name)) continue;
    if (name === 'node_modules') continue;
    const ck = path.join(ROOT, name, 'Default', 'Cookies');
    if (fs.existsSync(ck)) out.push(name);
  }
  return out;
}

(async () => {
  const list = all();
  console.log(`accounts.json 登记账号 ${list.length} 个\n`);

  const rows = [];
  for (const a of list) {
    const p = paths(a);
    const up = await portUp(p.cdp);
    let live = null;
    let verdict = '';
    if (!up) {
      verdict = '实例未启动（node serve.cjs --account "' + a.name + '"）';
    } else {
      try {
        live = await liveIdentity(a);
        if (!live.authed) verdict = '实例在跑，但**没有登录态**（node login.cjs --account "' + a.name + '"）';
        else {
          const cmp = compare(a, live.id);
          if (a.uid || a.douyinId) verdict = cmp.ok ? '✅ 一致' : '❌ 登记与实际不符：' + cmp.reason;
          else verdict = '⚠️ 登记表缺 uid，无法核对（跑 --fix 回填）';
        }
      } catch (e) {
        verdict = '读取失败：' + e.message.split('\n')[0];
      }
    }
    rows.push({ a, p, up, live, verdict });

    console.log('─'.repeat(72));
    console.log(`账号   ${a.name}`);
    console.log(`登记   抖音号 ${a.douyinId || '未登记'} / uid ${a.uid || '未登记'}`);
    console.log(`实例   端口 ${a.port} → ${up ? '在线 ' + up : '离线'}   登录态 ${a.profileDir}/   截图 ${a.outDir}/`);
    if (live && live.authed) {
      console.log(`实际   ${live.id.nickname || '未知'}  抖音号 ${live.id.douyinId || '未知'}  uid ${live.id.uid || '未知'}`);
      console.log(`       粉丝 ${live.id.follower ?? '?'} / 作品 ${live.id.awemeCount ?? '?'}`);
    }
    console.log(`结论   ${verdict}`);
    if (a.note) console.log(`备注   ${a.note}`);
  }
  console.log('─'.repeat(72));

  // 未登记的 profile 目录
  const stray = unregisteredProfileDirs();
  if (stray.length) {
    console.log('\n⚠️ 项目里还有没登记的 Chrome profile 目录（可能藏着另一个号的登录态）：');
    for (const s of stray) console.log('   ' + s + '/   → 确认是哪个号后写进 accounts.json');
  } else {
    console.log('\n未发现的未登记 profile 目录：项目下所有 Chrome 用户目录都已在 accounts.json 里。');
  }

  // --fix 回填
  if (FIX) {
    console.log('\n--fix 回填 ----');
    for (const r of rows) {
      if (!r.live || !r.live.authed) { console.log(`  ${r.a.name}：跳过（实例离线/未登录）`); continue; }
      const changed = bindIdentity(r.a, r.live.id);
      console.log(`  ${r.a.name}：${changed ? '已回填 uid=' + r.live.id.uid + ' 抖音号=' + r.live.id.douyinId : '无需改动'}`);
    }
  } else {
    console.log('\n（加 --fix 可把线上 uid / 抖音号 回填进 accounts.json）');
  }

  const bad = rows.filter((r) => r.verdict.startsWith('❌') || r.verdict.startsWith('⚠️'));
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error('WHOAMI_FAILED', e.message); process.exit(1); });
