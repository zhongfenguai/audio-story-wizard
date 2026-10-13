const { evalMain, clickByBox, sleep, frameSrc } = require('./rawcdp.cjs');

const FORM_FRAME = 'micro/content/post/create';

async function readPlace(cdp) {
  return evalMain(cdp, `(function(){
    const f=${frameSrc(FORM_FRAME)};
    const d=f&&f.contentDocument;
    if(!d) return null;
    const p=d.querySelector('.position-display');
    return p ? (p.innerText||'').trim() : null;
  })()`);
}

/** 把当前位置改成「不显示位置」。已经是该值则不再点。 */
async function clearLocation(cdp) {
  let place = await readPlace(cdp);
  if (place === '不显示位置') return { ok: true, place, already: true };
  for (let attempt = 0; attempt < 4 && place !== '不显示位置'; attempt++) {
    const opened = await clickByBox(cdp, FORM_FRAME, `(d)=>d.querySelector('.position-display')`);
    if (opened.err) return { ok: false, place, reason: 'OPEN_POSITION_FAILED', detail: opened };
    await sleep(1500);
    const picked = await clickByBox(cdp, FORM_FRAME, `(d)=>{
      const l=[...d.querySelectorAll('*')].filter(e=>(e.innerText||'').trim()==='不显示位置'&&e.getBoundingClientRect().width>0);
      return l.find(e=>e.children.length===0)||l[0]||null;
    }`);
    if (picked.err) return { ok: false, place, reason: 'OPTION_NOT_FOUND', detail: picked };
    await sleep(1300);
    place = await readPlace(cdp);
  }
  return { ok: place === '不显示位置', place };
}

module.exports = { clearLocation, readPlace };
