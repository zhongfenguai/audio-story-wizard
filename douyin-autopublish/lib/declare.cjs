/**
 * 抖音发布页「自主声明」（AI 内容标识）—— 勾选 + 回读（2026-10-24 同日二次变更后恢复必勾）
 *
 * 🔴 规则时间线：
 *   - 2026-10-08 立：默认必勾（依据见下）。
 *   - 2026-10-24 上午（用户全局决定）：两个平台都改为**不勾**，守卫反向拦截（AI_DECLARE_SET）。
 *   - 🔴 2026-10-24 同日二次变更（用户决定，**分平台**）：
 *     抖音恢复**默认必勾** —— publish.cjs 5.5 步重新调 setAiDeclaration，
 *     publish_guard.cjs 核对回读值与勾选值一致（AI_DECLARE_CHANGED_OR_MISSING）。
 *     视频号（channels-autopublish，「视频标注=含AI生成内容」是另一套控件）**维持不标**。
 *
 * 必勾依据存档：
 *  - 《人工智能生成合成内容标识办法》（2025-09-01 施行）
 *  - 《抖音用户服务协议》4.5：「发布或传播利用…生成式人工智能等新技术新应用制作的
 *    非真实音视频信息…应当以**显著方式**予以标识」
 *  - 抖音《关于升级 AI 内容标识功能的公告》
 * 背景调研见 ../抖音起量调研.md（规则又改回去了，历史标注按日期读）。
 *
 * ── 实测结构（2026-10-08，creator.douyin.com 视频编辑页）────────────────────
 *   <section class="wrapper-XXX">              ← 「自主声明」字段，默认就可见（在「作品描述」下方）
 *     <div class="title-XXX">自主声明</div>
 *     <div class="selectBox-XXX">
 *       <div class="selectText-XXX">请选择自主声明</div>   ← 显示当前值
 *       <span class="chevron-XXX">▾</span>
 *     </div>
 *   </section>
 *
 *   点 selectBox → 弹出**模态**「对作品内容添加声明」：
 *     <div class="semi-modal-body">
 *       <section class="selectorWrapper-XXX">
 *         <div class="semi-radioGroup semi-radioGroup-vertical">
 *           ○ 内容由AI生成            ← 要选这个
 *           ○ 内容为个人观点或见解
 *           ○ 内容为转载信息
 *           ○ 内容含营销推广信息
 *           ○ 虚构演绎，仅供娱乐
 *           ○ 无需添加自主声明
 *       <footer class="btnWrapper-XXX">  [取消]  [确定]   ← 「确定」未选时 disabled
 *
 * ── 五个必须避开的坑（全部实测踩过）──────────────────────────────────────
 *  1. 选项文案是「内容由AI生成」——**AI 两侧没有空格**。写死带空格的正则/字符串会失配。
 *     所以按**语义关键词**匹配（AI ∧ 生成/创作/合成，且排除否定式），不写死文案。
 *  2. 候选元素必须**限定在 `.semi-modal-body` 内**。第一版全页扫 span/label，
 *     把「Ai智能推荐封面生成中…」这类噪音匹配进来了，点了个不相干的元素。
 *  3. semi-radio 的 `input.checked` **恒为 false**（input 视觉隐藏，真实状态在 class 上），
 *     回读**不能看 input.checked** —— 要看字段显示值 `[class*="selectText"]`，
 *     选中并确认后会变成「内容由AI生成」。
 *  4. 🔴 **点选只是弹窗内的暂存，必须点底部的「确定」才写回字段**。
 *     点 × / Escape = 取消（实测：点 × 后字段仍显示「请选择自主声明」）。
 *     且「确定」在未选任何项时是 disabled，选完 React 重渲染才可点 → 要轮询等它可用。
 *  5. 弹窗**不会自动关闭**，不关会盖住发布按钮 → 确认后要校验它真的关了。
 *  6. 🔴 **页面上可能同时有多个 `.semi-modal-body`**（2026-10-09 ep010 首发踩到：
 *     「设置封面」modal 排在 DOM 前面）。`document.querySelector('.semi-modal-body')` 会抓错，
 *     症状 = `AI_DECLARE_OPTIONS []` + `OPTION_NOT_FOUND`，但截图里声明弹窗明明开着、选项也在。
 *     → 一律走 `FIND_DECLARE_MODAL`（按「请选择声明类型」文案 / ≥2 个 radio 认），**不取第一个**。
 *
 * 用法:
 *   const { setAiDeclaration } = require('./declare.cjs');   // 发布链路：勾选 + 回读
 *   const r = await setAiDeclaration(page);                     // 默认勾「内容由AI生成」
 *   const r = await setAiDeclaration(page, { enable: false });   // 显式跳过（--no-ai-declare）
 *   const { readFieldValue, aiLike } = require('./declare.cjs'); // 只要读回/判定时
 *   r = { ok, picked, options, reason }
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 🔴 语义匹配：AI ∧ 生成类，且排除否定式（"无需添加…"不含 AI 所以天然不命中，否定式是防未来改版）
const AI_RE = /(AI|Ai|ai|人工智能|生成式|智能生成)/;
const GEN_RE = /(生成|创作|合成|制作|创造)/;
const NEG_RE = /(非|不是|不支持|无需|没有|否认)\s*(AI|Ai|ai|人工智能)/;

/** 这条文案像不像「内容由 AI 生成」 */
function aiLike(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 30) return false;
  return AI_RE.test(t) && GEN_RE.test(t) && !NEG_RE.test(t);
}

