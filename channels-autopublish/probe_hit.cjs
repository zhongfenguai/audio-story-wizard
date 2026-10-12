/**
 * 命中测试：封面「编辑」这个坐标上，主文档认为是谁、钻进去又是谁。
 * node probe_hit.cjs
 */
const { connect, evalMain, box, click, sleep } = require('./lib/rawcdp.cjs');
const { PORT } = require('./lib/config.cjs');
const FIND = `(function(){const A=e=>{const r=e.getBoundingClientRect();return r.width*r.height;};return [...document.querySelectorAll('iframe')].filter(x=>{try{return x.contentDocument&&(x.contentDocument.location.href||'').includes('post/create')}catch(e){return false}})[0];})()`;

(async () => {
  const cdp = await connect(PORT);
  console.log('URL', await evalMain(cdp, 'location.href'));
  const b = await box(cdp, 'post/create', `(d)=>{const l=[...d.querySelectorAll('*')].filter(e=>e.children.length===0&&(e.innerText||'').trim()==='编辑'&&e.getBoundingClientRect().width>0);return l[0]||null;}`);
  console.log('box', JSON.stringify(b));
  if (b.err) process.exit(1);
  console.log('hit(before)', JSON.stringify(await require('./lib/rawcdp.cjs').hit(cdp, b.x, b.y), null, 1));
  await click(cdp, b.x, b.y);
  await sleep(2500);
  console.log('dialog', await evalMain(cdp, `(function(){const f=${FIND};const d=f&&f.contentDocument;if(!d)return 'NO_DOC';return JSON.stringify([...d.querySelectorAll('[class*=edit-cover-dialog-container]')].map(e=>{const r=e.getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height)+'|'+(e.innerText||'').replace(/\\s+/g,' ').slice(0,60);}));})()`));
  process.exit(0);
})().catch((e) => { console.error('EX', e.message); process.exit(1); });
