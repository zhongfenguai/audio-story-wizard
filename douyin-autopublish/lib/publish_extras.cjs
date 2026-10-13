/**
 * 抖音发布表单扩展项:合集 / 定时发布 / 封面
 * 用法: const { selectCollection, setSchedule, uploadCover } = require('./publish_extras.cjs');
 * 前提: 已在视频编辑页(publish.cjs 的「发布就绪」状态)。
 *
 * ep007 实测要点(2026-10-07):
 *  - 封面弹窗上传后有自己的裁切确认,要点弹窗里的「保存」;
 *  - 合集下拉是 semi-design Select,点开后从浮层里按文本选;
 *  - 定时发布选 radio 后出现日期+时间输入,必须按 Tab/点击让时间控件失焦才算数。
 */
const { clickRadio } = require('./ui.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 「在不在正确的页面上」两道判据（2026-10-12 各踩过一次，抽成函数是为了能拿真实 URL 回归）：
 * manage 页也有一个隐藏 file input，注进去跳的是列表第一条作品的编辑页。
 */
/** 上传页判据：导航到 UPLOAD_URL 之后仍不在上传页 = 被 SPA 重定向了，别注视频 */
function isUploadPage(url, uploadUrl) { return url.startsWith(uploadUrl); }
/** 编辑页判据：新上传的表单不带 iid（`?enter_from=publish_page`）；带 iid = 已有作品的编辑页 */
function existingWorkIid(url) { return (url.match(/[?&]iid=(\d+)/) || [])[1] || null; }

/** 选合集:点开「请选择合集」下拉,选文本匹配的项(contains 匹配,选项可能带「N个作品」尾巴) */
async function selectCollection(page, name) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const clicked = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.semi-select, [class*="select"]')]
        .find((e) => e.offsetParent && /请选择合集/.test(e.innerText || ''));
      if (!el) return false;
      // 🔴 标记这一个下拉，回读只认它。旧回读用 /合集/ 在同类元素里找，命中的是区块标签
      //   （文本只有「合集」两个字）→ 永远判 NOT_APPLIED（2026-10-12 假阴性，
      //   真值要靠「作品合集」页的作品数才能确认）。
      el.dataset.glmCollection = '1';
      el.click();
      return true;
    });
    if (!clicked) { console.log('COLLECTION_SELECT_NOT_FOUND'); return false; }
    await sleep(2500);
    const ok = await page.evaluate((n) => {
      const all = [...document.querySelectorAll('.semi-option, [class*="option"], li, [class*="item"]')]
        .filter((e) => e.offsetParent && (e.innerText || '').includes(n));
      // 精确匹配优先,再退 contains(选项尾巴可能带「N个作品」之类)
      const opt = all.find((e) => (e.innerText || '').trim() === n)
        || all.find((e) => (e.innerText || '').length < n.length + 20);
      if (!opt) return false;
      opt.click();
      return true;
    }, name);
    if (ok) {
      // 回读:下拉里现在应该显示合集名,不是「请选择合集」
      await sleep(1000);
      const shown = await page.evaluate((n) => {
        const marked = document.querySelector('[data-glm-collection]');
        if (marked) return { src: 'marked', text: (marked.innerText || '').trim() };
        // 标记节点被 React 换掉了：退一步，只认真下拉（.semi-select）里显示着合集名的那个
        const alt = [...document.querySelectorAll('.semi-select')]
          .find((e) => e.offsetParent && (e.innerText || '').includes(n));
        return { src: alt ? 'fallback' : 'none', text: alt ? (alt.innerText || '').trim() : '' };
      }, name);
      const hit = shown.text.includes(name);
      console.log('COLLECTION_SELECTED ' + name, 'SHOWN', JSON.stringify(shown.text), 'VIA', shown.src, hit ? 'OK' : 'NOT_APPLIED');
      await sleep(800);
      return hit;
    }
    if (attempt === 1) { await page.keyboard.press('Escape'); await sleep(800); }
  }
  console.log('COLLECTION_OPTION_NOT_FOUND ' + name);
  return false;
}

