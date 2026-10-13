const { evalMain, clickByBox, sleep, frameSrc } = require('./rawcdp.cjs');

const FORM_FRAME = 'micro/content/post/create';

function coverRatioOk(width, height) {
  return width > 0 && height > 0 && Math.abs(width / height - 0.75) <= 0.03;
}

/** 发表页封面预览的自然尺寸。读不到就是没换上，不能当成成功。 */
async function readCoverSize(cdp, formFrame = FORM_FRAME) {
  const FIND_FORM = frameSrc(formFrame);
  return evalMain(cdp, `(function(){
    const f=${FIND_FORM};
    const d=f&&f.contentDocument;
    if(!d) return { coverWidth: 0, coverHeight: 0, coverSrc: '' };
    const preview=[...d.querySelectorAll('*')].filter(e=>/封面预览/.test(e.innerText||'')&&e.getBoundingClientRect().width>0&&e.querySelector('img'))
      .sort((a,b)=>a.querySelectorAll('*').length-b.querySelectorAll('*').length)[0];
    const imgs=preview ? [...preview.querySelectorAll('img')] : [];
    const img=d.querySelector('.vertical-img-wrap > img,.cover-img-vertical')||imgs.find(x=>x.naturalWidth>0)||null;
    return { coverWidth: img ? img.naturalWidth : 0, coverHeight: img ? img.naturalHeight : 0, coverSrc: img ? img.currentSrc : '' };
  })()`);
}

/**
 * 在当前发表表单上传竖封面，确认后回读预览宽高比。
 */
