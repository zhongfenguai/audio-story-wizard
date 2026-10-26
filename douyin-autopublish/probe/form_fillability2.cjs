/**
 * 只读探针（同上集，但要先进编辑器）：注入一段测试视频 → 等编辑表单渲染 →
 * 枚举并试探写入全部字段 → **不点发布、不保存**，最后关闭标签页丢弃草稿。
 *
 * 用法：node probe/form_fillability2.cjs <video> [--shot]
 * 为什么必须注入视频：/content/upload 只有 file input，标题/描述/封面/合集/声明
 * 这些控件全部挂在上传完成后的编辑页上，不传就没有 DOM 可探。
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT, UPLOAD_URL, ACCOUNT_NAME } = require('../lib/config.cjs');

const VIDEO = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (f) => process.argv.includes(f);
if (!VIDEO || !fs.existsSync(VIDEO)) { console.error('用法: node probe/form_fillability2.cjs <video> [--shot]'); process.exit(1); }

const CODE_SELECTORS = {
  TITLE_INPUT: 'input[placeholder*="作品标题"]',
  DESC_EDITOR: 'div[contenteditable=true].editor-comp-publish',
  FILE_INPUT: 'input[type=file][accept*="video"]',
  COVER_CONTROL: '[class*="coverControl"]',
  DECLARE_RADIO: 'label.semi-radio',
  DECLARE_BAR: '[class*="declaratonBar"]',
};

(async () => {
  const browser = await connect();
  const auth = await getAuthCookies(browser);
  if (!auth.length) { console.log('NOT_LOGGED_IN'); process.exit(3); }

  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  const report = { account: ACCOUNT_NAME, at: new Date().toISOString(), video: path.basename(VIDEO), steps: [] };
  const log = (s) => { console.log(s); report.steps.push(s); };

  try {
    await page.goto(UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await sleep(5000);
    log('UPLOAD_PAGE ' + page.url());

    const fi = await page.$('input[type=file][accept*="video"]');
    if (!fi) { log('FILE_INPUT_MISSING'); throw new Error('file input 不存在'); }
    await fi.uploadFile(VIDEO);
    log('FILE_INJECTED ' + path.basename(VIDEO));

    // 等进编辑器
    const t0 = Date.now();
    while (Date.now() - t0 < 120000) {
      if (/content\/post\/video/.test(page.url())) break;
      await sleep(2000);
    }
    log('EDIT_URL ' + page.url());
    if (!/content\/post\/video/.test(page.url())) throw new Error('没进编辑器');

    // 等上传完成
    const t1 = Date.now();
    let uploaded = false;
    while (Date.now() - t1 < 180000) {
      const txt = await page.evaluate(() => document.body.innerText).catch(() => '');
      if (/上传成功|上传完成/.test(txt)) { uploaded = true; break; }
      await sleep(2500);
    }
    log('UPLOAD_STATE ' + (uploaded ? 'SUCCESS' : 'TIMEOUT'));

    // 等表单渲染
    await page.waitForSelector('input[placeholder*="作品标题"]', { timeout: 90000 })
      .catch(() => log('WAIT_TITLE_TIMEOUT'));
    await sleep(3000);

    // 1) 代码选择器命中
    const sel = await page.evaluate((sels) => {
      const out = {};
      for (const [k, s] of Object.entries(sels)) {
        try { out[k] = document.querySelectorAll(s).length; } catch { out[k] = -1; }
      }
      return out;
    }, CODE_SELECTORS);
    report.selectors = sel;
    log('SELECTOR_HITS ' + JSON.stringify(sel));

    // 2) 枚举全部可输入元素
    const fields = await page.evaluate(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      return [...document.querySelectorAll('input, textarea, [contenteditable="true"]')].map((e, i) => {
        const cls = typeof e.className === 'string' ? e.className.split(/\s+/).filter((x) => /editor|input|title|desc|tag/i.test(x)).slice(0, 3).join('.') : '';
        return {
          idx: i, tag: e.tagName.toLowerCase(), type: e.type || '', ce: e.getAttribute('contenteditable') === 'true',
          ph: (e.placeholder || '').slice(0, 30), cls,
          visible: vis(e), disabled: !!e.disabled, readOnly: !!e.readOnly,
          maxLength: e.maxLength > 0 ? e.maxLength : null,
          value: (e.getAttribute('contenteditable') === 'true' ? (e.innerText || '') : (e.value || '')).slice(0, 25),
        };
      });
    });
    report.fields = fields;
    log(`ENUMERATED ${fields.length}（visible=${fields.filter((f) => f.visible).length}）`);
    for (const f of fields) {
      log(`  [${f.idx}] ${f.visible ? 'V' : '-'}${f.disabled ? 'D' : '-'} ${f.tag}${f.type ? ':' + f.type : ''}${f.ce ? ':ce' : ''} ph=${JSON.stringify(f.ph)} cls=${f.cls} max=${f.maxLength} val=${JSON.stringify(f.value)}`);
    }

    // 3) 关键区块
    const blocks = await page.evaluate(() => {
      const t = document.body.innerText;
      const k = ['设置封面', '添加合集', '自主声明', '内容由AI生成', '定时发布', '立即发布', '添加音乐', '添加标签', '位置', '关联热点', '作品描述', '作品标题', '扩展信息', '预览视频', '发布暂存离开'];
      return Object.fromEntries(k.map((x) => [x, t.includes(x)]));
    });
    report.blocks = blocks;
    log('BLOCKS ' + JSON.stringify(blocks));

    // 4) 写入测试：标题框
    const titleTest = await page.evaluate(() => {
      const el = document.querySelector('input[placeholder*="作品标题"]');
      if (!el) return { ok: false, why: 'not found' };
      const before = el.value;
      el.focus();
      document.execCommand('insertText', false, '填写测试XYZ');
      const after = el.value;
      el.value = before;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: after.includes('填写测试'), before, after, maxLength: el.maxLength };
    });
    report.titleWrite = titleTest;
    log('TITLE_WRITE ' + JSON.stringify(titleTest));

    // 5) 写入测试：描述编辑器
    const descTest = await page.evaluate(() => {
      const el = document.querySelector('div[contenteditable=true].editor-comp-publish');
      if (!el) return { ok: false, why: 'not found' };
      const before = el.innerText;
      el.focus();
      document.execCommand('insertText', false, '填写测试XYZ');
      const after = el.innerText;
      // 还原
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      if (before.trim()) document.execCommand('insertText', false, before);
      return { ok: after.includes('填写测试'), len: after.length, beforeLen: before.length };
    });
    report.descWrite = descTest;
    log('DESC_WRITE ' + JSON.stringify(descTest));

    if (has('--shot')) {
      fs.mkdirSync(OUT, { recursive: true });
      await page.screenshot({ path: path.join(OUT, 'form_editor.png') }).catch(() => {});
      log('SHOT form_editor.png');
    }
  } catch (e) {
    log('ABORT ' + e.message);
  } finally {
    await page.close().catch(() => {});
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'form_fillability2.json'), JSON.stringify(report, null, 1));
    console.log('SAVED out/form_fillability2.json');
    await browser.disconnect();
  }
})().catch((e) => { console.error('PROBE_FAILED', e.message); process.exit(1); });