/** 定时发布:radio + 日期时间。when 形如 "2026-10-08 12:30"
 *
 *  🔴 2026-10-10 ep013 实测,浮层是 **semi-design DatePicker**,结构如下(probe_schedule.cjs 抓的真身):
 *    .semi-datepicker(面板 284x378, portal → **fixed 定位**,单元格 offsetParent === null)
 *      .semi-datepicker-navigation / .semi-datepicker-navigation-month   ← "2026年 10月"
 *      .semi-datepicker-month → .semi-datepicker-weekday-item ×7
 *                             → .semi-datepicker-day (DIV!不是 td/li,类名里也**没有** "cell")
 *                               · .semi-datepicker-day-disabled  过去日期
 *                               · .semi-datepicker-day-today / -selected  今天=当前选中
 *      .semi-datepicker-switch  ← 底部切换条
 *        .semi-datepicker-switch-date[.semi-datepicker-switch-date-active]   左:日期
 *        .semi-datepicker-switch-time                                       右:时间
 *   点「时间」段 → 面板切成两列滚动列表:
 *      .semi-datepicker-tpk → .semi-scrolllist
 *        .semi-scrolllist-item-wheel.undefined-list-hour   → UL>LI "00".."23"
 *        .semi-scrolllist-item-wheel.undefined-list-minute → UL>LI "00分"/"01".. ← 文本带「分」字!
 *
 *  两个必须记住的坑:
 *   ① 旧实现的选日选择器是 `td,li,[class*="cell"]` —— semi 用的是 `div.semi-datepicker-day`,
 *      三条全不匹配 → **恒 NOT_FOUND**。日志只有一行 `SCHEDULE_DAY 10 NOT_FOUND`,机制完全静默。
 *   ② 旧实现用 `.offsetParent` 过滤"可见" —— fixed 浮层里恒为 null,也是必瞎。
 *      统一改用 `vis()`:有盒尺寸 + 非 hidden/display:none + opacity>0。
 *  判据(2026-10-10 收紧):回读值必须**同时**含日期与时间 —— 只判日期时,时间停在平台默认值
 *  (那天默认 19:00)也会报"成功",一点发布就错时。
 */
const VIS_FN = 'const vis=(e)=>{const r=e.getBoundingClientRect();if(!r.width||!r.height)return false;'
  + "const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity||1)>0.01;};";

/** 日期时间浮层是否展开 */
function schedulePanelOpen(page) {
  return page.evaluate(`(() => { ${VIS_FN}
    return [...document.querySelectorAll('.semi-datepicker-month-grid, .semi-datepicker-tpk')].some(vis);
  })()`);
}

/** 展开浮层(已开着就跳过)。返回 'ALREADY_OPEN' / 'CLICKED' / 'NO_INPUT' */
async function openSchedulePanel(page) {
  if (await schedulePanelOpen(page)) return 'ALREADY_OPEN';
  const r = await page.evaluate(`(() => { ${VIS_FN}
    const i = [...document.querySelectorAll('input')].find((x) => vis(x) && /日期|时间/.test(x.placeholder || ''));
    if (!i) return 'NO_INPUT';
    i.scrollIntoView({ block: 'center' });
    const o = { bubbles: true, cancelable: true, view: window };
    i.dispatchEvent(new MouseEvent('mousedown', o));
    i.dispatchEvent(new MouseEvent('mouseup', o));
    i.dispatchEvent(new MouseEvent('click', o));
    return 'CLICKED';
  })()`);
  await sleep(1500);
  return r;
}

/** 把日历翻到 Y 年 M 月。返回 'OK:2026年 10月' / 'NO_NAV' / 'NO_NAV_BTN' / 'MISMATCH' */
async function ensureMonth(page, Y, M) {
  for (let i = 0; i < 24; i++) {
    const cur = await page.evaluate(`(() => { ${VIS_FN}
      const n = [...document.querySelectorAll('.semi-datepicker-navigation-month')].find(vis);
      return n ? (n.innerText || '').replace(/\\s+/g, '') : '';
    })()`);
    if (!cur) return 'NO_NAV';
    const m = cur.match(/(\d{4})年(\d{1,2})月/);
    if (!m) return 'NO_NAV_TEXT:' + cur;
    if (Number(m[1]) === Y && Number(m[2]) === M) return 'OK:' + cur;
    const wantNext = Number(m[1]) * 12 + Number(m[2]) < Y * 12 + M;
    const ok = await page.evaluate(`(() => { ${VIS_FN}
      const nav = [...document.querySelectorAll('.semi-datepicker-navigation')].find(vis);
      if (!nav) return false;
      const arrows = [...nav.querySelectorAll('svg, button')].filter(vis);
      if (arrows.length < 2) return false;
      const el = ${wantNext ? 'arrows[arrows.length - 1]' : 'arrows[0]'};
      const btn = el.closest('button') || el.parentElement || el;
      btn.click();
      return true;
    })()`);
    if (!ok) return 'NO_NAV_BTN';
    await sleep(700);
  }
  return 'MISMATCH';
}

