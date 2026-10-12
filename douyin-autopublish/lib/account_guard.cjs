/**
 * 发布前账号核对 —— 参数可能是错的，页面自己吐出来的 uid 不会错。
 *
 * 账号身份的权威来源（2026-10-08 在 creator.douyin.com 实测确认）：
 *   GET /aweme/v1/creator/pc/user/info/  → { uid }             ← 最硬，数字、稳定
 *   GET /web/api/media/user/info/        → { user: { nickname, unique_id(抖音号), uid,
 *                                                  follower_count, aweme_count, sec_uid } }
 * 两个都在页面内直接 fetch（credentials:'include'），不吃 DOM 结构改版。
 *
 * ⚠️ 踩点记录：发布页 /creator-micro/content/upload 的 DOM **既没有昵称也没有抖音号**
 *    （实测 body.innerText 里 grep「抖音号」为 0 命中），页面壳只在首页才渲染那块。
 *    所以绝对不要试图"从页面文本读账号"——会静默拿到 null，然后核对形同虚设。
 *
 * 用到的真实值（2026-10-08，账号：示例账号）：
 *   uid <uid> / 抖音号 <unique_id>
 */

const PC_UINFO = 'https://creator.douyin.com/aweme/v1/creator/pc/user/info/';
const MEDIA_UINFO = 'https://creator.douyin.com/web/api/media/user/info/';

/** 读当前页面登录账号的身份。必须在 creator.douyin.com 的页面里调用。 */
async function readLoggedInIdentity(page) {
  return page.evaluate(async ([pc, media]) => {
    const get = async (u) => {
      try {
        const r = await fetch(u, { credentials: 'include' });
        return await r.json();
      } catch { return null; }
    };
    const a = await get(pc);
    const m = await get(media);
    const u = (m && m.user) || {};
    const uid = (a && a.uid) ? String(a.uid) : (u.uid ? String(u.uid) : null);
    return {
      uid: uid && uid !== '0' ? uid : null,
      nickname: u.nickname || null,
      douyinId: u.unique_id ? String(u.unique_id) : null,
      follower: typeof u.follower_count === 'number' ? u.follower_count : null,
      awemeCount: typeof u.aweme_count === 'number' ? u.aweme_count : null,
    };
  }, [PC_UINFO, MEDIA_UINFO]);
}

/**
 * 逐级比对：uid（最硬）→ 抖音号 → 昵称。
 * 登记表里 uid 为空时才退到下一级 —— 一级能比就不要用更软的字段。
 */
function compare(account, id) {
  if (!id || !id.uid) {
    return { ok: false, matched: null, reason: 'NOT_LOGGED_IN 页面拿不到 uid，登录态可能已失效' };
  }
  if (account.uid) {
    const ok = String(account.uid) === id.uid;
    return { ok, matched: 'uid', reason: ok ? '' : `期望 uid ${account.uid}，页面是 ${id.uid}（昵称 ${id.nickname || '未知'}）` };
  }
  if (account.douyinId && id.douyinId) {
    const ok = String(account.douyinId) === id.douyinId;
    return { ok, matched: 'douyinId', reason: ok ? '' : `期望抖音号 ${account.douyinId}，页面是 ${id.douyinId}` };
  }
  if (account.name && id.nickname) {
    const ok = account.name === id.nickname;
    return { ok, matched: 'nickname', reason: ok ? '' : `期望昵称 ${account.name}，页面是 ${id.nickname}` };
  }
  return { ok: false, matched: null, reason: 'ACCOUNT_UID_UNKNOWN 登记表与页面没有可比字段（先跑 node whoami.cjs --fix 回填 uid）' };
}

/**
 * 打印核对结果，返回 { ok, matched, reason, id }。发布流程用它当硬门控。
 * 只读，不改任何东西。
 */
async function assertAccount(page, account) {
  const id = await readLoggedInIdentity(page);
  const r = compare(account, id);
  console.log('ACCOUNT_CHECK', JSON.stringify({
    expected: { name: account.name, douyinId: account.douyinId, uid: account.uid },
    onPage: id,
    matched: r.matched,
    ok: r.ok,
  }));
  if (!r.ok) console.log('ACCOUNT_MISMATCH', r.reason);
  return { ...r, id };
}

module.exports = { readLoggedInIdentity, compare, assertAccount, PC_UINFO, MEDIA_UINFO };
