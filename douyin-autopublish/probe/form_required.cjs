/**
 * 只读探针：抖音发布表单「必填项」实测。
 *
 * 不靠猜，直接读**发布按钮的 disable 状态**与**平台给出的错误提示**：
 *   什么字段都空 → 发布按钮是否可用？点它报什么？
 *   只填描述     → 是否解锁？
 *   只看不点     → 只读按钮状态 + 页面上的 * 必填标记。
 *
 * 用法：node probe/form_required.cjs <video> [--click]
 *   --click 会真的点「发布」（危险：可能发出去），默认绝不点。
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { UPLOAD_URL, OUT } = require('../lib/config.cjs');

const VIDEO = process.argv[2];
const DO_CLICK = process.argv.includes('--click');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!VIDEO || !fs.existsSync(VIDEO)) { console.error('用法: node probe/form_required.cjs <video> [--click]'); process.exit(1); }

(async () => {
  const browser = await connect();
  if (!(await getAuthCookies(browser)).length) { console.log('NOT_LOGGED_IN'); process.exit(3); }
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  const out = { at: new Date().toISOString(), video: path.basename(VIDEO) };

  try {
    await page.goto(UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await sleep(5000);
    const fi = await page.$('input[type=file][accept*="video"]');
    await fi.uploadFile(VIDEO);
    const t0 = Date.now();
    while (Date.now() - t0 < 120000) { if (/content\/post\/video/.test(page.url())) break; await sleep(2000); }
    const t1 = Date.now();
    while (Date.now() - t1 < 180000) {
      const txt = await page.evaluate(() => document.body.innerText).catch(() => '');
      if (/上传成功|上传完成/.test(txt)) break;
      await sleep(2500);
    }
    await page.waitForSelector('input[placeholder*="作品标题"]', { timeout: 90000 }).catch(() => {});
    await sleep(3000);

    // 1) 定位发布按钮 + 读 disable
    const btnState = async () => page.evaluate(() => {
      const btns = [...document.querySelectorAll('button, [role="button"], .semi-button')];
      const b = btns.find((x) => /^(发布|立即发布|确认发布)$/.test((x.innerText || '').trim()));
      if (!b) return { found: false, candidates: btns.map((x) => (x.innerText || '').trim()).filter(Boolean).slice(0, 12) };
      return {
        found: true, text: (b.innerText || '').trim(),
        disabled: !!b.disabled || b.getAttribute('aria-disabled') === 'true' || /disabled/.test(b.className || ''),
        cls: (b.className || '').slice(0, 80),
      };
    });

    // 2) 页面上的必填标记（* 号 / 必填字样）
    const requiredMarks = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('label, .label, [class*="label"], [class*="form-item"]')) {
        const t = (el.innerText || '').trim();
        if (!t || t.length > 40) continue;
        const star = el.querySelector('[class*="required"], .semi-form-required, span[class*="star"]');
        if (star || /^\*/.test(t) || /必填/.test(t)) out.push({ text: t.slice(0, 40), star: !!star });
      }
      return out.slice(0, 20);
    });

    // 3) 空表单状态
    out.emptyState = { button: await btnState(), requiredMarks };

    // 4) 只填描述（最短正文），再看按钮
    await page.evaluate(() => {
      const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
      if (ed) { ed.focus(); document.execCommand('insertText', false, '测试描述内容'); }
    });
    await sleep(1500);
    out.descOnlyState = { button: await btnState() };

    // 5) 清空描述，看是否回落
    await page.evaluate(() => {
      const ed = document.querySelector('div[contenteditable=true].editor-comp-publish');
      if (ed) { ed.focus(); document.execCommand('selectAll', false, null); document.execCommand('delete', false, null); }
    });
    await sleep(1200);
    out.clearedState = { button: await btnState() };

    // 6) 试点击（默认不点）
    if (DO_CLICK) {
      console.log('CLICKING_PUBLISH (--click)');
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('button, [role="button"], .semi-button')];
        const b = btns.find((x) => /^(发布|立即发布)$/.test((x.innerText || '').trim()));
        if (b) b.click();
      });
      await sleep(3000);
      out.afterClick = await page.evaluate(() => document.body.innerText.slice(0, 600));
    }

    fs.mkdirSync(OUT, { recursive: true });
    await page.screenshot({ path: path.join(OUT, 'form_required.png') }).catch(() => {});
    out.screenshot = 'form_required.png';
    console.log(JSON.stringify(out, null, 1));
  } catch (e) {
    console.log('ABORT', e.message);
  } finally {
    await page.close().catch(() => {});
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'form_required.json'), JSON.stringify(out, null, 1));
    await browser.disconnect();
  }
})().catch((e) => { console.error('PROBE_FAILED', e.message); process.exit(1); });