async function setSchedule(page, when) {
  const radio = await clickRadio(page, '定时发布');
  if (!radio) { console.log('SCHEDULE_RADIO_NOT_FOUND'); return false; }
  await sleep(1200);

  const [date, time] = when.split(' ');
  const [Y, M, D] = date.split('-').map(Number);
  const [HH, MM] = time.split(':');

  // 1) 展开浮层
  const open = await openSchedulePanel(page);
  console.log('SCHEDULE_PANEL', open);
  if (open === 'NO_INPUT') { console.log('SCHEDULE_INPUT_NOT_FOUND'); return false; }

  // 2) 若停在「选择时间」视图,先切回日期视图(.semi-datepicker-switch-date)
  await page.evaluate(`(() => { ${VIS_FN}
    const tpk = [...document.querySelectorAll('.semi-datepicker-tpk')].find(vis);
    if (!tpk) return;
    const d = [...document.querySelectorAll('.semi-datepicker-switch-date')].find(vis);
    if (d) d.click();
  })()`);
  await sleep(900);

  // 3) 月份对齐
  const mk = await ensureMonth(page, Y, M);
  console.log('SCHEDULE_MONTH', mk);
  if (!mk.startsWith('OK')) { console.log('SCHEDULE_MONTH_NOT_REACHED 目标 ' + Y + '年' + M + '月,卡在 ' + mk); return false; }

  // 4) 选日 —— 真身是 DIV.semi-datepicker-day
  const dayR = await page.evaluate(`(() => { ${VIS_FN}
    const want = ${JSON.stringify(String(D))};
    const ok = (e) => vis(e) && !/day-(disabled|outside|other-month)/.test(String(e.className));
    // 主路径:半设计组件自带类名;兜底路径:老选择器(防平台改版)
    let cells = [...document.querySelectorAll('.semi-datepicker-day')].filter(ok);
    let path = 'semi-day';
    if (!cells.length) { cells = [...document.querySelectorAll('td,li,[class*="cell"]')].filter(ok); path = 'fallback'; }
    const hit = cells.find((e) => (e.innerText || '').trim() === want);
    if (!hit) return 'NOT_FOUND';
    hit.click();
    return 'CLICKED:' + path;
  })()`);
  console.log('SCHEDULE_DAY', D, dayR);
  if (dayR === 'NOT_FOUND') {
    console.log('SCHEDULE_DAY_NOT_FOUND ' + date + ' —— 目标日在当前日历页里找不到(月份没对齐或该日被禁用)');
    return false;
  }
  await sleep(1200);

  // 5) 点「时间」段 → 两列滚动列表
  await page.evaluate(`(() => { ${VIS_FN}
    const sw = [...document.querySelectorAll('.semi-datepicker-switch-time')].find(vis);
    if (sw) sw.click();
  })()`);
  await sleep(1500);
  // 🔴 2026-10-10 ep014 实测:滚动列表是**双份副本**(60 个值 × 2 = 120 项,每项 36px),
  //   滚动容器 = .semi-scrolllist-list-outer;选中值**只由 scrollTop 决定**
  //   (中心项 = round((scrollTop + clientHeight/2) / liH)) —— 点击 li / scrollIntoView **都可能不改值**。
  //   坑:目标值是列表**首项**(如分钟 "00")时,第一份副本 offsetTop=0 ⇒ 居中所需 scrollTop 为负,
  //   被 clamp 到 0 ⇒ 中心落回第 3~4 项 ⇒ **值永远是"当前分钟"**。
  //   (ep014 症状:目标 07:00 落成 07:03;平台把"当前分钟"项标成 "03分" —— 那个「分」字后缀就是这条坑的签名。)
  //   正解 = 同值副本里**选那个 scrollTop 落在 [0, sh−ch] 内的**,直接设 scrollTop 再派发 scroll 事件。
  //   ⚠️ 本注释必须在 evaluate 模板串**之外** —— 里面若出现反引号会把模板串截断(2026-10-10 踩到)。
  const picked = await page.evaluate(`(() => { ${VIS_FN}
    const wheel = (k) => [...document.querySelectorAll('.semi-scrolllist-item-wheel')]
      .find((w) => vis(w) && String(w.className).includes('list-' + k));
    const pick = (k, val) => {
      const w = wheel(k);
      if (!w) return false;
      const sc = [...w.querySelectorAll('*')].find((e) => {
        const s = getComputedStyle(e);
        return /auto|scroll/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1;
      });
      if (!sc) return false;
      // 项文本带「分」/「时」后缀("00分" / "07时"),统一抽数字比数值
      const same = [...w.querySelectorAll('li')].filter((x) => {
        const t = (x.innerText || '').replace(/[^0-9]/g, '');
        return t !== '' && Number(t) === Number(val);
      });
      if (!same.length) return false;
      const max = sc.scrollHeight - sc.clientHeight;
      const centerOf = (e) => e.offsetTop + e.offsetHeight / 2 - sc.clientHeight / 2;
      let best = null;
      for (const cand of same) {
        const t = centerOf(cand);
        if (t >= 0 && t <= max) { best = t; break; }
      }
      if (best === null) best = Math.max(0, Math.min(max, centerOf(same[0])));
      sc.scrollTop = best;
      sc.dispatchEvent(new Event('scroll', { bubbles: true }));
      return true;
    };
    return (pick('hour', ${JSON.stringify(HH)}) ? 'H' : 'x') + (pick('minute', ${JSON.stringify(MM)}) ? 'M' : 'x');
  })()`);
  console.log('SCHEDULE_TIME', time, picked === 'HM' ? 'OK' : picked + '(x=没点到)');
  await sleep(1600);

  // 6) 切回日期视图,再收起浮层(点空白处触发"外部点击";最后才退到 Esc)
  await page.evaluate(`(() => { ${VIS_FN}
    const d = [...document.querySelectorAll('.semi-datepicker-switch-date')].find(vis);
    if (d) d.click();
  })()`);
  await sleep(700);
  for (let i = 0; i < 2 && (await schedulePanelOpen(page)); i++) {
    await page.evaluate(`(() => {
      const b = document.body;
      const o = { bubbles: true, cancelable: true, view: window };
      b.dispatchEvent(new MouseEvent('mousedown', o));
      b.dispatchEvent(new MouseEvent('mouseup', o));
      b.dispatchEvent(new MouseEvent('click', o));
    })()`);
    await sleep(900);
  }
  if (await schedulePanelOpen(page)) {
    await page.keyboard.press('Escape');
    await sleep(900);
  }
  const stillOpen = await schedulePanelOpen(page);
  const val = await page.evaluate(`(() => { ${VIS_FN}
    const i = [...document.querySelectorAll('input')].find((x) => vis(x) && /日期|时间/.test(x.placeholder || ''));
    return i ? i.value : '';
  })()`);
  const ok = val.includes(date) && val.includes(time);
  console.log('SCHEDULE_SET', when, 'INPUT_VALUE', JSON.stringify(val),
    'PANEL', stillOpen ? 'STILL_OPEN' : 'CLOSED', ok ? 'OK' : 'MISMATCH');
  return ok;
}

