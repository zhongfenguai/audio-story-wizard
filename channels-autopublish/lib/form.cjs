const { evalMain, frameSrc } = require('./rawcdp.cjs');
const { coverRatioOk } = require('./cover.cjs');

/** 回读当前可见发布表单，保留完整描述、上传状态和提交按钮状态。 */
async function readForm(cdp) {
  return evalMain(cdp, String.raw`(() => {
    const frame = ${frameSrc('micro/content/post/create')};
    const d = frame && frame.contentDocument;
    if (!d) throw new Error('NO_FORM');
    const editor = d.querySelector('.input-editor');
    const title = [...d.querySelectorAll('input')].find(e => (e.placeholder || '').includes('短标题'));
    const date = [...d.querySelectorAll('input')].find(e => (e.placeholder || '').includes('请选择发表时间'));
    const mark = d.querySelector('.mark-tag-select .select-display');
    const place = d.querySelector('.position-display');
    const radios = [...d.querySelectorAll('input[type=radio]')].map(e => ({ value: e.value, checked: e.checked }));
    const publish = [...d.querySelectorAll('button')].find(e => {
      const rect = e.getBoundingClientRect();
      return (e.innerText || '').trim() === '发表' && rect.width > 0 && rect.height > 0;
    });
    const text = d.body.innerText;
    const videos = [...d.querySelectorAll('video')];
    const preview = [...d.querySelectorAll('*')].filter(e => /封面预览/.test(e.innerText || '') && e.getBoundingClientRect().width > 0 && e.querySelector('img'))
      .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
    const cover = preview ? [...preview.querySelectorAll('img')].find(e => e.naturalWidth > 0) : null;
    return {
      desc: editor ? (editor.textContent || '').replace(/\u200b/g, '').trim() : '',
      shortTitle: title ? title.value : null,
      markTag: mark ? (mark.innerText || '').trim() : null,
      location: place ? (place.innerText || '').trim() : null,
      schedule: date ? date.value : null,
      scheduleMode: (radios.find(e => e.checked) || {}).value || null,
      titleWarning: (text.match(/标题(超过\d+字限制|包含特殊字符[^\n]{0,40})/) || [])[0] || null,
      coverWidth: cover ? cover.naturalWidth : 0,
      coverHeight: cover ? cover.naturalHeight : 0,
      videoReady: videos.some(e => !!e.currentSrc && e.readyState >= 2 && Number.isFinite(e.duration) && e.duration > 0),
      uploadError: (text.match(/上传失败|上传出错|上传错误|转码失败/) || [])[0] || null,
      hasPublish: !!publish,
      publishDisabled: !publish || !!publish.disabled || /disabled/.test(publish.className),
    };
  })()`);
}

/** 对照目标 spec 校验表单；去定位完成后才要求位置为空。 */
function formErrors(form, spec, { requireNoLocation = false } = {}) {
  const errors = [];
  if (!form.desc) errors.push('DESC_EMPTY');
  if (spec && form.desc !== (spec.desc || '').replace(/\u200b/g, '').trim()) errors.push('DESC_MISMATCH');
  // 2026-10-26 结构口径（对齐对标账号A）：正文不带书名号，书名只活在标题与话题里。
  if (/《[^》]+》/.test(form.desc || '')) errors.push('DESC_HAS_BOOK_MARK');
  if (!form.shortTitle || (spec && !spec.shortTitle)) errors.push('SHORT_TITLE_MISSING');
  if (spec?.shortTitle && form.shortTitle !== spec.shortTitle) errors.push('SHORT_TITLE_MISMATCH');
  if (form.titleWarning || (form.shortTitle && ([...form.shortTitle].length > 16 || /[，,]/.test(form.shortTitle)))) errors.push('SHORT_TITLE_INVALID');
  if (!/#[^\s#]+/.test(form.desc || '')) errors.push('TAGS_MISSING');
  if (!coverRatioOk(form.coverWidth, form.coverHeight)) errors.push('COVER_RATIO');
  // 2026-10-24 起：发布不带 AI 标注。读回是 AI 生成类取值（残留/误选）= 拦下人工清。
  if (/(AI|人工智能)/.test(form.markTag || '')) errors.push('AI_DECLARE_SET');
  if (spec?.schedule && (form.schedule !== spec.schedule || form.scheduleMode !== '1')) errors.push('SCHEDULE_MISMATCH');
  if (spec && !spec.schedule && form.scheduleMode !== '0') errors.push('IMMEDIATE_MODE_MISMATCH');
  if (requireNoLocation && form.location !== '不显示位置') errors.push('LOCATION_VISIBLE');
  if (!form.videoReady || form.uploadError) errors.push('VIDEO_NOT_READY');
  if (!form.hasPublish || form.publishDisabled) errors.push('PUBLISH_NOT_READY');
  return errors;
}

module.exports = { readForm, formErrors };
