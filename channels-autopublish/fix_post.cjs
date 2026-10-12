/**
 * 视频号「补声明 / 改定时」——全程**裸 CDP + 可信鼠标点击**（lib/rawcdp.cjs）。
 * 治的是：合成点击改得动显示、改不动 Vue 模型（puppeteer 那套在这两个控件上失败过）。
 *
 *   node fix_post.cjs --prefix "福贵输光了家产" --when "2026-10-12 12:30" [--no-submit]
 *
 * 流程：列表 → 可信点「修改并重新发表」→ 可信点开「视频标注」选「含AI生成内容」
 *      → （可选）可信点「定时」+ 选日期/时/分 → 回读 → 可信点「发表」→ 回列表核对。
 */
const { connect, evalMain, clickByBox, navigate, resetTab, sleep } = require("./lib/rawcdp.cjs");
const { PORT } = require('./lib/config.cjs');

/** 等微应用 iframe 真正挂上（src 属性永远停在 empty.html，只有内容文档 URL 是真的） */
async function waitFrame(cdp, urlPart, timeoutMs = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await evalMain(cdp, `(function(){return [...document.querySelectorAll('iframe')].some(f=>f.contentDocument&&(f.contentDocument.location.href||'').includes(${JSON.stringify(urlPart)}));})()`).catch(() => false);
    if (ok) return true;
    await sleep(1500);
  }
  return false;
}

function argOf(n) { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; }
const PREFIX = argOf('--prefix');
const WHEN = argOf('--when');
const COVER = argOf('--cover');
const NOSUBMIT = process.argv.includes('--no-submit');
if (!PREFIX) { console.error('PREFIX_REQUIRED'); process.exit(2); }
if (COVER && !require('node:fs').existsSync(COVER)) { console.error('COVER_MISSING ' + COVER); process.exit(2); }

const LIST_FRAME = 'micro/content/post/list';
const FORM_FRAME = 'micro/content/post/create';
const LIST_URL = 'https://channels.weixin.qq.com/platform/post/list';

/** 主文档里按**内容 URL** 找那个 iframe（src 属性停在 empty.html，不可用） */
const FIND_FORM = `(function(){const A=function(e){const r=e.getBoundingClientRect();return r.width*r.height;};return [...document.querySelectorAll('iframe')].filter(function(x){try{return x.contentDocument&&(x.contentDocument.location.href||'').includes('micro/content/post/create');}catch(e){return false;}}).sort(function(a,b){return A(b)-A(a);})[0];})()`;

/** iframe 里按文本找叶子元素（祖先限定含 prefix 时用 itemFn） */
const fnBtnByText = (text) => `(d)=>{const l=[...d.querySelectorAll('a,button,div,span')].filter(e=>(e.innerText||'').trim()===${JSON.stringify(text)} && e.getBoundingClientRect().width>0); return l.find(e=>e.children.length===0)||l[0]||null;}`;

async function waitForForm(cdp) {
  if (!(await waitFrame(cdp, 'micro/content/post/create'))) return false;
  for (let i = 0; i < 25; i++) {
    const ok = await evalMain(cdp, `(function(){const f=${FIND_FORM};return !!(f&&f.contentDocument&&f.contentDocument.querySelector('.mark-tag-select'));})()`);
    if (ok) return true;
    await sleep(1000);
  }
  return false;
}

async function readForm(cdp) {
  const e = `(function(){
    const f=${FIND_FORM}; const d=f&&f.contentDocument; if(!d) return JSON.stringify({err:'NO_FORM'});
    const ed=d.querySelector('.input-editor');
    const ti=[...d.querySelectorAll('input')].find(i=>(i.placeholder||'').includes('短标题'));
    const mk=d.querySelector('.mark-tag-select .select-display');
    const di=[...d.querySelectorAll('input')].find(i=>(i.placeholder||'').includes('请选择发表时间'));
    return JSON.stringify({ descLen: ed?(ed.textContent||'').length:0, shortTitle: ti?ti.value:null, markTag: mk?(mk.innerText||'').trim():null, schedule: di?di.value:null, place: (d.querySelector('.location-name')||{}).innerText||null });
  })()`;
  return JSON.parse(await evalMain(cdp, e));
}

