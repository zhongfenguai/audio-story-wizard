const fs = require('node:fs');
const { connect, evalMain, clickByBox, navigate, sleep } = require('channels-autopublish/lib/rawcdp.cjs');
const { PORT } = require('channels-autopublish/lib/config.cjs');
const PREFIX = process.argv[2] || '我过的是一种充满耻辱的生活';

const ALL = `(function(){
  const out = [];
  for (const f of document.querySelectorAll('iframe')) {
    let d = null; try { d = f.contentDocument; } catch (e) { continue; }
    if (!d) continue;
    let url = ''; try { url = d.location.href || ''; } catch (e) {}
    const b = f.getBoundingClientRect();
    const st = window.getComputedStyle(f);
    out.push({ url: url.slice(0, 56), rect: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)], disp: st.display, vis: f.offsetParent !== null, hasMark: !!d.querySelector('.mark-tag-select'), dlg: [...d.querySelectorAll('[class*=edit-cover-dialog]')].map(c => { const q = c.getBoundingClientRect(); return Math.round(q.width) + 'x' + Math.round(q.height); }) });
  }
  return JSON.stringify(out, null, 1);
})()`;

(async () => {
  const cdp = await connect(PORT);
  await navigate(cdp, 'https://channels.weixin.qq.com/platform/post/list');
  for (let i = 0; i < 25; i++) {
    const found = await evalMain(cdp, `(function(){return [...document.querySelectorAll('iframe')].some(f=>{try{return f.contentDocument&&f.contentDocument.body.innerText.includes(${JSON.stringify(PREFIX)})}catch(e){return false}});})()`).catch(() => false);
    if (found) break;
    await sleep(2000);
  }
  const openFn = `(d)=>{const bs=[...d.querySelectorAll('a,button,div,span')].filter(e=>['修改并重新发表','修改描述和封面'].includes((e.innerText||'').trim()));let best=null;for(const btn of bs){let n=btn;for(let h=0;h<8&&n;h++){if((n.innerText||'').includes(${JSON.stringify(PREFIX)})){const L=(n.innerText||'').length;if(!best||L<best.L)best={el:btn,L};break;}n=n.parentElement;}}return best?best.el:null;}`;
  const r = await clickByBox(cdp, 'micro/content/post/list', openFn);
  console.log('open', JSON.stringify(r.box || r.err));
  await sleep(12000);
  console.log('URL', await evalMain(cdp, 'location.href'));
  console.log('VP', await evalMain(cdp, 'JSON.stringify([innerWidth,innerHeight])'));
  console.log(await evalMain(cdp, ALL));
  fs.writeFileSync('/tmp/ch_frames.jpg', Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 55 })).data, 'base64'));
  console.log('shot /tmp/ch_frames.jpg');
  process.exit(0);
})().catch((e) => { console.error('EX', e.message); process.exit(1); });