/**
 * 上传封面。kind: 'v' = 竖封面 3:4,'h' = 横封面 4:3
 *
 * 🔴 2026-10-10 ep012 实测：封面**上传了但平台没采用**（平台回落到 9:16 视频帧，且全程无告警）。
 *    三个选择器全部过期/选错，共同造成「静默失败 + 假阳性成功」：
 *    ① 入口文案：旧实现找「选择封面」，页面现在是 **「编辑封面」**（悬停在封面缩略图上的浮层里）。
 *       找不到 → return false，但调用方（publish.cjs）没把返回值当回事 → 静默。
 *    ② file input 选错：页面有 4 个 `input[type=file][accept*=image]`，**前两个属于「AI 参考图」**，
 *       封面的是「点击上传文件或拖拽文件到这里」那个。旧实现取第一个 → 传给了 AI 参考图。
 *    ③ 弹窗判定过期：`coverModalOpen` 找 `[class*="semi-modal-body"]`，而实际弹窗是
 *       `[class*="modal"]`（modal-ExKlcK / dy-creator-content-modal）→ 恒判「弹窗已关」→
 *       从不点确认键、直接报 COVER_SAVED → **假阳性**（这就是为什么日志说"封面已保存"、实际没存）。
 *
 *    现在：入口按**槽位标签**（竖封面3:4 / 横封面4:3）定位 → 点该槽的「编辑封面」；
 *    file input 按**上游文案**挑「点击上传文件|上传封面」那个（排除「生成参考图|智能参考」）；
 *    确认键等 enabled 再点；**读回槽位图 src 变了才算成功**（返回 false 时调用方必须告警）。
 *    横封面（4:3）实测「完成」常 disabled（平台侧对该槽自定义上传有限制），失败只告警不阻塞发布。
 */
