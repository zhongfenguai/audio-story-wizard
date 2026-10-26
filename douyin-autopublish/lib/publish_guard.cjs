function ratioOf(img) {
  const match = /^(\d+)x(\d+)$/.exec(img || '');
  return match ? Number(match[1]) / Number(match[2]) : 0;
}

/**
 * 横封面是否由平台用竖图裁切顶替。
 * 2026-10 中旬起，创作者中心「横封面4:3」槽位即使上传了独立 4:3 图，
 * 回读仍是竖图（0.75），弹窗「完成」按钮置灰、无法确认保存。
 * 这类情况不能算封面缺失，但必须留痕，不能当成正常 4:3 横封面。
 */
function horizontalIsPlatformDefault(covers) {
  const vertical = (covers || []).find((item) => String(item.slot || '').includes('竖'));
  const horizontal = (covers || []).find((item) => String(item.slot || '').includes('横'));
  if (!vertical || !horizontal) return false;
  const v = ratioOf(vertical.img);
  const h = ratioOf(horizontal.img);
  return Math.abs(v - 0.75) <= 0.03 && Math.abs(h - 0.75) <= 0.03;
}

function coversApplied(covers) {
  const vertical = (covers || []).find((item) => String(item.slot || '').includes('竖'));
  const horizontal = (covers || []).find((item) => String(item.slot || '').includes('横'));
  if (!vertical || Math.abs(ratioOf(vertical.img) - 0.75) > 0.03) return false;
  if (!horizontal) return false;
  if (Math.abs(ratioOf(horizontal.img) - 1.333) <= 0.05) return true;
  return horizontalIsPlatformDefault(covers);
}

/** 放行但需要记一条警告的情况，避免「平台顶替」被当成交付合格。 */
function coverWarnings(covers) {
  return horizontalIsPlatformDefault(covers) ? ['COVER_HORIZONTAL_PLATFORM_DEFAULT'] : [];
}

/** 三个入口共用页面回读，话题核对名称，封面使用自然尺寸。 */
const { readFieldValue } = require('./declare.cjs');

async function readPublishForm(page) {
  const form = await page.evaluate(() => {
    const title = document.querySelector('input[placeholder*="作品标题"]');
    const editor = document.querySelector('div[contenteditable=true].editor-comp-publish');
    const mentions = editor ? [...editor.querySelectorAll('[data-mention="#"]')] : [];
    const body = editor ? editor.cloneNode(true) : null;
    if (body) body.querySelectorAll('[data-mention="#"]').forEach((mention) => mention.remove());
    const radios = [...document.querySelectorAll('input[type=radio],input[type=checkbox]')].map((input) => ({
      text: ((input.closest('label') || input.parentElement)?.innerText || '').replace(/\s+/g, ''),
      checked: input.checked,
    }));
    const date = [...document.querySelectorAll('input')].find((input) => /日期|时间/.test(input.placeholder || ''));
    const collection = document.querySelector('[data-glm-collection]');
    return {
      title: title ? title.value : '',
      desc: editor ? editor.innerText.replace(/\u200b/g, '').trim() : '',
      bodyText: body ? (body.textContent || '').replace(/\u200b/g, '').trim() : '',
      counters: (document.body.innerText.match(/\d+\s*\/\s*\d+/g) || []).slice(0, 4),
      collection: collection ? collection.innerText.trim() : '',
      tagLinks: mentions.length,
      tags: mentions.map((mention) => (mention.textContent || '').replace(/[#\u200b\s]/g, '')),
      scheduleRadio: (radios.find((radio) => radio.text.includes('定时发布')) || {}).checked,
      immediateRadio: (radios.find((radio) => radio.text.includes('立即发布')) || {}).checked,
      scheduleValue: date ? date.value.trim() : '',
      covers: [...document.querySelectorAll('[class*="coverControl"]')].map((slot) => {
        const tip = slot.querySelector('[class*="cover-tip"]');
        const img = slot.querySelector('img');
        return { slot: tip ? tip.innerText.trim() : '', img: img ? img.naturalWidth + 'x' + img.naturalHeight : 'none' };
      }),
    };
  });
  form.aiDeclare = (await readFieldValue(page)).selectText;
  return form;
}

/** 点击发布前核对本次准备记录与当前表单，拒绝缺字段、过期或另一条作品的证据。 */
function publishErrors(prepared, { account, url, form, now = Date.now() }) {
  const errors = [];
  let page;
  try { page = new URL(url); } catch { return ['EDIT_URL_INVALID']; }
  if (page.hostname !== 'creator.douyin.com' || !/\/content\/post\/video\/?$/.test(page.pathname)) errors.push('NOT_ON_EDIT_PAGE');
  if (page.searchParams.get('iid')) errors.push('EXISTING_WORK_PAGE');
  if (!prepared) return [...errors, 'NO_FORM_CHECK'];
  const age = now - Date.parse(prepared.at || '');
  if (!Number.isFinite(age) || age < 0 || age > 12 * 3600000) errors.push('STALE_FORM_CHECK');
  if (prepared.account !== account) errors.push('ACCOUNT_MISMATCH');
  if (prepared.url !== url) errors.push('FORM_PAGE_CHANGED');
  // 标题 = 《书名》(2026-10-26 用户裁决;10-24「留空」口径已废止),publish.cjs 恒填:
  // prepared.title 非空才核对 —— 为空只可能是旧调用或实验臂,不因此报错。
  if (prepared.title) {
    if (form.title !== prepared.title) errors.push('TITLE_CHANGED_OR_EMPTY');
    if (!/《[^》]+》/.test(form.title || '')) errors.push('TITLE_BOOK_MISSING');
  }
  if (!form.desc || form.desc !== prepared.desc) errors.push('DESC_CHANGED_OR_EMPTY');
  // 富文本会插入话题间距和换行；剥离链接后按正文内容核对，拒绝截断或打字碎片。
  if (Object.hasOwn(prepared, 'targetDesc') && String(form.bodyText || '').replace(/\s+/g, '') !== String(prepared.targetDesc || '').replace(/\s+/g, '')) errors.push('DESC_BODY_MISMATCH');
  if (!(form.tagLinks > 0)) errors.push('TAGS_NOT_LINKED');
  const targetTags = prepared.targetTags || (Array.isArray(prepared.tags) ? prepared.tags : Object.keys(prepared.tags || {}));
  if (targetTags.some((tag) => !form.tags?.includes(tag))) errors.push('TAGS_NOT_LINKED');
  if (!coversApplied(form.covers)) errors.push('COVER_NOT_APPLIED');
  if (Object.hasOwn(prepared, 'schedule')) {
    if (prepared.schedule) {
      if (!form.scheduleRadio || form.immediateRadio || form.scheduleValue !== prepared.schedule) errors.push('SCHEDULE_MISMATCH');
    } else if (!form.immediateRadio || form.scheduleRadio) errors.push('IMMEDIATE_MODE_MISMATCH');
  }
  // 2026-10-24 同日二次变更（分平台）：抖音恢复必勾 AI 声明（视频号在 channels 侧维持不标）。
  // aiRequired=false（显式 --no-ai-declare）时不核；否则回读值必须仍是勾选的那个 AI 生成类取值。
  if (prepared.aiRequired !== false && (!prepared.aiDeclare || form.aiDeclare !== prepared.aiDeclare)) errors.push('AI_DECLARE_CHANGED_OR_MISSING');
  return errors;
}

module.exports = { publishErrors, readPublishForm, coversApplied, coverWarnings };