async function setCover(cdp, imagePath, { formFrame = FORM_FRAME } = {}) {
  const FIND_FORM = frameSrc(formFrame);
  const before = await readCoverSize(cdp, formFrame);
  await cdp.send('DOM.enable').catch(() => {});
  await cdp.send('Runtime.enable').catch(() => {});
  for(let attempt=0;attempt<30;attempt++){
    const ready=await evalMain(cdp,`(() => {const f=${FIND_FORM};const d=f&&f.contentDocument;return !!d&&[...d.querySelectorAll('*')].some(e=>e.innerText?.trim()==='编辑'&&e.getBoundingClientRect().width>0);})()`);
    if(ready)break;
    await sleep(500);
  }
  const opened = await clickByBox(cdp, formFrame, `(d)=>{
    const l=[...d.querySelectorAll('*')].filter(e=>(e.innerText||'').trim()==='编辑'&&e.getBoundingClientRect().width>0)
      .sort((a,b)=>a.querySelectorAll('*').length-b.querySelectorAll('*').length);
    return l.find(e=>{let n=e;for(let h=0;h<7&&n;h++){if(/封面/.test(n.innerText||''))return true;n=n.parentElement;}return false;})||l[0]||null;
  }`);
  if (opened.err) return { ok: false, reason: 'COVER_ENTRY_NOT_FOUND', detail: opened };
  // 自动抽帧失败时编辑区域可能屏蔽鼠标，静态封面仍可走组件的上传编辑入口。
  await evalMain(cdp,`(() => {
    const f=${FIND_FORM};const d=f&&f.contentDocument;
    const entry=d&&[...d.querySelectorAll('.edit-btn')].find(e=>e.innerText.trim()==='编辑'&&e.getBoundingClientRect().width>0);
    if(!entry||getComputedStyle(entry).pointerEvents!=='none')return;
    const owner=d.querySelector('.edit-cover-dialog-container')?.__vue__?.$parent;
    if(owner&&owner.$props.disabled!==true&&typeof owner.openEditDialog==='function')owner.openEditDialog(false);
  })()`);
  let visible = false;
  for(let attempt=0;attempt<30;attempt++){
    visible=await evalMain(cdp,`(() => {const f=${FIND_FORM};const d=f&&f.contentDocument;return !!d&&[...d.querySelectorAll('.edit-cover-dialog-container .weui-desktop-dialog__wrp,.edit-cover-dialog-container')].some(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0);})()`);
    if(visible)break;
    await sleep(500);
  }
  if(!visible)return {ok:false,reason:'COVER_DIALOG_NOT_OPEN',opened};
  const handle = await cdp.send('Runtime.evaluate', {
    expression: `(function(){const f=${FIND_FORM};const c=(f&&f.contentDocument.querySelector('.edit-cover-dialog-container'))||document;const i=[...c.querySelectorAll('input[type=file]')].find(x=>/image/.test(x.accept||''));return i||null;})()`,
    objectGroup: 'cover',
  });
  if (!handle.result || handle.result.subtype !== 'node') {
    return { ok: false, reason: 'COVER_INPUT_NOT_FOUND' };
  }
  await cdp.send('DOM.setFileInputFiles', { files: [imagePath], objectId: handle.result.objectId });
  await sleep(5000);
  // 定时作品会异步刷新视频帧；上传后以已裁好的自定义画布重新选图，避免预览被旧帧覆盖。
  await evalMain(cdp,`(() => {
    const f=${FIND_FORM};const d=f&&f.contentDocument;const editor=d?.querySelector('.edit-cover-dialog-container')?.__vue__;
    if(editor?.customCover&&typeof editor.handleCustomCoverChange==='function')editor.handleCustomCoverChange(editor.customCover);
  })()`);
  await sleep(1200);
  // 图片裁剪与封面保存是两层确认，逐层收起后才核对表单中的最终封面。
  let confirmed={ok:false,err:'NO_CONFIRM'};
  for(let attempt=0;attempt<6;attempt++){
    const closed=await evalMain(cdp,`(() => {
      const f=${FIND_FORM};const d=f&&f.contentDocument;const c=d&&d.querySelector('.edit-cover-dialog-container');
      if(!c)return false;
      const dialogs=[...c.querySelectorAll('.weui-desktop-dialog__wrp')];
      return dialogs.length ? dialogs.every(e=>e.getBoundingClientRect().width===0) : c.getBoundingClientRect().width===0;
    })()`);
    if(closed){confirmed={ok:true};break;}
    await evalMain(cdp,`(() => {
      const f=${FIND_FORM};const d=f&&f.contentDocument;const editor=d?.querySelector('.edit-cover-dialog-container')?.__vue__;
      if(editor?.customCover&&editor.currentCoverImageUrl!==editor.customCoverPreviewUrl&&typeof editor.handleCustomCoverChange==='function')editor.handleCustomCoverChange(editor.customCover);
    })()`);
    await sleep(500);
    const action=await clickByBox(cdp,formFrame,`(d) => {
      const c=d.querySelector('.edit-cover-dialog-container');
      if(!c)return null;
      const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
      let root=c;
      for(let h=0;h<8&&root;h++,root=root.parentElement){
        const buttons=[...root.querySelectorAll('.weui-desktop-btn_primary')].filter(e=>visible(e)&&!e.disabled&&!/disabled/.test(e.className)&&/^(确定|完成|保存|确认)$/.test(e.innerText.trim()));
        const button=buttons.find(e=>e.innerText.trim()==='确定')||buttons[0];
        if(button)return button;
      }
      return null;
    }`);
    if(action.err){if(confirmed.ok)break;confirmed=action;break;}
    confirmed=action;
    await sleep(2500);
  }
  await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'cover' }).catch(() => {});
  await sleep(2500);
  let size;
  const until = Date.now() + 15000;
  do {
    size = await readCoverSize(cdp, formFrame);
    if (size.coverSrc && size.coverSrc !== before.coverSrc && coverRatioOk(size.coverWidth, size.coverHeight)) break;
    await sleep(500);
  } while (!confirmed.err && Date.now() < until);
  // 原封面也可能是 3:4；只看比例会把上传未生效当成成功。
  const changed = !!size.coverSrc && size.coverSrc !== before.coverSrc;
  return {
    ok: !confirmed.err && changed && coverRatioOk(size.coverWidth, size.coverHeight),
    reason: confirmed.err ? 'COVER_CONFIRM_FAILED' : (!changed ? 'COVER_UNCHANGED' : (coverRatioOk(size.coverWidth, size.coverHeight) ? '' : 'COVER_RATIO')),
    confirm: confirmed.box || confirmed.err || null,
    ...size,
  };
}

module.exports = { setCover, readCoverSize, coverRatioOk };
