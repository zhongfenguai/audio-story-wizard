/**
 * 视频号发表（半自动第二段）—— 人工核对 publish.cjs 的预览后跑这一步。
 *
 *   node do_publish.cjs [--account "<账号名>"] [--spec spec/epXXX.json]
 *
 * 门控（点之前）：文案、书名、话题、封面、AI 标注、位置、排期及上传状态完整。
 * 校验（点之后）：跳到作品列表，且列表里出现本集描述开头 → 才算 OK；否则 exit 11。
 */
const fs = require('fs');
const path = require('path');
const { connect, getPostPage, waitFormFrame } = require('./lib/cdp.cjs');
const { sleep, safeScreenshot, findButtonIn } = require('./lib/ui.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME, FINDER_ID } = require('./lib/config.cjs');
const { readForm, formErrors } = require('./lib/form.cjs');
const { resolveChannelsSpec } = require('../autopublish/copy.cjs');
const {assertMediaEvidence,managedFrameRoot}=require('../autopublish/media-evidence.cjs');

function argOf(name) {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const SPEC_PATH = argOf('--spec');
if (SPEC_PATH === true) throw new Error('SPEC_PATH_REQUIRED');
let SPEC = SPEC_PATH ? resolveChannelsSpec(JSON.parse(fs.readFileSync(path.resolve(SPEC_PATH), 'utf8'))) : null;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  let prepared=null;
  try { prepared=JSON.parse(fs.readFileSync(path.join(OUT,'form_check.json'),'utf8')); } catch {}
  if (prepared?.mediaEvidence) {
    await assertMediaEvidence(prepared.mediaEvidence);
    if (SPEC?.video && path.resolve(SPEC.video)!==prepared.mediaEvidence.video) throw new Error('MEDIA_SPEC_MISMATCH');
    if (SPEC?.cover && !prepared.mediaEvidence.covers.includes(path.resolve(SPEC.cover))) throw new Error('MEDIA_SPEC_COVER_MISMATCH');
  } else if ((SPEC?.video || prepared?.spec?.video) && await managedFrameRoot(SPEC?.video || prepared.spec.video)) {
    throw new Error('MEDIA_EVIDENCE_MISSING 请重新准备表单');
  }
  // 不传 spec 时沿用同账号本次填表的目标，仍核对完整文案与排期。
  if (!SPEC) {
    const prepared = JSON.parse(fs.readFileSync(path.join(OUT, 'form_check.json'), 'utf8'));
    if (prepared.account !== ACCOUNT_NAME) throw new Error('ACCOUNT_MISMATCH');
    SPEC = resolveChannelsSpec(prepared.spec);
  }
  console.log('─'.repeat(52));
  console.log(`  发表：${ACCOUNT_NAME}   finderId ${FINDER_ID}   端口 ${ACCOUNT.port}`);
  console.log('─'.repeat(52));

  const browser = await connect();
  const page = await getPostPage(browser);
  const formFrame = await waitFormFrame(page);
  const curFrame = () => formFrame;

  const cdp = await page.createCDPSession();
  let gate;
  try { gate = await readForm(cdp); }
  finally { await cdp.detach(); }
  console.log('GATE', JSON.stringify(gate));
  const errors = formErrors(gate, SPEC, { requireNoLocation: true });
  if (errors.length) { console.error('FORM_VERIFY_FAILED', errors.join(',')); await browser.disconnect(); process.exit(10); }

  const btn = await findButtonIn(curFrame(), '发表');
  if (!btn) { console.error('PUBLISH_BTN_LOST'); process.exit(10); }
  const button = await btn.evaluate((element) => ({ disabled: !!element.disabled }));
  if (button.disabled) { console.error('PUBLISH_BUTTON_DISABLED 上传或表单尚未就绪'); process.exit(10); }
  if (process.argv.includes('--check-only')) {
    fs.writeFileSync(path.join(OUT, 'publish_check.json'), JSON.stringify({ result: 'CHECK_OK', at: new Date().toISOString(), gate, button }, null, 2));
    console.log('PUBLISH_CHECK_OK 已通过提交前校验，未点击发表');
    await browser.disconnect();
    return;
  }
  if (prepared?.mediaEvidence) await assertMediaEvidence(prepared.mediaEvidence);
  await btn.click();
  console.log('CLICKED 发表');

  // 点后校验：跳到作品列表 + 列表里出现本集描述开头
  await sleep(9000);
  await safeScreenshot(page, path.join(OUT, 'after_publish.png'));
  const after = await page.evaluate(() => ({ url: location.href, text: document.body.innerText.replace(/\n+/g, ' | ').slice(0, 160) }));
  let listText = '';
  for (const f of page.frames()) {
    try {
      const t = await f.evaluate(() => (document.body ? document.body.innerText : ''));
      if (t && t.includes('视频管理')) listText = t;
    } catch { /* ignore */ }
  }
  const prefix = SPEC && SPEC.desc ? SPEC.desc.slice(0, 12) : null;
  const ok = prefix ? listText.includes(prefix) : listText.includes('视频管理');
  console.log('PUBLISH_VERIFY', ok ? 'OK' : 'FAILED', '| prefix=' + prefix, '| url=' + after.url);
  fs.writeFileSync(path.join(OUT, 'publish_result.json'), JSON.stringify({ result: ok ? 'OK' : 'VERIFY_FAILED', at: new Date().toISOString(), gate, after, prefix, listHead: listText.slice(0, 400) }, null, 2));
  process.exit(ok ? 0 : 11);
})().catch((e) => { console.error('DO_PUBLISH_FAILED', e.message); process.exit(1); });
