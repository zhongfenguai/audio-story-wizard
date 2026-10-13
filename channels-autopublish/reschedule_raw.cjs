/** 已发表作品改定时：后台打开编辑页，可信设置并回读，--no-submit 停在提交前。 */
const { connect, evalMain, clickByBox, navigate, resetTab, sleep, frameSrc } = require('./lib/rawcdp.cjs');
const { setSchedule, scheduleParts } = require('./lib/schedule.cjs');
const { PORT, OUT } = require('./lib/config.cjs');
const fs = require('fs');
const path = require('path');

function argOf(n) { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; }
const PREFIX = argOf('--prefix');
const WHEN = argOf('--when');
const NOSUBMIT = process.argv.includes('--no-submit');
if (!PREFIX || !WHEN) { console.error('USAGE: --prefix "..." --when "YYYY-MM-DD HH:mm"'); process.exit(2); }

scheduleParts(WHEN);
const LIST_URL = 'https://channels.weixin.qq.com/platform/post/list';
const LIST_FRAME = 'micro/content/post/list';
const FORM_FRAME = 'micro/content/post/create';
const FRAME = frameSrc(LIST_FRAME);
const FORM = frameSrc(FORM_FRAME);
const FIND_FORM = `(function(){const f=${FORM};return !!(f&&f.contentDocument&&f.contentDocument.querySelector('.mark-tag-select'));})()`;

const STATE = `(() => {
  const frame = ${FORM}; const d = frame && frame.contentDocument;
  if (!d) throw new Error('NO_FORM');
  const input = [...d.querySelectorAll('input')].find(e => (e.placeholder || '').includes('请选择发表时间'));
  const mark = d.querySelector('.mark-tag-select .select-display');
  return { dateInput: input ? input.value : null, mark: mark ? (mark.innerText || '').trim() : null };
})()`;
const st = (cdp) => evalMain(cdp, STATE);

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await resetTab(PORT);
  const cdp = await connect(PORT);
  await sleep(800);
  await navigate(cdp, LIST_URL);
  let seen = false;
  for (let i = 0; i < 30; i++) {
    seen = await evalMain(cdp, `(function(){const f=${FRAME};return !!(f&&f.contentDocument&&f.contentDocument.body.innerText.includes(${JSON.stringify(PREFIX)}));})()`).catch(() => false);
    if (seen) break;
    await sleep(1500);
  }
  if (!seen) { console.error('LIST_ITEM_TIMEOUT'); process.exit(1); }
  console.log('列表就绪');

  const openFn = `(d)=>{const bs=[...d.querySelectorAll('a,button,div,span')].filter(e=>['修改并重新发表','修改描述和封面'].includes((e.innerText||'').trim()));let best=null;for(const btn of bs){let n=btn;for(let h=0;h<8&&n;h++){if((n.innerText||'').includes(${JSON.stringify(PREFIX)})){const L=(n.innerText||'').length;if(!best||L<best.L)best={el:btn,L};break;}n=n.parentElement;}}return best?best.el:null;}`;
  const r1 = await clickByBox(cdp, LIST_FRAME, openFn);
  if (!r1.ok) { console.error('OPEN_EDIT_FAILED', JSON.stringify(r1)); process.exit(1); }
  console.log('打开编辑页 OK');
  let formOk = false;
  for (let i = 0; i < 30; i++) { if (await evalMain(cdp, FIND_FORM)) { formOk = true; break; } await sleep(1500); }
  if (!formOk) { console.error('FORM_TIMEOUT'); process.exit(1); }

  // 1) 视频标注 = 含AI生成内容
  for (let a = 0; a < 4; a++) {
    const s = await st(cdp);
    if (s.mark === '含AI生成内容') break;
    await clickByBox(cdp, FORM_FRAME, `(d)=>d.querySelector('.mark-tag-select .select-display')`);
    await sleep(1100);
    await clickByBox(cdp, FORM_FRAME, `(d)=>{const o=[...d.querySelectorAll('.mark-tag-options div,.mark-tag-options span')].filter(e=>(e.innerText||'').trim()==='含AI生成内容');return o.find(e=>e.children.length===0)||o[0]||null;}`);
    await sleep(1100);
  }
  console.log('标注回读', (await st(cdp)).mark);

  const schedule = await setSchedule(cdp, WHEN);
  console.log('SCHEDULE', JSON.stringify(schedule));
  const s = await st(cdp);
  console.log('提交前回读', JSON.stringify(s));
  if (!schedule.ok || s.dateInput !== WHEN) { console.error('VERIFY_MISMATCH 回读与目标不符，拒绝提交'); process.exit(4); }
  if (s.mark !== '含AI生成内容') { console.error('MARK_MISSING 标注没选上，拒绝提交'); process.exit(4); }
  if (NOSUBMIT) { console.log('NO_SUBMIT 已停在提交前'); process.exit(0); }

  // 8) 发表
  const r4 = await clickByBox(cdp, FORM_FRAME, `(d)=>{const l=[...d.querySelectorAll('a,button,div,span')].filter(e=>(e.innerText||'').trim()==='发表'&&e.getBoundingClientRect().width>0);return l.find(e=>e.children.length===0)||l[0]||null;}`);
  if (!r4.ok) throw new Error('SUBMIT_CLICK_FAILED ' + JSON.stringify(r4));
  console.log('点「发表」', JSON.stringify(r4.box || r4.err));
  let landed = false;
  for (let i = 0; i < 25; i++) { await sleep(2000); if (/post\/list/.test(await evalMain(cdp, 'location.href'))) { landed = true; break; } }
  console.log('回到列表', landed);
  cdp.close();
  process.exit(landed ? 0 : 5);
})().catch((e) => { console.error('RESCHEDULE_FAILED', e.message); process.exit(1); });