/**
 * 找到**声明弹窗**。
 *
 * 🔴 2026-10-09 踩坑（ep010 首发时踩到）：页面上可能**同时存在多个 `.semi-modal-body`** ——
 *    「设置封面」弹窗排在 DOM 前面，`document.querySelector('.semi-modal-body')` 会抓到它。
 *    症状：`AI_DECLARE_OPTIONS []` + `OPTION_NOT_FOUND`，而截图里弹窗明明开着、选项也在。
 *    （旧版没踩到是因为那次发布没传封面，页面上只有声明一个 modal。）
 *    → 单一口径：**只认「可见且含声明选项」的那个 modal**，不取第一个。
 *    优先按文案（请选择声明类型 / 添加声明）认，退一步按「≥2 个 label.semi-radio」认。
 */
const FIND_DECLARE_MODAL = function findDeclareModal() {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const modals = [...document.querySelectorAll('.semi-modal-body')].filter((m) => m.offsetParent);
  return modals.find((m) => /请选择声明类型|添加声明/.test(norm(m.innerText)))
    || modals.find((m) => m.querySelectorAll('label.semi-radio').length >= 2)
    || null;
};

/** 页面内可直接求值的表达式：拿到声明弹窗元素（找不到返回 null）。单一口径。 */
const MODAL_EXPR = `(${FIND_DECLARE_MODAL.toString()})()`;

/** 「自主声明」字段是否可见（= 没被折叠） */
async function isDeclareVisible(page) {
  return page.evaluate(() => {
    const lbl = [...document.querySelectorAll('div,span,p')]
      .filter((e) => e.offsetParent && e.children.length === 0 && (e.innerText || '').trim() === '自主声明')[0];
    return !!lbl;
  });
}

/** 兜底：字段被「高级设置」折叠时展开它（实测当前版本默认展开，但新号/改版可能收起来） */
async function expandAdvanced(page) {
  if (await isDeclareVisible(page)) return 'ALREADY_OPEN';
  const r = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('button,div,span,a')]
      .filter((e) => e.offsetParent && /高级设置|展开更多|更多设置/.test(e.innerText || ''))
      .filter((e) => (e.innerText || '').trim().length <= 20)
      .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
    if (!cands.length) return 'NOT_FOUND';
    cands[0].click();
    return 'CLICKED:' + cands[0].tagName;
  });
  if (r.startsWith('CLICKED')) await sleep(1800);
  return r;
}

/** 点开「自主声明」→ 弹出声明类型弹窗（已开着就直接用，重复点会被弹窗遮罩吃掉） */
async function openModal(page) {
  const r = await page.evaluate(`(() => {
    if (${MODAL_EXPR}) return 'ALREADY_OPEN';
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const lbl = [...document.querySelectorAll('div,span,p')]
      .filter((e) => e.offsetParent && e.children.length === 0 && norm(e.innerText) === '自主声明')[0];
    if (!lbl) return 'LABEL_NOT_FOUND';
    const sec = lbl.closest('section') || lbl.parentElement;
    const box = sec && sec.querySelector('[class*="selectBox"]');
    if (!box) return 'SELECT_BOX_NOT_FOUND';
    box.click();
    return 'CLICKED';
  })()`);
  if (r === 'CLICKED') await sleep(1600);
  return r;
}