async function readSlotCover(page, kind) {
  const want = kind === 'v' ? '竖封面' : '横封面';
  return await page.evaluate((w) => {
    const slot = [...document.querySelectorAll('[class*="coverControl"]')]
      .find((s) => ((s.querySelector('[class*="cover-tip"]') || {}).innerText || '').includes(w));
    const i = slot ? slot.querySelector('img') : null;
    return i ? { nw: i.naturalWidth, nh: i.naturalHeight, src: i.src || '' } : null;
  }, want);
}

async function uploadCover(page, imgPath, kind = 'v') {
  const want = kind === 'v' ? '竖封面' : '横封面';
  const before = await readSlotCover(page, kind);
  // 1) 打开该槽位的封面编辑器（入口文案兼容多种版本）
  const open = await page.evaluate((w) => {
    const slot = [...document.querySelectorAll('[class*="coverControl"]')]
      .find((s) => ((s.querySelector('[class*="cover-tip"]') || {}).innerText || '').includes(w));
    if (!slot) return 'NO_SLOT';
    const btn = [...slot.querySelectorAll('div,span,button')]
      .find((e) => /^(编辑封面|选择封面|设置封面|上传封面)$/.test((e.innerText || '').trim()));
    if (!btn) return 'NO_ENTRY';
    btn.click();
    return 'OPENED';
  }, want);
  if (open !== 'OPENED') { console.log('COVER_ENTRY_NOT_FOUND', want, open); return false; }
  await sleep(3000);
  // 2) 找**封面**的 file input（按上游文案排除 AI 参考图那两个）
  const idx = await page.evaluate(() => {
    const ins = [...document.querySelectorAll('input[type=file]')];
    return ins.findIndex((i) => {
      let p = i;
      for (let k = 0; k < 8 && p.parentElement; k++) {
        p = p.parentElement;
        const t = p.innerText || '';
        if (/点击上传文件|上传封面/.test(t)) return true;
        if (/生成参考图|智能参考/.test(t)) return false;
      }
      return false;
    });
  });
  if (idx < 0) { console.log('COVER_INPUT_NOT_FOUND', want, '（弹窗结构可能又变了）'); return false; }
  const inputs = await page.$$('input[type=file]');
  await inputs[idx].uploadFile(imgPath);
  console.log('COVER_UPLOADING', want, 'input#' + idx);
  await sleep(6000);
  const preview = await page.evaluate(() => {
    const m = [...document.querySelectorAll('[class*="modal"]')].find((x) => x.offsetParent && /封面/.test(x.innerText || ''));
    const i = m ? m.querySelector('img') : null;
    return i ? i.naturalWidth + 'x' + i.naturalHeight : 'none';
  });
  console.log('COVER_PREVIEW', want, preview);
  // 3) 点确认键（等 enabled），关掉弹窗
  await settleCoverModal(page, want);
  // 4) 读回：槽位图 src 变了才算成功
  await sleep(1500);
  const after = await readSlotCover(page, kind);
  const changed = !!after && (!before || before.src !== after.src);
  console.log((changed ? 'COVER_SAVED ' : 'COVER_NOT_APPLIED ') + want
    + ' before=' + (before ? before.src.slice(-30) : 'null') + ' after=' + (after ? after.src.slice(-30) : 'null'));
  return changed;
}

