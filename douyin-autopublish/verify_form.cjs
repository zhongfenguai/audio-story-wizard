/**
 * 发布前**整表回读** —— 把编辑页上所有会被发布出去的字段读一遍,落 out/form_check.json。
 * 只读,不点任何按钮。用于：
 *   ① 人工/机器核对(尤其"定时时间到底设上没有"——这一步出过事,见 lib/publish_extras.cjs 注释);
 *   ② 给 do_publish.cjs 留合规证据(它会把 form_check.json 带进 publish_result.json)。
 *
 * 用法: node verify_form.cjs --account "示例账号"
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage } = require('./lib/cdp.cjs');
const { safeScreenshot } = require('./lib/ui.cjs');
const { OUT, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');
const accounts = require('./lib/accounts.cjs');

accounts.requireExplicit();

const VIS = `const vis=(e)=>{const r=e.getBoundingClientRect();if(!r.width||!r.height)return false;
  const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity||1)>0.01;};`;

(async () => {
  console.log(accounts.banner(ACCOUNT, '发布前整表回读'));
  const browser = await connect();
  const page = await getCreatorPage(browser);

  const f = await page.evaluate(`(() => { ${VIS}
    const txt = (e) => (e ? (e.innerText || '').trim() : '');
    const out = {};

    // 标题 / 描述
    const title = document.querySelector('input[placeholder*="标题"]');
    out.title = title ? title.value : '';
    const ta = document.querySelector('div[contenteditable="true"].editor-comp-publish')
      || document.querySelector('div[contenteditable="true"]');
    out.desc = ta ? (ta.innerText || ta.value || '').trim() : '';
    out.descLen = out.desc.length;
    // 字数计数器(19/30、142 / 1000)
    out.counters = [...document.querySelectorAll('*')].filter((e) => e.children.length === 0
      && /^\\d+\\s*\\/\\s*\\d+$/.test((e.innerText || '').trim())).map((e) => e.innerText.trim()).slice(0, 4);

    // 自主声明:值不在标签行里,找**同时含「自主声明」和值**的最小容器
    const decEl = [...document.querySelectorAll('div,section')]
      .filter((e) => /自主声明/.test(e.innerText || '') && /AI生成|内容由/.test(e.innerText || ''))
      .sort((a, b) => a.innerText.length - b.innerText.length)[0];
    out.aiDeclare = decEl ? txt(decEl).replace(/\\s+/g, ' ').slice(0, 60) : '';

    // 话题标签:**编辑页**的权威判据 = 描述编辑器里的 [data-mention="#"] 元素(与 lib/tags.cjs 同口径)。
    //   ⚠️ 两套判据别混用: a[href*="pc_click_hashtag"] 只存在于**发布后**的公开视频页
    //      (那是 probe/check_tags.cjs 的口径),编辑页读它为 0 —— 2026-10-10 混用踩到过一次。
    //   也不要用 [class*="tag"|"topic"]+以 # 开头:那读到的是右侧"关联热点"的推荐词(全是无关的 #太平洋…)。
    const ed = document.querySelector('div[contenteditable="true"].editor-comp-publish');
    const mentionEls = ed ? [...ed.querySelectorAll('[data-mention="#"]')] : [];
    out.tagLinks = mentionEls.length;
    out.tags = mentionEls.map((e) => (e.textContent || '').replace(/[#\\u200b\\s]/g, ''));

    // 合集：优先读 publish.cjs 标记的那个下拉（与 lib/publish_extras.cjs::selectCollection 同一口径）。
    // 旧实现按 /合集/ 在 [class*="select"] 里找，读到的是区块标签（文本就「合集」两个字），
    // 既不证明选上、也不证明没选上（2026-10-12 因此误判过一次）。
    const col = document.querySelector('[data-glm-collection]')
      || [...document.querySelectorAll('.semi-select')].find((e) => vis(e) && /合集|个作品/.test(e.innerText || ''));
    out.collection = col ? txt(col).replace(/\\s+/g, ' ') : '';

    // 发布时间(radio 的 host 文本可能带空白/额外文字,用 includes 而不是全等)
    const radios = [...document.querySelectorAll('input[type=radio],input[type=checkbox]')].map((i) => {
      const host = i.closest('label') || i.parentElement;
      return { t: (host ? txt(host) : '').replace(/\\s+/g, ''), checked: i.checked };
    });
    out.radioCount = radios.length;
    out.scheduleRadio = (radios.find((r) => r.t.includes('定时发布')) || {}).checked;
    out.immediateRadio = (radios.find((r) => r.t.includes('立即发布')) || {}).checked;
    const dt = [...document.querySelectorAll('input')].find((x) => /日期|时间/.test(x.placeholder || ''));
    out.scheduleValue = dt ? dt.value : '';

    // 封面槽位(竖 3:4 / 横 4:3):读 natural 尺寸 —— 9:16 说明回落到视频帧(失败)
    out.covers = [...document.querySelectorAll('[class*="coverControl"]')].map((s) => {
      const tip = txt(s.querySelector('[class*="cover-tip"]'));
      const i = s.querySelector('img');
      return { slot: tip, img: i ? i.naturalWidth + 'x' + i.naturalHeight : 'none' };
    });

    return out;
  })()`);

  const out = { account: ACCOUNT_NAME, at: new Date().toISOString(), ...f };
  fs.writeFileSync(path.join(OUT, 'form_check.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(OUT, 'verify_form.json'), JSON.stringify(out, null, 2));

  console.log('TITLE        ', JSON.stringify(f.title));
  console.log('DESC_LEN     ', f.descLen, 'counters', JSON.stringify(f.counters));
  console.log('AI_DECLARE   ', JSON.stringify(f.aiDeclare));
  console.log('TAGS         ', 'linked=' + f.tagLinks, JSON.stringify(f.tags));
  console.log('COLLECTION   ', JSON.stringify(f.collection));
  console.log('SCHEDULE     ', '定时发布=' + f.scheduleRadio, '立即发布=' + f.immediateRadio, 'value=' + JSON.stringify(f.scheduleValue));
  console.log('COVERS       ', JSON.stringify(f.covers));

  const checks = [];
  if (!/《.+》/.test(f.title || '')) checks.push('标题缺《书名》');
  if (!f.scheduleRadio) checks.push('定时发布未选中');
  if (f.immediateRadio) checks.push('立即发布被选中了(会覆盖定时)');
  // 判据 = 回读值**同时含日期与时间**。🔴 2026-10-10 修:旧版硬编码 `/22:00/` —— 那是 ep013 的临时
  //   目标值被写死进判据,之后任何别的定时时间都会被误报"不是 22:00"(ep014 定 07:00 即被误报)。
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test((f.scheduleValue || '').trim())) {
    checks.push('定时时间没设上（=' + f.scheduleValue + '）');
  }
  if (!(f.tagLinks > 0)) checks.push('一个话题都没挂上（tagLinks=0）');
  if (!/AI生成/.test(f.aiDeclare || '')) checks.push('AI 声明未勾（读到=' + f.aiDeclare + '）');
  // 封面:平台会重编码,不比像素、比**宽高比**(竖≈0.75 / 横≈1.333);9:16(0.5625)= 回落视频帧 = 失败
  const ratio = (s) => { const m = /^(\d+)x(\d+)$/.exec(s || ''); return m ? Number(m[1]) / Number(m[2]) : 0; };
  const v = (f.covers || []).find((c) => c.slot.includes('竖'));
  const h = (f.covers || []).find((c) => c.slot.includes('横'));
  if (!v || Math.abs(ratio(v.img) - 0.75) > 0.03) checks.push('竖封面 3:4 未生效（=' + (v ? v.img : 'none') + '）');
  if (!h || Math.abs(ratio(h.img) - 1.333) > 0.05) checks.push('横封面 4:3 未生效（=' + (h ? h.img : 'none') + '）');
  console.log(checks.length ? 'VERIFY_WARN ' + JSON.stringify(checks) : 'VERIFY_OK');

  await safeScreenshot(page, path.join(OUT, 'verify_form.png'));
  await browser.disconnect();
  process.exit(checks.length ? 2 : 0);
})().catch((e) => { console.error('VERIFY_FAILED', e.message); process.exit(1); });