/** 读弹窗内的可选项（**限定在声明弹窗内** —— 页面上可能另有「设置封面」modal，见 FIND_DECLARE_MODAL） */
async function readOptions(page) {
  return page.evaluate(`(() => {
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const modal = ${MODAL_EXPR};
    if (!modal) return { err: 'NO_MODAL', options: [] };
    const radios = [...modal.querySelectorAll('label.semi-radio')].filter((e) => e.offsetParent);
    const options = radios.map((e) => norm(e.innerText)).filter(Boolean);
    return { err: null, options };
  })()`);
}

/** 点选某个选项 */
async function pickOption(page, text) {
  return page.evaluate(`(() => {
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const modal = ${MODAL_EXPR};
    if (!modal) return 'NO_MODAL';
    const el = [...modal.querySelectorAll('label.semi-radio')]
      .filter((e) => e.offsetParent)
      .find((e) => norm(e.innerText) === ${JSON.stringify(text)});
    if (!el) return 'OPTION_GONE';
    el.click();
    return 'CLICKED';
  })()`);
}

/**
 * 确认并关闭声明弹窗。
 *
 * 🔴 必须点「确定」——**点 × / Escape 等于取消**。
 *    实测（2026-10-08）：弹窗里点选 radio 只是**弹窗内的暂存**，字段本身没变；
 *    点 × 关掉之后回读 `selectText` 仍是「请选择自主声明」。
 * ⚠️ 「确定」在勾任何选项前是 **disabled**（class 带 semi-button-disabled），
 *    选完 React 重渲染才变可点 —— 所以必须**轮询等它可用**再点。
 */
async function confirmModal(page) {
  let confirmed = false;
  for (let i = 0; i < 12; i++) {
    const r = await page.evaluate(`(() => {
      const modal = ${MODAL_EXPR};
      if (!modal) return { open: false };
      const btns = [...modal.querySelectorAll('button')]
        .filter((e) => e.offsetParent && /^(确定|确认|保存|提交|完成)$/.test((e.innerText || '').trim()));
      const btn = btns.find((e) => !e.disabled && !/disabled/.test(e.className || ''));
      if (!btn) return { open: true, ready: false };
      btn.click();
      return { open: true, ready: true, text: (btn.innerText || '').trim() };
    })()`);
    if (!r.open) break;
    if (r.ready) { confirmed = true; console.log('AI_DECLARE_CONFIRM', r.text); break; }
    await sleep(450);
  }
  await sleep(900);
  const closed = await closeIfStillOpen(page);
  console.log('AI_DECLARE_MODAL', confirmed ? 'CONFIRMED' : 'CONFIRM_FAILED', closed ? 'CLOSED' : 'STILL_OPEN');
  return confirmed && closed;
}

/** 关掉残留弹窗（只用于探查/兜底，不修改选择） */
async function dismissModal(page) {
  const closed = await closeIfStillOpen(page);
  console.log('AI_DECLARE_MODAL_DISMISS', closed ? 'CLOSED' : 'STILL_OPEN');
  return closed;
}

/** 弹窗还开着就 × / Escape 关掉；返回是否已关（只针对**声明弹窗**，别误关「设置封面」） */
async function closeIfStillOpen(page) {
  const isOpen = () => page.evaluate(`!!(${MODAL_EXPR})`);
  if (!(await isOpen())) return true;
  await page.evaluate(`(() => {
    const modal = ${MODAL_EXPR};
    const btn = modal && modal.querySelector('.semi-modal-close, [class*="modal-close"], [aria-label*="close" i]');
    if (btn) btn.click();
  })()`);
  await sleep(800);
  if (await isOpen()) { await page.keyboard.press('Escape').catch(() => {}); await sleep(800); }
  return !(await isOpen());
}

/** 回读「自主声明」字段的显示值 + 预览条（这才是真判据，不是 input.checked） */
async function readFieldValue(page) {
  return page.evaluate(() => {
    const lbl = [...document.querySelectorAll('div,span,p')]
      .filter((e) => e.offsetParent && e.children.length === 0 && (e.innerText || '').trim() === '自主声明')[0];
    let selectText = null;
    if (lbl) {
      const sec = lbl.closest('section') || lbl.parentElement;
      const t = sec && sec.querySelector('[class*="selectText"]');
      if (t) selectText = (t.innerText || '').replace(/\s+/g, ' ').trim();
    }
    const bar = document.querySelector('[class*="declaratonBar"]');
    return { selectText, bar: bar ? (bar.innerText || '').replace(/\s+/g, ' ').trim() : null };
  });
}

