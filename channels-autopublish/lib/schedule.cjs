/**
 * 视频号「定时发表」——WeUI desktop 日期+时间选择器（2026-10-10 逆向，实测通过）。
 *
 * DOM 真身：
 *   日期：`.weui-desktop-picker__panel__label`（"2026年" "10月"）+ 翻页键
 *        `.weui-desktop-btn__icon__left/right`；日格 = `.weui-desktop-picker__table a`
 *        （class: disabled / current / selected / faded(他月)）
 *   时间：点时间输入 → `.weui-desktop-picker__time__hour` / `[class*=picker__time__min]`
 *        两个 <ol>，项是 <li>（"00".."23" / "00".."59"）
 *   回读：日期输入（placeholder「请选择发表时间」）的 value = "YYYY-MM-DD HH:mm"
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setSchedule(frame, when) {
  const [dp, tp] = when.split(' ');
  const [Y, M, D] = dp.split('-').map(Number);
  const [h, mi] = tp.split(':');

  // 1. 选「定时」
  await frame.evaluate(() => {
    const lab = [...document.querySelectorAll('label,span,div')].filter((e) => (e.innerText || '').trim() === '定时');
    if (lab.length) (lab.find((e) => e.tagName === 'SPAN') || lab[0]).click();
  });
  await sleep(1200);

  // 2. 开日期面板
  await frame.evaluate(() => {
    const di = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('请选择发表时间'));
    if (di) (di.closest('.weui-desktop-picker__date') || di.parentElement).click();
  });
  await sleep(900);

  // 3. 翻到目标月
  for (let i = 0; i < 24; i++) {
    const hd = await frame.evaluate(() => [...document.querySelectorAll('.weui-desktop-picker__panel__label')].map((e) => (e.innerText || '').trim()));
    const y = parseInt(hd[0]) || 0;
    const m = parseInt(hd[1]) || 0;
    if (y === Y && m === M) break;
    const next = (Y * 12 + M) > (y * 12 + m);
    await frame.evaluate((nx) => {
      const b = document.querySelector(nx ? '.weui-desktop-btn__icon__right' : '.weui-desktop-btn__icon__left');
      if (b) b.click();
    }, next);
    await sleep(500);
  }

  // 4. 点目标日（跳过 faded/disabled）
  const dayRes = await frame.evaluate((d) => {
    const a = [...document.querySelectorAll('.weui-desktop-picker__table a')]
      .find((e) => (e.innerText || '').trim() === String(d) && !e.className.includes('faded') && !e.className.includes('disabled'));
    if (!a) return 'DAY_NOT_FOUND';
    a.click();
    return 'DAY_CLICKED';
  }, D);
  await sleep(800);

  // 5. 时间：小时 + 分钟
  await frame.evaluate(() => {
    const ti = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('请选择时间'));
    if (ti) (ti.closest('.weui-desktop-picker__dt') || ti.parentElement).click();
  });
  await sleep(800);
  const hourRes = await frame.evaluate((hh) => {
    const ol = document.querySelector('.weui-desktop-picker__time__hour');
    if (!ol) return 'NO_HOUR';
    const li = [...ol.querySelectorAll('li')].find((e) => (e.innerText || '').trim() === hh);
    if (!li) return 'HOUR_NOT_FOUND';
    li.click();
    return 'HOUR_CLICKED';
  }, h);
  await sleep(500);
  const minRes = await frame.evaluate((mm) => {
    const ol = document.querySelector('[class*=picker__time__min]');
    if (!ol) return 'NO_MIN';
    const li = [...ol.querySelectorAll('li')].find((e) => (e.innerText || '').trim() === mm);
    if (!li) return 'MIN_NOT_FOUND';
    li.click();
    return 'MIN_CLICKED';
  }, mi);
  await sleep(900);

  // 6. 🔴 关键一步：强迫两个 input 带上值并派发 input/change —— 驱动 Vue 的表单模型。
  //    只点 <li> 时，选择器内部状态和显示值都对（__selected=12:30、input.value=12:30），
  //    但**表单模型不跟**，提交上去仍是默认的 01:00（2026-10-21 实测，11 集里 9 集中招）。
  const forced = await frame.evaluate((d, t) => {
    const di = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('请选择发表时间'));
    const ti = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('请选择时间'));
    const set = (el, v) => {
      if (!el) return false;
      el.readOnly = false;
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    const a = set(di, d + ' ' + t);
    const c = set(ti, t);
    const ed = document.querySelector('.input-editor');
    if (ed) ed.click(); // 关掉浮层
    return { date: a, time: c };
  }, dp, tp);
  await sleep(700);

  // 7. 回读
  const read = async () => frame.evaluate(() => {
    const di = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('请选择发表时间'));
    return di ? di.value : null;
  });
  let value = await read();
  if (value !== when) { await sleep(900); value = await read(); }

  return { ok: value === when, dayRes, hourRes, minRes, forced, value, want: when };
}

module.exports = { setSchedule };
