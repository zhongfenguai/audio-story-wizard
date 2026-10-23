/**
 * 抖音自动化发布 —— 阶段2：点击「发布」并回报结果
 *
 * 用法: node do_publish.cjs --account "<账号名>"
 * 前提: 已跑过 publish.cjs（同一账号），页面停在编辑页「发布就绪」状态
 *
 * 🔴 多账号（2026-10-08 起）：--account **必填**。理由与 publish.cjs 相同 ——
 *   点下「发布」是整个流程里唯一不可撤销的动作，绝不靠默认值猜。
 *   点击前会再回读一次页面 uid 与账号比对（防端口配错，exit 10）。
 *
 * ⚠️ 保留"填表 / 点击"两段式，**不要合并成一键**：
 *    中间那一步人工看预览，是这套流水线对自动化风险的唯一对冲
 *    （小红书 2026-03 已封禁 AI 托管代发账号，处置 80 万+）。
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { findPublishButton, dismissPopovers, dismissAssistant, safeScreenshot } = require('./lib/ui.cjs');
const { assertAccount } = require('./lib/account_guard.cjs');
const { publishErrors, readPublishForm, coverWarnings } = require('./lib/publish_guard.cjs');
const accounts = require('./lib/accounts.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');
const {assertMediaEvidence,managedFrameRoot}=require('../autopublish/media-evidence.cjs');

// 没给 --account 就在这里停
accounts.requireExplicit();
fs.mkdirSync(OUT, { recursive: true });
console.log(accounts.banner(ACCOUNT, '⚠️ 即将发布到'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let preparedEvidence=null;
  try { preparedEvidence=JSON.parse(fs.readFileSync(path.join(OUT,'form_check.json'),'utf8')); } catch {}
  if (preparedEvidence?.mediaEvidence) await assertMediaEvidence(preparedEvidence.mediaEvidence);
  else if (preparedEvidence?.video && await managedFrameRoot(preparedEvidence.video)) throw new Error('MEDIA_EVIDENCE_MISSING 请重新准备表单');
  const browser = await connect();
  const auth = await getAuthCookies(browser);
  if (!auth.length) { console.log('NOT_LOGGED_IN'); await browser.disconnect(); process.exit(3); }

  const page = await getCreatorPage(browser);
  console.log('CURRENT_URL', page.url());
  if (!/content\/post\/video/.test(page.url())) {
    console.log('NOT_ON_EDIT_PAGE');
    await browser.disconnect();
    process.exit(4);
  }

  // 🔴 点击前最后一道门：页面上的 uid 必须等于账号登记表里的 uid
  const acct = await assertAccount(page, ACCOUNT);
  if (!acct.ok) {
    console.log('ACCOUNT_GUARD_ABORT 账号不符，**没有点发布**（页面还停在编辑页）');
    await browser.disconnect();
    process.exit(10);
  }

  const before = await page.evaluate(() => document.body.innerText.slice(0, 400));

  let compliance = null;
  const complianceGap = '';
  try { compliance = JSON.parse(fs.readFileSync(path.join(OUT, 'form_check.json'), 'utf8')); } catch { /* 检查器统一报告缺证据 */ }
  const form = await readPublishForm(page);
  const warnings = coverWarnings(form.covers);
  if (warnings.length) {
    console.log('COVER_WARNING', warnings.join(','), '—— 平台「横封面4:3」槽位只接受竖图裁切，独立横封面未生效；不阻断发布，但横版信息流展示为裁切图');
  }
  const errors = publishErrors(compliance, { account: ACCOUNT_NAME, url: page.url(), form });
  if (errors.length) {
    console.error('COMPLIANCE_EVIDENCE_GAP', errors.join(','), '—— 表单与本次准备记录不一致，请重新准备并核对预览');
    await browser.disconnect();
    process.exit(12);
  }

  await dismissPopovers(page);
  await dismissAssistant(page);

  // 发布按钮:口径统一走 lib/ui.cjs(编辑态文案可能是 发布/确认发布/保存修改/保存)
  const pub = await findPublishButton(page);
  if (!pub) {
    console.log('PUBLISH_BUTTON_NOT_FOUND');
    await browser.disconnect();
    process.exit(5);
  }
  const target = pub.handle;
  console.log('PUBLISH_BUTTON_TEXT', pub.text);

  const st = await target.evaluate((e) => ({ disabled: e.disabled, cls: e.className }));
  console.log('PUBLISH_BUTTON_STATE', JSON.stringify(st));
  if (st.disabled) { console.log('PUBLISH_BUTTON_DISABLED'); await browser.disconnect(); process.exit(6); }

  if (process.argv.includes('--check-only')) {
    fs.writeFileSync(path.join(OUT, 'publish_check.json'), JSON.stringify({ result: 'CHECK_OK', at: new Date().toISOString(), url: page.url(), form, button: st }, null, 2));
    console.log('PUBLISH_CHECK_OK 已通过提交前校验，未点击发布');
    await browser.disconnect();
    return;
  }

  console.log('CLICKING_PUBLISH...');
  if (preparedEvidence?.mediaEvidence) await assertMediaEvidence(preparedEvidence.mediaEvidence);
  await target.click();

  // 等跳转 / 结果
  const t0 = Date.now();
  let result = 'UNKNOWN';
  while (Date.now() - t0 < 90000) {
    await sleep(2000);
    const url = page.url();
    const txt = await page.evaluate(() => document.body.innerText).catch(() => '');

    if (/content\/manage|content\/post\/success|作品管理/.test(url) || /发布成功/.test(txt)) {
      result = 'SUCCESS'; break;
    }
    if (/验证|滑块|安全/.test(txt) && /完成验证|拖动/.test(txt)) {
      result = 'CAPTCHA_CHALLENGE'; break;
    }
    if (/发布失败|上传失败|违规/.test(txt)) { result = 'FAILED'; break; }
  }

  console.log('PUBLISH_RESULT', result);
  console.log('FINAL_URL', page.url());

  const after = await page.evaluate(() => document.body.innerText.slice(0, 800)).catch(() => '');
  console.log('AFTER_TEXT', after.replace(/\n+/g, ' | ').slice(0, 500));

  const shot = path.join(OUT, 'after_publish.png');
  // 本环境 fullPage 截图会卡死（见 lib/ui.cjs::safeScreenshot），超时即跳过、不挡流程。
  await safeScreenshot(page, shot);

  // 合规证据：publish.cjs 填表那一刻的回读（标题 / AI 声明 / 话题 / 合集）。点完发布就读不到了，
  // 所以必须从 form_check.json 带进最终产物。缺证据要出声，不能静默发出去。
  fs.writeFileSync(path.join(OUT, 'publish_result.json'), JSON.stringify({
    result, url: page.url(), before, after, at: new Date().toISOString(),
    compliance, complianceGap,
  }, null, 2));

  await browser.disconnect();

  // ⚠️ 只有 SUCCESS 才 exit 0 —— 此前 UNKNOWN/FAILED/CAPTCHA 也正常退出,
  //    调用方(或人)看退出码会误以为发布成功。
  if (result !== 'SUCCESS') { console.log('EXIT_NONZERO', result); process.exit(9); }
})().catch((e) => { console.error('DO_PUBLISH_FAILED', e.message); process.exit(1); });
