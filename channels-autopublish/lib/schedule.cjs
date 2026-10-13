const { evalMain, clickByBox, frameSrc, sleep } = require('./rawcdp.cjs');

const FORM_FRAME = 'micro/content/post/create';
const FORM = frameSrc(FORM_FRAME);

/** 校验本地排期文本，拒绝无效日期和超出时分范围的值。 */
function scheduleParts(when) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(when || '');
  if (!match) throw new Error('SCHEDULE_FORMAT 需要 YYYY-MM-DD HH:mm');
  const [, year, month, day, hour, minute] = match;
  const date = new Date(Date.UTC(+year, +month - 1, +day));
  if (date.getUTCFullYear() !== +year || date.getUTCMonth() !== +month - 1
    || date.getUTCDate() !== +day || +hour > 23 || +minute > 59) {
    throw new Error('SCHEDULE_INVALID 无效日期或时间');
  }
  return { year: +year, month: +month, day: +day, hour, minute };
}

/** 在当前表单可信点击日期和时间，返回页面模型回读；不提交作品。 */
async function setSchedule(cdp, when) {
  const wanted = scheduleParts(when);
  const read = () => evalMain(cdp, `(() => {
    const frame = ${FORM}; const d = frame && frame.contentDocument;
    if (!d) throw new Error('NO_FORM');
    const panel = d.querySelector('.weui-desktop-picker__panel_day');
    const rect = panel && panel.getBoundingClientRect();
    const labels = [...d.querySelectorAll('.weui-desktop-picker__panel__label')].map(e => (e.innerText || '').trim());
    const input = [...d.querySelectorAll('input')].find(e => (e.placeholder || '').includes('请选择发表时间'));
    return { panelOpen: !!(rect && rect.width > 0 && rect.height > 0),
      year: parseInt(labels[0]) || 0, month: parseInt(labels[1]) || 0, value: input ? input.value : null };
  })()`);
  const press = async (selector, delay = 400) => {
    const result = await clickByBox(cdp, FORM_FRAME, selector);
    if (!result.ok) throw new Error('SCHEDULE_CLICK_FAILED ' + JSON.stringify(result));
    await sleep(delay);
  };

  await press(`d => {
    const labels = [...d.querySelectorAll('label,span,div')].filter(e => (e.innerText || '').trim() === '定时');
    return labels.find(e => e.tagName === 'SPAN') || labels[0];
  }`);
  let state = await read();
  for (let attempt = 0; !state.panelOpen && attempt < 4; attempt++) {
    await press(`d => {
      const input = [...d.querySelectorAll('input')].find(e => (e.placeholder || '').includes('请选择发表时间'));
      return input && (input.closest('.weui-desktop-picker__date') || input.parentElement);
    }`, 700);
    state = await read();
  }
  if (!state.panelOpen) throw new Error('DATE_PANEL_FAILED');

  for (let attempt = 0; attempt < 24 && (state.year !== wanted.year || state.month !== wanted.month); attempt++) {
    if (!state.year || !state.month) throw new Error('CALENDAR_MONTH_MISSING');
    const next = wanted.year * 12 + wanted.month > state.year * 12 + state.month;
    await press(`d => d.querySelector(${JSON.stringify(next ? '.weui-desktop-btn__icon__right' : '.weui-desktop-btn__icon__left')})`);
    state = await read();
  }
  if (state.year !== wanted.year || state.month !== wanted.month) throw new Error('CALENDAR_MONTH_MISMATCH');

  await press(`d => [...d.querySelectorAll('.weui-desktop-picker__table a')].find(e =>
    (e.innerText || '').trim() === ${JSON.stringify(String(wanted.day))}
    && !String(e.className).includes('faded') && !String(e.className).includes('disabled'))`);
  await press(`d => {
    const input = [...d.querySelectorAll('input')].find(e => (e.placeholder || '').includes('请选择时间'));
    return input && (input.closest('.weui-desktop-picker__dt') || input.parentElement);
  }`);
  await press(`d => {
    const list = d.querySelector('.weui-desktop-picker__time__hour');
    return list && [...list.querySelectorAll('li')].find(e => (e.innerText || '').trim() === ${JSON.stringify(wanted.hour)});
  }`);
  await press(`d => {
    const list = d.querySelector('[class*=picker__time__min]');
    return list && [...list.querySelectorAll('li')].find(e => (e.innerText || '').trim() === ${JSON.stringify(wanted.minute)});
  }`);
  await press(`d => d.querySelector('.input-editor')`);
  state = await read();
  return { ok: state.value === when, value: state.value, wanted: when };
}

module.exports = { setSchedule, scheduleParts };
