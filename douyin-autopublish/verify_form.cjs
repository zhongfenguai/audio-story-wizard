/** 回读抖音完整表单，使用与填表、提交相同的校验规则，不点发布。 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { publishErrors, readPublishForm } = require('./lib/publish_guard.cjs');
const { safeScreenshot } = require('./lib/ui.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');
const accounts = require('./lib/accounts.cjs');

accounts.requireExplicit();

(async () => {
  console.log(accounts.banner(ACCOUNT, '发布前整表回读'));
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await connect();
  try {
    const page = await getCreatorPage(browser);
    const form = await readPublishForm(page);
    let prepared = null;
    try { prepared = JSON.parse(fs.readFileSync(path.join(OUT, 'form_check.json'), 'utf8')); }
    catch { /* 缺少本次准备记录时由统一校验拒绝。 */ }
    const errors = publishErrors(prepared, { account: ACCOUNT_NAME, url: page.url(), form });
    const result = {
      account: ACCOUNT_NAME, at: new Date().toISOString(), url: page.url(),
      result: errors.length ? 'FAILED' : 'OK', errors, ...form,
    };
    // 保留填表时的目标，不能把当前错误表单重新当成目标。
    fs.writeFileSync(path.join(OUT, 'verify_form.json'), JSON.stringify(result, null, 2));
    console.log('READBACK', JSON.stringify(form, null, 2));
    console.log(errors.length ? 'VERIFY_FAILED ' + errors.join(',') : 'VERIFY_OK');
    await safeScreenshot(page, path.join(OUT, 'verify_form.png'));
    process.exitCode = errors.length ? 2 : 0;
  } finally { await browser.disconnect(); }
})().catch((error) => { console.error('VERIFY_FAILED', error.message); process.exitCode = 1; });
