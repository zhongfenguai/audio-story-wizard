/**
 * 视频号发表（半自动第二段）—— 人工核对 publish.cjs 的预览后跑这一步。
 *
 *   node do_publish.cjs [--account "可燃冰冰冰-"] [--spec spec/epXXX.json]
 *
 * 门控（点之前）：描述非空 + 「发表」在 + **视频标注 = 含AI生成内容**。
 * 校验（点之后）：跳到作品列表，且列表里出现本集描述开头 → 才算 OK；否则 exit 11。
 */
const fs = require('fs');
const path = require('path');
const { connect, getPostPage, waitFormFrame, FORM_FRAME_RE } = require('./lib/cdp.cjs');
const { sleep, safeScreenshot, findButtonIn } = require('./lib/ui.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME, FINDER_ID } = require('./lib/config.cjs');

function argOf(name) {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const SPEC_PATH = argOf('--spec');
const SPEC = SPEC_PATH && SPEC_PATH !== true ? JSON.parse(fs.readFileSync(path.resolve(SPEC_PATH), 'utf8')) : null;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  console.log('─'.repeat(52));
  console.log(`  发表：${ACCOUNT_NAME}   finderId ${FINDER_ID}   端口 ${ACCOUNT.port}`);
  console.log('─'.repeat(52));

  const browser = await connect();
  const page = await getPostPage(browser);
  await waitFormFrame(page);
  const curFrame = () => page.frames().find((f) => FORM_FRAME_RE.test(f.url()));

  // 点前门控
  const gate = await curFrame().evaluate(() => {
    const ed = document.querySelector('.input-editor');
    const btns = [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim());
    const mark = document.querySelector('.mark-tag-select .select-display');
    return {
      descLen: ed ? (ed.textContent || '').length : 0,
      hasPublish: btns.includes('发表'),
      markTag: mark ? (mark.innerText || '').trim() : null,
    };
  });
  console.log('GATE', JSON.stringify(gate));
  if (!gate.hasPublish) { console.error('NO_PUBLISH_BUTTON 先跑 publish.cjs'); process.exit(10); }
  if (!gate.descLen) { console.error('DESC_EMPTY 描述为空，拒绝发表'); process.exit(10); }
  if (gate.markTag !== '含AI生成内容') { console.error(`AI_DECLARE_MISSING 视频标注不是「含AI生成内容」（当前：${gate.markTag}），拒绝发表`); process.exit(10); }

  const btn = await findButtonIn(curFrame(), '发表');
  if (!btn) { console.error('PUBLISH_BTN_LOST'); process.exit(10); }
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
