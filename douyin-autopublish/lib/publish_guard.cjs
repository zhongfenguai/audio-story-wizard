/** 点击发布前核对本次准备记录与当前表单，防止复用过期或另一条作品的证据。 */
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
  if (!prepared.title || form.title !== prepared.title) errors.push('TITLE_CHANGED_OR_EMPTY');
  if (!form.desc || form.desc !== prepared.desc) errors.push('DESC_CHANGED_OR_EMPTY');
  if (prepared.aiRequired !== false && (!prepared.aiDeclare || form.aiDeclare !== prepared.aiDeclare)) errors.push('AI_DECLARE_CHANGED_OR_MISSING');
  return errors;
}

module.exports = { publishErrors };
