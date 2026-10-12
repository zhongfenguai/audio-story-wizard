/**
 * 探「账号资料（昵称 / 简介 / 头像）在 PC 端有没有编辑入口」—— 纯只读探针。
 *
 * 为什么要探：账号资料层的改动（简介改写）到底要不要用户掏出手机，
 *   取决于 PC 端有没有入口。有 → 我用登录态直接改，零人工；
 *   没有 → 必须 App 改，我只能在文案上给成品。
 *
 * ⚠️ 本探针**只看不点**：只扫描页面上"编辑资料 / 账号设置"这类按钮是否可见，
 *    绝不点击、不提交、不触发任何写接口。
 *
 * 用法:
 *   HEADLESS=0 的常驻浏览器先起着（serve.cjs），然后:
 *   node probe/check_profile_edit.cjs --account "示例账号"
 *
 * 判据:
 *   EDIT_ENTRY_FOUND     → PC 端有资料编辑入口（后续可尝试代改）
 *   EDIT_ENTRY_NOT_FOUND → 该页没有（换下一页 / 落到 App 改的结论）
 */
const { connect, getCreatorPage } = require('../lib/cdp.cjs');
const accounts = require('../lib/accounts.cjs');

accounts.requireExplicit();

// PC 端两个可能的入口页：个人主页 / 创作者中心首页
const TARGETS = [
  'https://www.douyin.com/user/self',
  'https://creator.douyin.com/creator-micro/home',
];

const PATTERN = /编辑资料|编辑简介|修改资料|资料设置|账号设置|个人资料|编辑信息|编辑主页/;

(async () => {
  const browser = await connect();
  const page = await getCreatorPage(browser, 'https://www.douyin.com/');

  for (const url of TARGETS) {
    console.log('==================================================');
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    } catch (e) {
      console.log(`NAV_FAIL      ${url}  ${String(e.message).slice(0, 70)}`);
      continue;
    }
    // 抖音前端是懒渲染，给足时间
    await new Promise((r) => setTimeout(r, 4500));

    const r = await page.evaluate((patStr) => {
      const pat = new RegExp(patStr);
      const seen = new Set();
      const hits = [];
      for (const e of document.querySelectorAll('button,a,div,span')) {
        const t = (e.innerText || '').trim();
        if (!t || t.length > 14 || !pat.test(t)) continue;
        const rect = e.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue; // 只要可见的
        if (seen.has(t)) continue;
        seen.add(t);
        hits.push({ text: t, tag: e.tagName, cls: String(e.className || '').slice(0, 70) });
      }
      // 顺带看看页面里有没有"简介"字样所在的区域（用于确认资料卡渲染出来了）
      const bodyText = (document.body.innerText || '');
      return {
        url: location.href,
        title: (document.title || '').slice(0, 80),
        hits: hits.slice(0, 20),
        hasSignatureWord: /简介/.test(bodyText),
        bodyHead: bodyText.slice(0, 260).replace(/\n+/g, ' | '),
      };
    }, PATTERN.source);

    console.log('URL           ' + r.url);
    console.log('TITLE         ' + r.title);
    console.log('HAS_简介      ' + r.hasSignatureWord);
    if (r.hits.length) {
      console.log(`EDIT_ENTRY_FOUND  (${r.hits.length})`);
      for (const h of r.hits) console.log(`   - "${h.text}"  <${h.tag}>  ${h.cls}`);
    } else {
      console.log('EDIT_ENTRY_NOT_FOUND');
    }
    console.log('BODY_HEAD     ' + r.bodyHead);
  }

  await browser.disconnect();
  process.exit(0);
})().catch((e) => { console.error('PROBE_FAILED', e.message); process.exit(1); });
