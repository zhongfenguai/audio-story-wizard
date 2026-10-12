const fs = require('node:fs');
const { connect, evalMain, resetTab } = require('channels-autopublish/lib/rawcdp.cjs');
const { PORT } = require('channels-autopublish/lib/config.cjs');
const E = `(function(){
  const out=[];
  for (const f of document.querySelectorAll('iframe')) {
    let d=null; try { d=f.contentDocument; } catch(e){}
    if (!d) { out.push({err:'no doc'}); continue; }
    const b=f.getBoundingClientRect();
    let dl=[]; try { dl=[...d.querySelectorAll('.edit-cover-dialog-container')].map(c=>{const q=c.getBoundingClientRect();return {w:Math.round(q.width),h:Math.round(q.height),disp:d.getComputedStyle(c).display,imgIn:[...c.querySelectorAll('img')].map(x=>x.naturalWidth+'x'+x.naturalHeight).slice(0,3),btns:[...c.querySelectorAll('button,a,span,div')].filter(e=>['确定','取消'].includes((e.innerText||'').trim())&&e.children.length===0&&e.offsetParent).map(e=>{const p=e.getBoundingClientRect();return (e.innerText||'').trim()+'@'+Math.round(p.x)+','+Math.round(p.y)+'+'+Math.round(p.width)+'x'+Math.round(p.height);});};}); } catch(e){}
    out.push({url:(d.location.href||'').slice(0,58), rect:[Math.round(b.x),Math.round(b.y),Math.round(b.width),Math.round(b.height)], mark:!!d.querySelector('.mark-tag-select'), coverBtns:[...d.querySelectorAll('button,a,span,div')].filter(e=>(e.innerText||'').trim()==='编辑'&&e.offsetParent).length, dialogs:dl});
  }
  return JSON.stringify(out,null,1);
})()`;
(async () => {
  await resetTab(PORT);
  const cdp = await connect(PORT);
  console.log('URL', await evalMain(cdp, 'location.href'));
  console.log(await evalMain(cdp, E));
  const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('/tmp/ch_after.png', Buffer.from(s.data, 'base64'));
  process.exit(0);
})().catch((e) => { console.error('EX', e.message); process.exit(1); });