(async () => {
  if (process.argv.includes('--reset')) { await resetTab(PORT); console.log('0) 标签页已重置'); }
  const cdp = await connect(PORT);
  console.log('CDP 已连（裸协议，无 Network.enable）');
  if (COVER) await cdp.send('DOM.enable').catch(() => {});

  // 1. 列表
  await navigate(cdp, LIST_URL);
  if (!(await waitFrame(cdp, 'micro/content/post/list'))) { console.log('LIST_FRAME_TIMEOUT'); cdp.close(); process.exit(1); }
  // 等这条作品真的渲染出来（列表项是异步拉的，iframe 挂上时常常还是空的）
  let seen = false;
  for (let i = 0; i < 25; i++) {
    seen = await evalMain(cdp, `(function(){const A=function(e){const r=e.getBoundingClientRect();return r.width*r.height;};const f=[...document.querySelectorAll('iframe')].filter(function(x){try{return x.contentDocument&&(x.contentDocument.location.href||'').includes('micro/content/post/list');}catch(e){return false;}}).sort(function(a,b){return A(b)-A(a);})[0];return !!(f&&f.contentDocument.body.innerText.includes(${JSON.stringify(PREFIX)}));})()`).catch(() => false);
    if (seen) break;
    await sleep(1500);
  }
  if (!seen) { console.log('LIST_ITEM_TIMEOUT'); cdp.close(); process.exit(1); }
  await sleep(1500);
  const openFn = `(d)=>{const bs=[...d.querySelectorAll('a,button,div,span')].filter(e=>['修改并重新发表','修改描述和封面'].includes((e.innerText||'').trim()));let best=null;for(const btn of bs){let n=btn;for(let h=0;h<8&&n;h++){if((n.innerText||'').includes(${JSON.stringify(PREFIX)})){const L=(n.innerText||'').length;if(!best||L<best.L)best={el:btn,L};break;}n=n.parentElement;}}return best?best.el:null;}`;
  const r1 = await clickByBox(cdp, LIST_FRAME, openFn);
  console.log('1) 打开编辑页', JSON.stringify(r1));
  if (!r1.ok) { cdp.close(); process.exit(1); }
  if (!(await waitForForm(cdp))) { console.log('FORM_TIMEOUT'); cdp.close(); process.exit(1); }

  // 2. 视频标注 = 含AI生成内容
  const r2 = await clickByBox(cdp, FORM_FRAME, `(d)=>d.querySelector('.mark-tag-select .select-display')`);
  console.log('2) 点开视频标注', JSON.stringify(r2.box || r2.err));
  await sleep(1200);
  const r3 = await clickByBox(cdp, FORM_FRAME, `(d)=>{const o=[...d.querySelectorAll('.mark-tag-options div,.mark-tag-options span')].filter(e=>(e.innerText||'').trim()==='含AI生成内容');return o.find(e=>e.children.length===0)||o[0]||null;}`);
  console.log('3) 选「含AI生成内容」', JSON.stringify(r3.box || r3.err));
  await sleep(1200);

  // 3. 定时（可选）
  if (WHEN) {
    const [dp, tp] = WHEN.split(' ');
    const [Y, M, D] = dp.split('-').map(Number);
    const [HH, MM] = tp.split(':');
    let r = await clickByBox(cdp, FORM_FRAME, fnBtnByText('定时'));
    console.log('4) 点「定时」', JSON.stringify(r.box || r.err));
    await sleep(1500);
    r = await clickByBox(cdp, FORM_FRAME, `(d)=>{const i=[...d.querySelectorAll('input')].find(x=>(x.placeholder||'').includes('请选择发表时间'));return i?i.closest('.weui-desktop-picker__date'):null;}`);
    console.log('5) 开日期面板', JSON.stringify(r.box || r.err));
    await sleep(1200);
    // 翻月
    for (let i = 0; i < 20; i++) {
      const hd = await evalMain(cdp, `(function(){const f=${FIND_FORM};const d=f&&f.contentDocument;if(!d)return "[]";const l=[...d.querySelectorAll('.weui-desktop-picker__panel__label')].map(e=>(e.innerText||'').trim());return JSON.stringify(l);})()`);
      const arr = JSON.parse(hd);
      const y = parseInt(arr[0]) || 0; const m = parseInt(arr[1]) || 0;
      if (y === Y && m === M) break;
      const next = (Y * 12 + M) > (y * 12 + m);
      await clickByBox(cdp, FORM_FRAME, `(d)=>d.querySelector(${JSON.stringify(next ? '.weui-desktop-btn__icon__right' : '.weui-desktop-btn__icon__left')})`);
      await sleep(600);
    }
    r = await clickByBox(cdp, FORM_FRAME, `(d)=>{const a=[...d.querySelectorAll('.weui-desktop-picker__table a')].find(e=>(e.innerText||'').trim()===${String(D)} && !e.className.includes('faded') && !e.className.includes('disabled'));return a||null;}`);
    console.log('6) 选日', JSON.stringify(r.box || r.err));
    await sleep(1000);
    r = await clickByBox(cdp, FORM_FRAME, `(d)=>{const i=[...d.querySelectorAll('input')].find(x=>(x.placeholder||'').includes('请选择时间'));return i?i.closest('.weui-desktop-picker__dt'):null;}`);
    console.log('7) 开时间面板', JSON.stringify(r.box || r.err));
    await sleep(1200);
    r = await clickByBox(cdp, FORM_FRAME, `(d)=>{const ol=d.querySelector('.weui-desktop-picker__time__hour');return ol?[...ol.querySelectorAll('li')].find(e=>(e.innerText||'').trim()===${JSON.stringify(HH)}):null;}`);
    console.log('8) 选时', JSON.stringify(r.box || r.err));
    await sleep(800);
    r = await clickByBox(cdp, FORM_FRAME, `(d)=>{const ol=d.querySelector('[class*=picker__time__min]');return ol?[...ol.querySelectorAll('li')].find(e=>(e.innerText||'').trim()===${JSON.stringify(MM)}):null;}`);
    console.log('9) 选分', JSON.stringify(r.box || r.err));
    await sleep(1000);
    await clickByBox(cdp, FORM_FRAME, `(d)=>d.querySelector('.input-editor')`);
    await sleep(800);
  }

  // 3.2 封面：编辑弹窗 → 直接给图片 input 塞文件 → 确定
  if (COVER) {
    const rc = await clickByBox(cdp, FORM_FRAME, `(d)=>{const l=[...d.querySelectorAll('*')].filter(e=>(e.innerText||'').trim()==='编辑'&&e.getBoundingClientRect().width>0);return l.find(e=>{let n=e;for(let h=0;h<7&&n;h++){if(/封面/.test(n.innerText||''))return true;n=n.parentElement;}return false;})||l[0]||null;}`);
    console.log('C1) 开封面编辑', JSON.stringify(rc.box || rc.err));
    await sleep(2000);
    const h = await cdp.send('Runtime.evaluate', { expression: `(function(){const f=${FIND_FORM};const c=(f&&f.contentDocument.querySelector('.edit-cover-dialog-container'))||document;const i=[...c.querySelectorAll('input[type=file]')].find(x=>/image/.test(x.accept||''));return i||null;})()`, objectGroup: 'cover' });
    if (!h.result || h.result.subtype !== 'node') { console.log('C2) NO_IMAGE_INPUT', JSON.stringify(h.result || {}).slice(0, 120)); }
    else {
      // ⚠️ 别走 DOM.requestNode：这里它会返回 nodeId=0 再报 Could not find node with given id
      await cdp.send('DOM.setFileInputFiles', { files: [COVER], objectId: h.result.objectId });
      console.log('C2) 塞图 OK');
      await sleep(1500);
      await evalMain(cdp, `(function(){const f=${FIND_FORM};const d=f.contentDocument;const c=d.querySelector('.edit-cover-dialog-container');const i=[...c.querySelectorAll('input[type=file]')].find(x=>x.files&&x.files.length);if(i){i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));}return 1;})()`);
      await sleep(5000);
      const rr = await clickByBox(cdp, FORM_FRAME, `(d)=>{const c=d.querySelector('.edit-cover-dialog-container');if(!c)return null;let n=c;for(let h=0;h<8&&n;h++){n=n.parentElement;if(!n)break;const b=[...n.querySelectorAll('.weui-desktop-btn_primary')].find(e=>e.offsetParent&&/^(确定|完成|保存|确认)$/.test((e.innerText||'').trim()));if(b)return b;}return null;}`);
      console.log('C3) 点确定', JSON.stringify(rr.box || rr.err));
      await sleep(2500);
    }
    console.log('C4) 弹窗还在吗', JSON.stringify(await evalMain(cdp, `(function(){const f=${FIND_FORM};const d=f&&f.contentDocument;const c=d&&d.querySelector('.edit-cover-dialog-container');return c?{open:d.getComputedStyle(c).display!=='none'&&c.getBoundingClientRect().width>0,txt:(c.innerText||'').replace(/\\s+/g,' ').slice(0,80),imgs:[...c.querySelectorAll('img')].slice(0,3).map(x=>x.naturalWidth+'x'+x.naturalHeight)}:{gone:true};})()`)));
    // C5) 表单里的封面预览现在显示的是哪张（塞图前后 data: 前缀不同即可判断）
    console.log('C5) 封面预览', JSON.stringify(await evalMain(cdp, `(function(){const f=${FIND_FORM};const d=f&&f.contentDocument;const w=[...d.querySelectorAll('*')].find(e=>/封面预览/.test(e.innerText||'')&&e.getBoundingClientRect().width>0&&e.querySelectorAll('*').length<60);if(!w)return{err:'NO_PREVIEW_NODE'};return {imgs:[...w.querySelectorAll('img')].map(x=>({s:(x.currentSrc||x.src||'').slice(0,26),r:x.naturalWidth+'x'+x.naturalHeight})),canvas:[...w.querySelectorAll('canvas')].length,videos:[...w.querySelectorAll('video')].length};})()`)));
  }

  // 3.5 去掉定位（默认继承账号所在城市，对外可见）
  if (process.argv.includes('--nolocation')) {
    const rl0 = await clickByBox(cdp, FORM_FRAME, `(d)=>d.querySelector('.position-display')`);
    console.log('4a) 开位置面板', JSON.stringify(rl0.box || rl0.err));
    await sleep(1500);
    const rl1 = await clickByBox(cdp, FORM_FRAME, `(d)=>{const l=[...d.querySelectorAll('*')].filter(e=>(e.innerText||'').trim()==='不显示位置' && e.getBoundingClientRect().width>0);return l.find(e=>e.children.length===0)||l[0]||null;}`);
    console.log('4b) 选「不显示位置」', JSON.stringify(rl1.box || rl1.err));
    await sleep(1200);
  }

  const mid = await readForm(cdp);
  console.log('回读（提交前）', JSON.stringify(mid));
  if (NOSUBMIT) { console.log('NO_SUBMIT 已停在提交前'); cdp.close(); process.exit(0); }

  // 4. 发表
  const r4 = await clickByBox(cdp, FORM_FRAME, fnBtnByText('发表'));
  console.log('10) 点「发表」', JSON.stringify(r4.box || r4.err));
  let landed = false;
  for (let i = 0; i < 25; i++) { await sleep(2000); if (/post\/list/.test(await evalMain(cdp, 'location.href'))) { landed = true; break; } }
  console.log('11) 回到列表', landed);

  // 5. 在作品上核对（重新打开这条读回）
  let r5 = { err: 'NO_TRY' };
  for (let i = 0; i < 20 && !r5.ok; i++) {
    await sleep(2000);
    r5 = await clickByBox(cdp, LIST_FRAME, openFn);
  }
  if (r5.ok && await waitForForm(cdp)) {
    const after = await readForm(cdp);
    console.log('12) 作品上回读', JSON.stringify(after));
    const markOk = after.markTag === '含AI生成内容';
    const timeOk = !WHEN || after.schedule === WHEN;
    // 判定只看定时：视频标注在编辑页**不回显**（存没存上未证实，见 README/记忆），
    // 拿它当失败会把每条都误判成重试。
    console.log('TIME_VERIFY', timeOk ? 'OK' : 'FAILED', '| markEcho', markOk);
    cdp.close();
    process.exit(timeOk ? 0 : 9);
  } else console.log('12) 无法重开该作品核对');
  cdp.close();
  process.exit(0);
})().catch((e) => { console.error('FIX_FAILED', e.message); process.exit(1); });
