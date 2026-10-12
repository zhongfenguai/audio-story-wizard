/**
 * 只读探测 4：确认字段结构（作品列表 + 热榜），为 read.cjs 定字段
 * 产出 out/probe4_work_list.json、out/probe4_hot.json
 * 用法: node probe/read_probe4.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const WORK_LIST = '/janus/douyin/creator/pc/work_list?status=0&count=12&max_cursor=0&scene=star_atlas&device_platform=android&aid=1128';
const HOT = '/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1&source=6';

(async () => {
  const browser = await connect();
  log('AUTH', (await getAuthCookies(browser)).map((c) => c.name).join(',') || 'NONE');

  // ---- A) 创作者中心：作品列表 ----
  const p1 = await browser.newPage();
  p1.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  await p1.goto('https://creator.douyin.com/creator-micro/content/manage', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => log('GOTO_FAIL', e.message));
  await sleep(6000);

  const workRaw = await p1.evaluate(async (u) => {
    const r = await fetch(u, { credentials: 'include' });
    return await r.text();
  }, WORK_LIST);
  fs.writeFileSync(path.join(OUT, 'probe4_work_list.json'), workRaw);
  log('WORK_LIST_BYTES', workRaw.length);

  try {
    const j = JSON.parse(workRaw);
    log('TOP_KEYS', Object.keys(j).join(','));
    const list = j.aweme_list || [];
    log('ITEM_COUNT', list.length, 'has_more', j.has_more, 'max_cursor', j.max_cursor);
    if (list[0]) {
      const it = list[0];
      log('ITEM0_KEYS', Object.keys(it).join(','));
      const pick = (o, k) => (o && o[k] !== undefined ? o[k] : undefined);
      log('ITEM0_CORE', JSON.stringify({
        aweme_id: it.aweme_id, desc: (it.desc || '').slice(0, 80),
        create_time: it.create_time, status: it.status, is_private: it.is_private,
        privacy: it.privacy, video_duration: pick(it.video, 'duration'),
        has_play_addr: !!(it.video && it.video.play_addr && it.video.play_addr.url_list),
        play_url: it.video && it.video.play_addr && it.video.play_addr.url_list && it.video.play_addr.url_list[0],
        download_addr: it.video && it.video.download_addr && it.video.download_addr.url_list && it.video.download_addr.url_list[0],
        cover: it.video && it.video.cover && it.video.cover.url_list && it.video.cover.url_list[0],
        statistics: it.statistics, stats: it.stats,
      }, null, 1));
    }
  } catch (e) { log('WORK_PARSE_FAIL', e.message); }

  // 自有账号信息
  const accRaw = await p1.evaluate(async () => {
    const r = await fetch('/aweme/v1/creator/user/info/', { credentials: 'include' });
    return await r.text();
  });
  try {
    const a = JSON.parse(accRaw);
    log('ACCOUNT_KEYS', Object.keys(a).join(','));
    log('ACCOUNT_BRIEF', JSON.stringify({
      nickname: a.douyin_user_verify_info && a.douyin_user_verify_info.nickname,
      follower: a.follower_count, fans: a.fans_count, dashboard_opend_date: a.dashboard_opend_date,
      uid: a.uid, user_id: a.user_id,
    }));
  } catch (e) { log('ACC_PARSE_FAIL', e.message); }
  await p1.close();

  // ---- B) www.douyin.com：热榜结构 ----
  const p2 = await browser.newPage();
  await p2.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log('GOTO_HOME_FAIL', e.message));
  await sleep(3000);
  const hotRaw = await p2.evaluate(async (u) => {
    const r = await fetch(u, { credentials: 'include' });
    return await r.text();
  }, HOT);
  fs.writeFileSync(path.join(OUT, 'probe4_hot.json'), hotRaw);
  try {
    const h = JSON.parse(hotRaw);
    log('HOT_TOP_KEYS', Object.keys(h).join(','));
    const d = h.data || {};
    log('HOT_DATA_KEYS', Object.keys(d).join(','));
    const wl = d.word_list || [];
    log('HOT_WORD_COUNT', wl.length);
    if (wl[0]) log('HOT_WORD0', JSON.stringify(wl[0], null, 1).slice(0, 700));
  } catch (e) { log('HOT_PARSE_FAIL', e.message); }
  await p2.close();

  await browser.disconnect();
  log('PROBE4_DONE');
})().catch((e) => { console.error('PROBE4_FAILED', e.message); process.exit(1); });
