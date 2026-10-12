/**
 * 定位「表单到底住在哪个文档」：顶层文档 vs 各个 iframe。
 * node probe_where.cjs
 */
const { connect, evalMain, clickByBox, navigate, resetTab, hit, sleep } = require('./lib/rawcdp.cjs');
const { PORT } = require('./lib/config.cjs');
const PREFIX = process.argv[2] || '我过的是一种充满耻辱的生活';

const WHERE = `(function(){
  const probe = (d) => {
    const q = d.querySelector('.mark-tag-select');
    const cov = [...d.querySelectorAll('*')].filter(e => e.children.length === 0 && (e.innerText || '').trim() === '编辑' && e.getBoundingClientRect().width > 0)
      .map(e => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y) + '+' + Math.round(r.width) + 'x' + Math.round(r.height); });
    const dlg = [...d.querySelectorAll('[class*=edit-cover-dialog-container]')].map(e => { const r = e.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); });
    return { hasMark: !!q, markRect: q ? (r => Math.round(r.x) + ',' + Math.round(r.y) + '+' + Math.round(r.width) + 'x' + Math.round(r.height))(q.getBoundingClientRect()) : null, edits: cov.slice(0, 4), dialogs: dlg.slice(0, 3) };
  };
  const out = { top: { url: location.href.slice(0, 70), vp: [innerWidth, innerHeight] } };
  try { out.top.probe = probe(document); } catch (e) { out.top.probe = 'EX ' + e.message; }
  out.frames = [...document.querySelectorAll('iframe')].map(f => {
    const r = f.getBoundingClientRect();
    let p = null; try { if (f.contentDocument) p = probe(f.contentDocument); } catch (e) { p = 'X'; }
    let u = null; try { u = f.contentDocument && f.contentDocument.location.href.slice(0, 64); } catch (e) {}
    return { url: u, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], probe: p };
  });
  return JSON.stringify(out, null, 1);
})()`;

(async () => {
  await resetTab(PORT);
  const cdp = await connect(PORT);
  await navigate(cdp, 'https://channels.weixin.qq.com/platform/post/list');
  let ready = false;
  for (let i = 0; i < 25; i++) {
    ready = await evalMain(cdp, `(function(){return [...document.querySelectorAll('iframe')].some(f=>{try{return f.contentDocument&&f.contentDocument.body.innerText.includes(${JSON.stringify(PREFIX)})}catch(e){return false}});})()`).catch(() => false);
    if (ready) break;
    await sleep(2000);
  }
  console.log('列表就绪', ready);
  const openFn = `(d)=>{const bs=[...d.querySelectorAll('a,button,div,span')].filter(e=>['修改并重新发表','修改描述和封面'].includes((e.innerText||'').trim()));let best=null;for(const btn of bs){let n=btn;for(let h=0;h<8&&n;h++){if((n.innerText||'').includes(${JSON.stringify(PREFIX)})){const L=(n.innerText||'').length;if(!best||L<best.L)best={el:btn,L};break;}n=n.parentElement;}}return best?best.el:null;}`;
  const r = await clickByBox(cdp, 'micro/content/post/list', openFn);
  console.log('1) 打开编辑', JSON.stringify(r.box || r.err));
  for (let i = 0; i < 30; i++) {
    const has = await evalMain(cdp, `(function(){const p=(d)=>!!d.querySelector('.mark-tag-select');if(p(document))return 'top';return [...document.querySelectorAll('iframe')].some(f=>{try{return f.contentDocument&&p(f.contentDocument)}catch(e){return false}})?'frame':'';})()`).catch(() => '');
    if (has) { console.log('表单在', has); break; }
    await sleep(2000);
  }
  await sleep(3000);
  console.log(await evalMain(cdp, WHERE));
  process.exit(0);
})().catch((e) => { console.error('EX', e.message); process.exit(1); });