/**
 * 选择平台「AI封面」推荐结果。
 * 该能力只存在于创作者中心页面，官方发布 API 没有对应参数，因此必须走页面交互。
 */
async function selectSmartCover(page, kind = 'v') {
  const want = kind === 'v' ? '竖封面' : '横封面';
  const before = await readSlotCover(page, kind);
  const open = await page.evaluate((w) => {
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const slot = [...document.querySelectorAll('[class*="coverControl"]')]
      .find((s) => ((s.querySelector('[class*="cover-tip"]') || {}).innerText || '').includes(w));
    if (!slot) return 'NO_SLOT';
    const btn = [...slot.querySelectorAll('div,span,button')]
      .find((e) => visible(e) && /^(编辑封面|选择封面|设置封面|上传封面)$/.test((e.innerText || '').trim()));
    if (!btn) return 'NO_ENTRY';
    btn.click();
    return 'OPENED';
  }, want);
  if (open !== 'OPENED') {
    console.log('SMART_COVER_ENTRY_NOT_FOUND', want, open);
    return false;
  }

  const modalReady = async () => page.evaluate(() => {
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 100 && r.height > 100 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    return [...document.querySelectorAll('[class*="modal"]')]
      .some((m) => visible(m) && /封面/.test(m.innerText || ''));
  });

  let modal = null;
  for (let i = 0; i < 30 && !modal; i++) {
    await sleep(500);
    modal = await modalReady();
  }
  if (!modal) {
    console.log('SMART_COVER_MODAL_NOT_READY', want);
    return false;
  }

  // 平台生成是异步的，先切到 AI 封面页，再等待缩略图或生成按钮完成。
  const tab = await page.evaluate(() => {
    const m = [...document.querySelectorAll('[class*="modal"]')]
      .find((x) => x.getBoundingClientRect().width > 100 && /封面/.test(x.innerText || ''));
    if (!m) return 'NO_MODAL';
    const el = [...m.querySelectorAll('button,div,span')]
      .find((x) => (x.innerText || '').trim() === 'AI封面');
    if (!el) return 'NO_TAB';
    el.click();
    return 'CLICKED';
  });
  if (tab === 'NO_MODAL' || tab === 'NO_TAB') {
    console.log('SMART_COVER_TAB_NOT_FOUND', want, tab);
    await closeCoverModal(page);
    return false;
  }

  let candidate = null;
  let generated = false;
  for (let i = 0; i < 60 && !candidate; i++) {
    const state = await page.evaluate(() => {
      const visible = (e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
      };
      const m = [...document.querySelectorAll('[class*="modal"]')]
        .find((x) => visible(x) && /封面/.test(x.innerText || ''));
      if (!m) return { status: 'NO_MODAL' };
      const thumbs = [...m.querySelectorAll('img')].filter((img) => {
        const r = img.getBoundingClientRect();
        return visible(img) && img.complete && img.naturalWidth > 0
          && r.width >= 40 && r.width <= 220 && r.height >= 40 && r.height <= 220;
      });
      if (thumbs.length) {
        thumbs[0].click();
        return { status: 'CANDIDATE', count: thumbs.length };
      }
      const generate = [...m.querySelectorAll('button,div,span')]
        .find((x) => visible(x) && /AI生成封面/.test((x.innerText || '').trim()));
      const disabled = generate && (generate.disabled
        || generate.getAttribute('aria-disabled') === 'true'
        || /disabled/.test(String(generate.className || '')));
      if (generate && !disabled && !/生成中/.test(generate.innerText || '')) {
        generate.click();
        return { status: 'GENERATE_CLICKED' };
      }
      return { status: 'WAITING' };
    });
    if (state.status === 'CANDIDATE') { candidate = state; break; }
    if (state.status === 'GENERATE_CLICKED') generated = true;
    await sleep(generated ? 2000 : 1000);
  }
  if (!candidate) {
    console.log('SMART_COVER_CANDIDATE_TIMEOUT', want);
    await closeCoverModal(page);
    return false;
  }

  const settled = await settleCoverModal(page, want);
  if (!settled) {
    await closeCoverModal(page);
    return false;
  }
  await sleep(1500);
  const after = await readSlotCover(page, kind);
  const changed = !!after && (!before || before.src !== after.src);
  console.log((changed ? 'SMART_COVER_APPLIED ' : 'SMART_COVER_NOT_APPLIED ') + want
    + ' before=' + (before ? before.src.slice(-30) : 'null')
    + ' after=' + (after ? after.src.slice(-30) : 'null'));
  return changed;
}