/**
 * 勾选 AI 声明。
 * @returns {Promise<{ok:boolean, picked:?string, options:string[], reason:string}>}
 */
async function setAiDeclaration(page, opts = {}) {
  const enable = opts.enable !== false;
  const out = { ok: false, picked: null, options: [], reason: '' };

  if (!enable) {
    out.reason = 'SKIPPED';
    console.log('AI_DECLARE_SKIPPED 显式跳过（--no-ai-declare）');
    return out;
  }

  // 1) 字段可见性（必要时展开「高级设置」）
  if (!(await isDeclareVisible(page))) {
    const adv = await expandAdvanced(page);
    console.log('AI_DECLARE_ADVANCED', adv);
  }
  if (!(await isDeclareVisible(page))) {
    out.reason = 'FIELD_NOT_FOUND';
    console.log('AI_DECLARE_FIELD_NOT_FOUND 找不到「自主声明」字段（高级设置没展开？页面改版？）');
    return out;
  }

  // 2) 打开弹窗（ALREADY_OPEN = 上次脚本留下了没关的弹窗，直接用）
  const opened = await openModal(page);
  if (opened !== 'CLICKED' && opened !== 'ALREADY_OPEN') {
    out.reason = opened;
    console.log('AI_DECLARE_OPEN_FAILED', opened);
    return out;
  }

  // 3) 读选项（限定在弹窗内）
  const { err, options } = await readOptions(page);
  out.options = options;
  console.log('AI_DECLARE_OPTIONS', JSON.stringify(options));
  if (err) {
    out.reason = err;
    console.log('AI_DECLARE_MODAL_NOT_OPEN', err);
    return out;
  }

  const target = options.find(aiLike);
  if (!target) {
    await dismissModal(page);
    out.reason = 'OPTION_NOT_FOUND';
    console.log('AI_DECLARE_OPTION_NOT_FOUND 没有 AI 生成类选项 —— 上面 OPTIONS 是实际选项，据此调整匹配');
    return out;
  }

  // 4) 点选
  const clicked = await pickOption(page, target);
  console.log('AI_DECLARE_CLICK', JSON.stringify(target), clicked);
  await sleep(1200);

  // 5) 🔴 点「确定」提交 —— 点 × / Escape 都只是取消（实测字段会复位）
  const confirmed = await confirmModal(page);

  // 6) 🔴 回读：看字段显示值（input.checked 恒 false，不能用）
  const val = await readFieldValue(page);
  console.log('AI_DECLARE_SHOWN', JSON.stringify(val));

  const hit = [val.selectText, val.bar].filter(Boolean).some(aiLike);
  out.ok = hit && confirmed;
  out.picked = target;
  out.reason = hit ? (confirmed ? 'OK' : 'CONFIRM_FAILED') : 'READBACK_FAILED';
  console.log(out.ok
    ? 'AI_DECLARE_OK ' + target
    : 'AI_DECLARE_FAILED 点了 ' + JSON.stringify(target) + ' 但回读 ' + JSON.stringify(val)
      + '（' + out.reason + '）');
  return out;
}

/**
 * 只探查、不勾选 —— 打印弹窗内全部可选项，供改版后核对。
 */
async function probeDeclaration(page) {
  const visible = await isDeclareVisible(page);
  console.log('PROBE_FIELD_VISIBLE', visible);
  if (!visible) {
    const adv = await expandAdvanced(page);
    console.log('PROBE_ADVANCED', adv);
    if (!(await isDeclareVisible(page))) { console.log('PROBE_ABORT 字段不可见'); return; }
  }
  const opened = await openModal(page);
  console.log('PROBE_OPEN', opened);
  const { err, options } = await readOptions(page);
  console.log('PROBE_MODAL_ERR', err);
  console.log('PROBE_OPTIONS', JSON.stringify(options));
  console.log('PROBE_MATCH', JSON.stringify(options.find(aiLike) || null));
  await dismissModal(page);
  console.log('PROBE_DONE 未勾选');
}

module.exports = { setAiDeclaration, probeDeclaration, readFieldValue, aiLike, isDeclareVisible, expandAdvanced };