/** 批量选择平台智能封面；单个槽位失败只告警，避免阻断人工核对流程。 */
async function selectSmartCovers(page) {
  const out = { v: await selectSmartCover(page, 'v'), h: await selectSmartCover(page, 'h') };
  if (!out.v) console.log('⚠️ SMART_COVER_VERTICAL_FAILED 竖封面未确认生效');
  if (!out.h) console.log('⚠️ SMART_COVER_HORIZONTAL_FAILED 横封面未确认生效');
  return out;
}


/**
 * 页面是否还有**可见**的封面弹窗。
 * 🔴 2026-10-10 修正：实际弹窗 class 是 `[class*="modal"]`（modal-ExKlcK / dy-creator-content-modal），
 *   旧实现找 `[class*="semi-modal-body"]` → **恒为 false** → 循环第一轮就判"已关" →
 *   从不点确认键、直接报 COVER_SAVED（封面其实没存）。这就是 ep012 假阳性成功的来源。
 */
function coverModalOpen(page) {
  return page.evaluate(() => [...document.querySelectorAll('[class*="modal"]')]
    .some((m) => m.offsetParent && /封面/.test(m.innerText || '')));
}

/**
 * 点掉封面弹窗的确认层，直到没有可见封面弹窗。
 * 确认键**限定在封面弹窗内**找（完成/保存/确定），且**等它 enabled 再点**——上传后平台要处理图片，
 * 横封面的「完成」实测会长时间 disabled。最多 8 轮，防死循环。
 */
async function settleCoverModal(page, want) {
  for (let i = 0; i < 8; i++) {
    await sleep(2000);
    if (!(await coverModalOpen(page))) { console.log('COVER_MODAL_CLOSED ' + want); return true; }
    const clicked = await page.evaluate(() => {
      const inModal = [...document.querySelectorAll('[class*="modal"]')]
        .find((m) => m.offsetParent && /封面/.test(m.innerText || ''));
      for (const root of (inModal ? [inModal] : [document])) {
        const btn = [...root.querySelectorAll('button')]
          .find((x) => x.offsetParent && !x.disabled && /^(完成|保存|确定)$/.test((x.innerText || '').trim()));
        if (btn) { const t = (btn.innerText || '').trim(); btn.click(); return t; }
      }
      return null;
    });
    if (clicked) { console.log(`  COVER_CONFIRM ${want} ← ${clicked}`); await sleep(2500); }
  }
  const open = await coverModalOpen(page);
  console.log((open ? 'COVER_MODAL_STILL_OPEN ' : 'COVER_MODAL_CLOSED ') + want);
  return !open;
}

/** 智能封面失败时收起编辑器，避免遮住后续封面或声明操作。 */
async function closeCoverModal(page) {
  if (!(await coverModalOpen(page))) return;
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(700);
}

/** 一次传竖+横两张(横版可选)。返回 { v, h }。任一失败都出声（封面静默失败 = 发布后回落到视频帧） */
async function uploadCovers(page, vertPath, horizPath) {
  const out = { v: false, h: false };
  if (vertPath) out.v = await uploadCover(page, vertPath, 'v');
  if (horizPath) out.h = await uploadCover(page, horizPath, 'h');
  if (!out.v && vertPath) console.log('⚠️ COVER_VERTICAL_FAILED 竖封面上传未生效 —— 发布后平台会用视频帧当封面，发布前务必人工核对');
  if (!out.h && horizPath) console.log('⚠️ COVER_HORIZONTAL_FAILED 横封面上传未生效（横版平台常不支持自定义上传，非阻塞）');
  return out;
}

module.exports = {
  selectCollection, setSchedule, uploadCover, uploadCovers,
  selectSmartCover, selectSmartCovers, isUploadPage, existingWorkIid,
};
