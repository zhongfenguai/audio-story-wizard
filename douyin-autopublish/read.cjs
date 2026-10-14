#!/usr/bin/env node
/**
 * 抖音只读工具 —— 热榜 / 搜索 / 我的作品 / 深度数据 / 粉丝画像 / 选题榜 / 备份
 *
 * ⚠️ 设计约束（重要）：本文件**只读**，绝不调用任何写接口 ——
 *    不发布、不修改、不删除、不点赞、不评论。所有请求都跑在你自己已登录的
 *    浏览器里（profile 目录），因此不需要逆向 a_bogus 签名 —— 签名与风控
 *    由抖音自己的页面 JS 负责，本工具不碰。
 *    （注：数据中心部分接口官方前端用 POST 调用，故本工具有少量只读 POST，
 *      它们只做查询，不会改变账号状态。）
 *
 * 依赖：先跑 `node serve.cjs --headless`，复用 profile 中的登录态。
 *
 * 用法：
 *   node read.cjs hot    [--top 20] [--json]                        # 抖音热榜
 *   node read.cjs search "<关键词>" [--count 20] [--offset 0] [--json]
 *   node read.cjs mine   [--all] [--deep] [--json]                  # 作品 + 完播率等深度指标
 *   node read.cjs account [--json]                                  # 账号概览
 *   node read.cjs fans   [--days 7|30] [--json]                     # 粉丝画像 + 粉丝趋势
 *   node read.cjs analysis [--days 90] [--json]                     # 作品分析：条均指标 + 单条表现 + 体裁/垂类
 *   node read.cjs overview [--days 7|30] [--json]                   # 账号总览 + 与同类作者对比
 *   node read.cjs topics [--top 20] [--json]                        # 热门话题榜（选题）
 *   node read.cjs hotvideos [--top 20] [--json]                     # 热门视频榜（选题）
 *   node read.cjs backup [--dir out/backup] [--all] [--limit 5]     # 备份自己作品
 *
 * 接口出处（全部为实测 200；数据中心路径从 data-center-creator 前端 bundle 挖出）：
 *   热榜     GET  www.douyin.com/aweme/v1/web/hot/search/list/
 *   搜索     GET  www.douyin.com/aweme/v1/web/general/search/single/
 *   作品     GET  creator.douyin.com/janus/douyin/creator/pc/work_list
 *             └ 响应里 aweme_list=作品详情，items[].metrics=完播率/2秒跳出率等
 *   账号     GET  creator.douyin.com/aweme/v1/creator/user/info/
 *   粉丝画像 GET  creator.douyin.com/janus/douyin/creator/bff/data/fans/summary/v2
 *   粉丝趋势 POST creator.douyin.com/janus/douyin/creator/data/overview/dashboard/fans
 *   账号总览 POST creator.douyin.com/janus/douyin/creator/data/overview/dashboard
 *   账号诊断 POST creator.douyin.com/dp/douyin/v1/creator/item/author_diagnosis
 *   热门话题 POST creator.douyin.com/dp/douyin/v1/creator/item/hot_topic
 *   热门视频 POST creator.douyin.com/dp/douyin/v1/creator/item/hot_video
 *
 *   ⚠️ 作品分析（数据中心 → 投稿分析）**不含观众画像**（性别/年龄/地域）。Web 端唯一的
 *      性别/年龄来源是 `fans` 的粉丝画像；单条作品的观众画像只在抖音 App 里（按观看用户算）。
 *   作品分析 GET  creator.douyin.com/janus/douyin/creator/data/item_analysis/involved_vertical
 *   作品总览 POST creator.douyin.com/janus/douyin/creator/data/item_analysis/overview
 *   单条表现 POST creator.douyin.com/janus/douyin/creator/data/item_analysis/item_performance
 *   体裁垂类 POST creator.douyin.com/janus/douyin/creator/data/item_analysis/content_type
 */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { connect, getAuthCookies } = require('./lib/cdp.cjs');
const { OUT, ROOT } = require('./lib/config.cjs');

const argv = process.argv.slice(2);
const CMD = argv[0];
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const AS_JSON = has('--json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 接口常量
const HOT_URL =
  '/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1&source=6';
const SEARCH_URL = (kw, count, offset) =>
  `/aweme/v1/web/general/search/single/?keyword=${encodeURIComponent(kw)}` +
  `&search_channel=aweme_general&enable_history=1&search_source=tab_search&query_correct_type=1` +
  `&is_filter_search=0&offset=${offset}&count=${count}` +
  `&device_platform=webapp&aid=6383&channel=channel_pc_web`;
const WORK_LIST_URL = (cursor, count) =>
  `/janus/douyin/creator/pc/work_list?status=0&count=${count}&max_cursor=${cursor}` +
  `&scene=star_atlas&device_platform=android&aid=1128`;
const ACCOUNT_URL = '/aweme/v1/creator/user/info/';
// —— 数据中心 / 热点宝（路径从 data-center-creator 前端 bundle 挖出，均已实测 HTTP 200）——
const FANS_PORTRAIT_URL = '/janus/douyin/creator/bff/data/fans/summary/v2';  // GET 无参：粉丝画像
const DASH_FANS_URL = '/janus/douyin/creator/data/overview/dashboard/fans';  // POST {recent_days}
const DASH_ALL_URL = '/janus/douyin/creator/data/overview/dashboard';        // POST {recent_days}
const DIAGNOSIS_URL = '/dp/douyin/v1/creator/item/author_diagnosis';         // POST 账号诊断（与同类作者对比）
const HOT_TOPIC_URL = '/dp/douyin/v1/creator/item/hot_topic';                // POST 热门话题榜
const HOT_VIDEO_URL = '/dp/douyin/v1/creator/item/hot_video';                // POST 热门视频榜
// —— 作品分析（数据中心 → 投稿分析；参数从页面自身请求体实测）——
const IA_BASE = '/janus/douyin/creator/data/item_analysis';
const IA_GENRES = [1, 2, 3, 4, 5, 8];   // 时长体裁（页面默认全选）

// ---------------------------------------------------------------- 小工具
const fmtDur = (ms) => {
  const s = Math.round((ms || 0) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const fmtNum = (n) => {
  n = Number(n) || 0;
  if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  return String(n);
};
const fmtTime = (ts) => new Date((ts || 0) * 1000).toISOString().slice(0, 16).replace('T', ' ');
const pad = (s, n) => {
  s = String(s == null ? '' : s);
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 127 ? 2 : 1;
  return s + ' '.repeat(Math.max(0, n - w));
};
const table = (rows) => rows.map((r) => r.join('')).join('\n');
const emit = (obj, human) => {
  if (AS_JSON) console.log(JSON.stringify(obj, null, 1));
  else human();
};

/** 拿一个指定站点的页面（不动你已打开的标签），用完关掉 */
async function withPage(browser, originRe, bootUrl, fn) {
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  try {
    await page.goto(bootUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await sleep(2500);
    if (!originRe.test(page.url())) {
      // 有些入口会 302，退到站点根再试一次
      await page.goto(new URL(bootUrl).origin, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await sleep(2000);
    }
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}

/** 在页面内同源 fetch → 文本（签名/风控由页面自身处理） */
async function getText(page, url) {
  const r = await page.evaluate(async (u) => {
    try {
      const res = await fetch(u, { credentials: 'include', headers: { accept: 'application/json, text/plain, */*' } });
      return { status: res.status, text: await res.text() };
    } catch (e) { return { status: -1, text: String(e) }; }
  }, url);
  if (r.status !== 200) throw new Error(`HTTP ${r.status} ${url.slice(0, 60)} :: ${String(r.text).slice(0, 200)}`);
  return r.text;
}
/**
 * 抖音的作品 id 是 19 位、超过 JS 安全整数范围（2^53），JSON.parse 会把裸数字截断成
 * 浮点近似值，导致 aweme_id（字符串）和 items[].id（数字）匹配不上。这里在 parse 之前
 * 把这些超长数字 id 先转成字符串，避免精度丢失。
 */
const fixBigInt = (t) => String(t).replace(/"(\w*id)":\s*(\d{15,})/g, '"$1":"$2"');
const parseLoose = (t) => JSON.parse(fixBigInt(t));

const getJson = async (page, url) => {
  const t = await getText(page, url);
  try { return parseLoose(t); } catch (e) { throw new Error(`非 JSON 响应（可能是登录失效或被风控）: ${t.slice(0, 200)}`); }
};

/** 页面内同源 POST → JSON（数据中心这些接口前端就是用 POST 调的） */
async function postJson(page, url, body) {
  const r = await page.evaluate(async (u, b) => {
    try {
      const res = await fetch(u, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' },
        body: JSON.stringify(b || {}),
      });
      return { status: res.status, text: await res.text() };
    } catch (e) { return { status: -1, text: String(e) }; }
  }, url, body);
  if (r.status !== 200) throw new Error(`HTTP ${r.status} ${url} :: ${String(r.text).slice(0, 200)}`);
  try { return parseLoose(r.text); } catch (e) { throw new Error(`非 JSON 响应: ${r.text.slice(0, 200)}`); }
}

/** 把形状未知的分布数据渲染成人类可读文本（样本不足时画像字段是 null） */
function renderDist(v, top = 8) {
  if (v == null) return '暂无数据（粉丝样本不足）';
  const pick = (o, keys) => { for (const k of keys) if (o && o[k] != null) return o[k]; return undefined; };
  const labelKeys = ['name', 'label', 'title', 'word', 'key', 'type', 'city', 'age', 'range', 'brand'];
  let rows = [];
  if (Array.isArray(v)) {
    rows = v.map((it) => {
      if (it && typeof it === 'object') {
        return [String(pick(it, labelKeys) ?? ''), pick(it, ['value', 'count', 'cnt', 'ratio', 'percent', 'rate', 'num'])];
      }
      return [String(it), ''];
    });
  } else if (typeof v === 'object') {
    rows = Object.entries(v).map(([k, val]) => [k, typeof val === 'object' ? JSON.stringify(val) : val]);
  } else {
    return String(v);
  }
  rows = rows.filter(([l]) => l !== '').slice(0, top);
  if (!rows.length) return '暂无数据（粉丝样本不足）';
  return rows.map(([l, val]) => `      ${pad(l, 16)} ${val === undefined || val === '' ? '-' : val}`).join('\n');
}

// ---------------------------------------------------------------- 命令
async function cmdHot(browser) {
  const top = Number(opt('--top', 20));
  const data = await withPage(browser, /douyin\.com/, 'https://www.douyin.com/', (p) => getJson(p, HOT_URL));
  const list = (data.data && data.data.word_list) || [];
  const items = list.slice(0, top).map((w) => ({
    rank: w.position,
    word: w.word,
    hot: w.hot_value,
    videos: w.video_count,
    discuss: w.discuss_video_count,
    sentence_id: w.sentence_id,
    link: `https://www.douyin.com/hot/${w.sentence_id}`,
  }));
  emit({ count: items.length, total: list.length, items }, () => {
    console.log(`抖音热榜 Top ${items.length}（共 ${list.length} 条）`);
    console.log(table(items.map((i) => [
      pad(i.rank, 4), pad(i.word, 40), pad('热度 ' + fmtNum(i.hot), 14), `视频 ${i.videos}`,
    ])));
  });
}

async function cmdSearch(browser) {
  const kw = argv[1] && !argv[1].startsWith('--') ? argv[1] : opt('--kw', '');
  if (!kw) throw new Error('用法: node read.cjs search "<关键词>"');
  const count = Number(opt('--count', 20));
  const offset = Number(opt('--offset', 0));
  const data = await withPage(browser, /douyin\.com/, 'https://www.douyin.com/', (p) => getJson(p, SEARCH_URL(kw, count, offset)));
  const raw = data.data || [];
  const items = raw
    .filter((d) => d.aweme_info)
    .map((d) => {
      const a = d.aweme_info;
      return {
        aweme_id: a.aweme_id,
        desc: a.desc,
        author: a.author && a.author.nickname,
        duration: fmtDur(a.video && a.video.duration),
        digg: a.statistics && a.statistics.digg_count,
        comment: a.statistics && a.statistics.comment_count,
        share: a.statistics && a.statistics.share_count,
        create_time: fmtTime(a.create_time),
        link: `https://www.douyin.com/video/${a.aweme_id}`,
      };
    });
  emit({ keyword: kw, count: items.length, has_more: data.has_more, items }, () => {
    console.log(`搜索「${kw}」→ ${items.length} 条（has_more=${data.has_more}）`);
    for (const [i, v] of items.entries()) {
      console.log(`\n[${i + 1}] ${pad(fmtNum(v.digg), 8)}赞  ${pad(v.duration, 7)} ${v.create_time}  @${v.author}`);
      console.log(`    ${String(v.desc).replace(/\n/g, ' ').slice(0, 100)}`);
      console.log(`    ${v.link}`);
    }
  });
}

/** 比率字段是字符串（如 "0.410981"），转成百分比显示 */
const pct = (v) => {
  if (v === null || v === undefined || v === '') return '-';
  const n = Number(v);
  if (!isFinite(n)) return String(v);
  return (n * 100).toFixed(2) + '%';
};

/**
 * 拉全部作品（分页，上限保护）
 * 注意：同一响应里有两份数据 —— aweme_list（作品详情）和 items（数据中心深度指标），
 * 按 aweme_id / id 关联，所以一次请求就能同时拿到作品和完播率那套指标。
 */
async function fetchWorks(page, all) {
  const awemes = [];
  const metrics = new Map();
  let cursor = 0;
  for (let i = 0; i < (all ? 50 : 3); i++) {
    const j = await getJson(page, WORK_LIST_URL(cursor, 12));
    const list = j.aweme_list || [];
    awemes.push(...list);
    for (const m of j.items || []) if (m && m.id && m.metrics) metrics.set(String(m.id), m.metrics);
    if (!j.has_more || !list.length) break;
    cursor = j.max_cursor;
    await sleep(900);
  }
  return { awemes, metrics };
}
const shapeWork = (it, metrics) => ({
  aweme_id: it.aweme_id,
  desc: it.desc,
  create_time: fmtTime(it.create_time),
  duration: fmtDur(it.duration),
  private: !!(it.status && it.status.is_private),
  reviewing: !!(it.status && it.status.in_reviewing),
  play: (it.statistics && it.statistics.play_count) || 0,
  digg: (it.statistics && it.statistics.digg_count) || 0,
  comment: (it.statistics && it.statistics.comment_count) || 0,
  share: (it.statistics && it.statistics.share_count) || 0,
  collect: (it.statistics && it.statistics.collect_count) || 0,
  // —— 数据中心深度指标（来自同一响应的 items[].metrics，已验证存在）——
  metrics: metrics || null,
  deep: metrics
    ? {
        completion_rate: pct(metrics.completion_rate),        // 完播率
        completion_rate_5s: pct(metrics.completion_rate_5s),  // 5秒完播率
        bounce_rate_2s: pct(metrics.bounce_rate_2s),          // 2秒跳出率
        avg_view_second: metrics.avg_view_second,             // 平均观看时长(秒)
        avg_view_proportion: pct(metrics.avg_view_proportion),// 平均观看比例
        cover_show: metrics.cover_show,                       // 封面曝光
        like_rate: pct(metrics.like_rate),
        comment_rate: pct(metrics.comment_rate),
        favorite_rate: pct(metrics.favorite_rate),
        share_rate: pct(metrics.share_rate),
        dislike_rate: pct(metrics.dislike_rate),
        subscribe_count: metrics.subscribe_count,             // 吸粉量
        subscribe_rate: pct(metrics.subscribe_rate),          // 吸粉率
        homepage_visit_count: metrics.homepage_visit_count,   // 主页访问
        fan_view_proportion: pct(metrics.fan_view_proportion),// 粉丝观看占比
        download_count: metrics.download_count,
        danmaku_count: metrics.danmaku_count,
      }
    : null,
  link: `https://www.douyin.com/video/${it.aweme_id}`,
  _play_url: it.video && it.video.play_addr && it.video.play_addr.url_list && it.video.play_addr.url_list[0],
});

async function cmdMine(browser) {
  const all = has('--all');
  const deep = has('--deep');
  const { awemes, metrics } = await withPage(browser, /creator\.douyin\.com/, 'https://creator.douyin.com/creator-micro/content/manage',
    (p) => fetchWorks(p, all));
  const items = awemes.map((it) => shapeWork(it, metrics.get(String(it.aweme_id))));
  const sum = items.reduce((a, w) => ({
    play: a.play + w.play, digg: a.digg + w.digg, comment: a.comment + w.comment,
    share: a.share + w.share, collect: a.collect + w.collect,
  }), { play: 0, digg: 0, comment: 0, share: 0, collect: 0 });
  emit({ total: items.length, summary: sum, items }, () => {
    console.log(`我的作品：${items.length} 条${all ? '（已翻页）' : '（前 3 页，加 --all 拉全）'}`);
    console.log(`合计  播放 ${fmtNum(sum.play)}  点赞 ${fmtNum(sum.digg)}  评论 ${fmtNum(sum.comment)}  分享 ${fmtNum(sum.share)}  收藏 ${fmtNum(sum.collect)}\n`);
    console.log(table(items.map((w) => [
      pad(w.create_time.slice(0, 10), 12),
      pad(w.private ? '私密' : w.reviewing ? '审核中' : '公开', 8),
      pad(w.duration, 8),
      pad('播 ' + fmtNum(w.play), 12),
      pad('赞 ' + fmtNum(w.digg), 11),
      pad('评 ' + fmtNum(w.comment), 11),
      String(w.desc || '').replace(/\n/g, ' ').slice(0, 34),
    ])));
    if (deep) {
      console.log('\n—— 深度指标（数据中心 items[].metrics）——');
      if (!items.some((w) => w.deep)) console.log('  没有取到 metrics（该账号可能无数据）');
      for (const w of items.filter((x) => x.deep)) {
        const d = w.deep;
        console.log(`\n  ${w.create_time.slice(0, 10)}  ${String(w.desc || '').replace(/\n/g, ' ').slice(0, 30)}`);
        console.log(`    完播率 ${d.completion_rate}   5秒完播 ${d.completion_rate_5s}   2秒跳出率 ${d.bounce_rate_2s}`);
        console.log(`    平均观看 ${d.avg_view_second}s（${d.avg_view_proportion}）   封面曝光 ${d.cover_show}`);
        console.log(`    点赞率 ${d.like_rate}  评论率 ${d.comment_rate}  收藏率 ${d.favorite_rate}  分享率 ${d.share_rate}`);
        console.log(`    吸粉 ${d.subscribe_count}（${d.subscribe_rate}）  主页访问 ${d.homepage_visit_count}  粉丝观看占比 ${d.fan_view_proportion}`);
      }
    }
  });
}

async function cmdAccount(browser) {
  const a = await withPage(browser, /creator\.douyin\.com/, 'https://creator.douyin.com/creator-micro/home',
    (p) => getJson(p, ACCOUNT_URL));
  const u = a.user_profile || {};
  const v = a.douyin_user_verify_info || {};
  const info = {
    nickname: u.nick_name || v.nick_name,
    douyin_id: u.unique_id || v.douyin_unique_id,   // 抖音号
    follower: u.follower_count != null ? u.follower_count : v.follower_count,
    following: u.following_count != null ? u.following_count : v.following_count,
    total_favorited: u.total_favorited != null ? u.total_favorited : v.total_favorited, // 获赞总数
    region: u.region || u.location,
    signature: u.signature,
    dashboard_since: a.dashboard_opend_date,
    is_person: a.is_log_as_person,
  };
  emit(info, () => {
    console.log('账号概览');
    for (const [k, val] of Object.entries(info)) console.log(`  ${pad(k, 18)} ${val === '' || val == null ? '-' : val}`);
  });
}

/** 备份：下载自己作品的无水印文件 */
async function cmdBackup(browser) {
  const dir = path.resolve(ROOT, opt('--dir', 'out/backup'));
  const limit = Number(opt('--limit', 5));
  const all = has('--all');
  fs.mkdirSync(dir, { recursive: true });

  const { awemes } = await withPage(browser, /creator\.douyin\.com/, 'https://creator.douyin.com/creator-micro/content/manage',
    (p) => fetchWorks(p, all));
  const cookie = (await browser.cookies())
    .filter((c) => /douyin|bytedance/.test(c.domain || ''))
    .map((c) => `${c.name}=${c.value}`).join('; ');

  const items = awemes.map((it) => shapeWork(it)).filter((w) => w._play_url);
  const todo = all ? items : items.slice(0, limit);
  console.log(`可备份 ${items.length} 条，本次下载 ${todo.length} 条 → ${dir}`);
  const manifest = [];

  for (const [i, w] of todo.entries()) {
    const safe = String(w.desc || 'untitled').replace(/[\\/:*?"<>|#\n\r]/g, '_').slice(0, 30) || 'untitled';
    const dest = path.join(dir, `${w.create_time.slice(0, 10)}_${w.aweme_id}_${safe}.mp4`);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1024) {
      console.log(`[${i + 1}/${todo.length}] SKIP 已存在 ${path.basename(dest)}`);
      manifest.push({ aweme_id: w.aweme_id, file: dest, skipped: true });
      continue;
    }
    process.stdout.write(`[${i + 1}/${todo.length}] 下载 ${path.basename(dest)} ... `);
    try {
      let res = await fetch(w._play_url, { headers: { referer: 'https://www.douyin.com/', 'user-agent': 'Mozilla/5.0' } });
      if (!res.ok) {
        res = await fetch(w._play_url, {
          headers: { referer: 'https://www.douyin.com/', 'user-agent': 'Mozilla/5.0', cookie },
        });
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
      const mb = (fs.statSync(dest).size / 1048576).toFixed(2);
      console.log(`OK ${mb}MB`);
      manifest.push({ aweme_id: w.aweme_id, file: dest, bytes: fs.statSync(dest).size, desc: w.desc });
    } catch (e) {
      console.log(`FAIL ${e.message}`);
      manifest.push({ aweme_id: w.aweme_id, error: e.message, url: w._play_url.slice(0, 100) });
    }
    await sleep(1200);
  }
  const mf = path.join(dir, 'manifest.json');
  fs.writeFileSync(mf, JSON.stringify({ at: new Date().toISOString(), items: manifest }, null, 1));
  console.log('MANIFEST', mf);
}

// ---------------------------------------------------------------- 数据中心 / 热点宝
/** 数据中心相关接口都在 creator.douyin.com，从数据中心页发起（贴近前端真实调用） */
const withDataCenter = (browser, fn) =>
  withPage(browser, /creator\.douyin\.com/, 'https://creator.douyin.com/creator-micro/data-center/content', fn);

const PORTRAIT_LABELS = {
  age_distribution: '年龄分布',
  city_distribution: '地域分布',
  active_levels: '活跃度分布',
  active_time_range: '活跃时段分布',
  device_brand_distribution: '设备品牌分布',
  fans_interest_distribution: '兴趣分布',
  fans_flow_contribution: '粉丝来源',
  fans_decreasing_analysis: '掉粉分析',
};

async function cmdFans(browser) {
  const days = Number(opt('--days', 7));
  const { portrait, trend } = await withDataCenter(browser, async (p) => ({
    portrait: await getJson(p, FANS_PORTRAIT_URL),
    trend: await postJson(p, DASH_FANS_URL, { recent_days: days }),
  }));
  const metrics = (trend.metrics || []).map((m) => ({
    name: m.metric_name, key: m.english_metric_name, value: m.metric_value, trends: m.trends,
  }));
  const portraitOut = {};
  for (const k of Object.keys(PORTRAIT_LABELS)) portraitOut[k] = portrait[k] ?? null;
  const out = {
    fans_total: portrait.fans_cnt_sum,
    days,
    trend: metrics,
    portrait: portraitOut,
    follower_summary: portrait.follower_summary ?? null,
  };
  emit(out, () => {
    console.log(`粉丝数据（最近 ${days} 天）   粉丝总数 ${portrait.fans_cnt_sum}`);
    for (const m of metrics) console.log(`  ${pad(m.name, 16)} ${m.value}`);
    console.log('\n粉丝画像');
    for (const [k, label] of Object.entries(PORTRAIT_LABELS)) {
      console.log(`  ${label}\n${renderDist(portrait[k])}`);
    }
    if (!Object.keys(PORTRAIT_LABELS).some((k) => portrait[k] != null)) {
      console.log('\n  （画像字段全为 null：粉丝样本不足时抖音不返回画像，账号做起来后会自然出现）');
    }
  });
}

/** 数据中心 → 投稿分析（作品分析）：条均概览 + 单条表现 + 体裁/垂类。⚠️ 不含观众画像。 */
const IA_RATIO_KEYS = new Set(['bounce_rate_2s', 'completion_rate_5s', 'cover_click_ratio']);
const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

async function cmdAnalysis(browser) {
  const days = Number(opt('--days', 90));
  const endS = ymd(new Date());
  const startS = ymd(new Date(Date.now() - days * 864e5));
  const { verticals, overview, performance, contentType } = await withDataCenter(browser, async (p) => {
    const v = await getJson(p, `${IA_BASE}/involved_vertical?start_date=${startS}&end_date=${endS}`);
    const base = { start_date: startS, end_date: endS, genres: IA_GENRES, primary_verticals: v.primary_verticals || [] };
    return {
      verticals: v,
      overview: await postJson(p, `${IA_BASE}/overview`, base),
      performance: await postJson(p, `${IA_BASE}/item_performance`, { ...base, metric_type: 1 }),
      contentType: await postJson(p, `${IA_BASE}/content_type`, { ...base, metric_type: 1 }),
    };
  });
  const overviewOut = {};
  for (const [k, v] of Object.entries(overview || {})) {
    if (v && typeof v === 'object' && v.metric_name) overviewOut[k] = { name: v.metric_name, value: v.metric_value };
  }
  const items = (performance.items || []).map((it) => ({
    item_id: String(it.item_id),
    title: it.title || '',
    publish_time: it.publish_time,                       // 平台返回的本地时间字符串
    play: it.play_count,
    avg_play_duration: it.average_play_duration,
    completion_rate_5s: pct(it.completion_rate_5s),
    bounce_rate_2s: pct(it.bounce_rate_2s),
  })).sort((a, b) => String(a.publish_time).localeCompare(String(b.publish_time)));
  const out = {
    days, start: startS, end: endS,
    verticals: verticals.primary_verticals || [],
    overview: overviewOut,
    avg_play: performance.avg_value,
    items,
    content_type: contentType,
  };
  const showVal = (k, v) => {
    if (v == null) return '-';
    return IA_RATIO_KEYS.has(k) ? (Number(v) * 100).toFixed(2) + '%' : String(v);
  };
  emit(out, () => {
    console.log(`作品分析（最近 ${days} 天 ${startS}~${endS}）   主垂类 ${(verticals.primary_verticals || []).join('/') || '-'}`);
    console.log('\n投稿概览（条均）');
    for (const [k, v] of Object.entries(overviewOut)) console.log(`  ${pad(v.name, 14)} ${showVal(k, v.value)}`);
    console.log(`\n单条投稿表现（${items.length} 条，播放均值 ${performance.avg_value == null ? '-' : Number(performance.avg_value).toFixed(1)}）`);
    console.log(table(items.map((w) => [
      pad(String(w.publish_time).slice(0, 16), 18),
      pad('播 ' + fmtNum(w.play), 12),
      pad('均播 ' + (w.avg_play_duration == null ? '-' : Number(w.avg_play_duration).toFixed(1)) + 's', 13),
      pad('5s完播 ' + w.completion_rate_5s, 15),
      pad('2s跳出 ' + w.bounce_rate_2s, 15),
      String(w.title).replace(/\n/g, ' ').slice(0, 26),
    ])));
    const g = (contentType.genre_statistics || []).map((x) => `${x.name} ${x.submission_count}条`);
    const sv = (contentType.secondary_vertical_statistics || []).map((x) => `${x.name} ${x.submission_count}条`);
    if (g.length) console.log(`\n时长体裁：${g.join(' / ')}`);
    if (sv.length) console.log(`二级垂类：${sv.join(' / ')}`);
  });
}

const DIAG_LABELS = {
  PlayCnt: '播放量', PlayFinishRatio: '完播率', NewFans: '新增粉丝数',
  Interact: '互动指数', PublishActivation: '投稿量',
};

async function cmdOverview(browser) {
  const days = Number(opt('--days', 7));
  const { dash, diag } = await withDataCenter(browser, async (p) => ({
    dash: await postJson(p, DASH_ALL_URL, { recent_days: days }),
    diag: await postJson(p, DIAGNOSIS_URL, {}),
  }));
  const metrics = (dash.metrics || []).map((m) => ({
    name: m.metric_name, key: m.english_metric_name, value: m.metric_value,
    series: (m.trends || []).map((t) => ({ date: t.date_time, value: t.value })),
  }));
  const d = (diag && diag.data) || {};
  const diagnosis = Object.entries(d).map(([k, v]) => ({
    metric: DIAG_LABELS[k] || k,
    mine: v.OwnValue,
    similar_avg: v.SimilarValue,
    my_rank_pct: v.AuthorRank != null ? (v.AuthorRank * 100).toFixed(1) + '%' : null,
    similar_rank_pct: v.SimilarRank != null ? (v.SimilarRank * 100).toFixed(1) + '%' : null,
  }));
  emit({ days, metrics, diagnosis }, () => {
    console.log(`账号总览（最近 ${days} 天）`);
    for (const m of metrics) {
      console.log(`  ${pad(m.name, 14)} ${pad(fmtNum(m.value), 12)}  ${m.series.map((s) => s.value).join('/')}`);
    }
    console.log('\n账号诊断（与同类作者对比，数值越小排名越靠前）');
    console.log(table(diagnosis.map((x) => [
      pad(x.metric, 12), pad('我 ' + x.mine, 12), pad('同类均值 ' + (x.similar_avg == null ? '-' : Number(x.similar_avg).toFixed(2)), 18),
      `我的排名分位 ${x.my_rank_pct ?? '-'}   同类 ${x.similar_rank_pct ?? '-'}`,
    ])));
  });
}

async function cmdTopics(browser) {
  const top = Number(opt('--top', 20));
  const d = await withDataCenter(browser, (p) => postJson(p, HOT_TOPIC_URL, {}));
  const items = (d.data || []).slice(0, top).map((x, i) => ({
    rank: i + 1, id: x.ItemId, title: x.ItemTitle, hot: x.HotScore,
    play: x.PlayCount, like: x.LikeCount, comment: x.CommentCount, cover: x.Url,
  }));
  emit({ count: items.length, items }, () => {
    console.log(`热门话题 Top ${items.length}（创作者中心·热点宝）`);
    console.log(table(items.map((t) => [
      pad(t.rank, 4), pad(t.title, 26), pad('播放 ' + fmtNum(t.play), 16), pad('点赞 ' + fmtNum(t.like), 16), `讨论 ${fmtNum(t.comment)}`,
    ])));
  });
}

async function cmdHotVideos(browser) {
  const top = Number(opt('--top', 20));
  const d = await withDataCenter(browser, (p) => postJson(p, HOT_VIDEO_URL, {}));
  const items = (d.data || []).slice(0, top).map((x, i) => ({
    rank: i + 1, id: x.ItemId, title: x.ItemTitle, author: x.AuthorName,
    play: x.PlayCount, like: x.LikeCount, share: x.ShareCount, comment: x.CommentCount,
    keywords: x.KeyWord || [], link: x.ItemUrl, hot: x.HotScore,
  }));
  emit({ count: items.length, items }, () => {
    console.log(`热门视频 Top ${items.length}（创作者中心·热点宝）\n`);
    for (const v of items) {
      console.log(`[${v.rank}] ${pad(fmtNum(v.play), 9)}播 ${pad(fmtNum(v.like), 9)}赞  @${v.author}`);
      console.log(`    ${String(v.title).replace(/\n/g, ' ').slice(0, 70)}`);
      if (v.keywords.length) console.log(`    关键词: ${v.keywords.join(' / ')}`);
    }
  });
}

// ---------------------------------------------------------------- main
(async () => {
  const browser = await connect().catch(() => null);
  if (!browser) {
    console.error('连不上浏览器。先运行: node serve.cjs --headless');
    process.exit(2);
  }
  const auth = await getAuthCookies(browser);
  if (!auth.length) {
    console.error('未登录（profile 里没有 sessionid）。先运行: node login.cjs');
    await browser.disconnect();
    process.exit(3);
  }
  try {
    if (CMD === 'hot') await cmdHot(browser);
    else if (CMD === 'search') await cmdSearch(browser);
    else if (CMD === 'mine') await cmdMine(browser);
    else if (CMD === 'account') await cmdAccount(browser);
    else if (CMD === 'backup') await cmdBackup(browser);
    else if (CMD === 'fans') await cmdFans(browser);
    else if (CMD === 'analysis') await cmdAnalysis(browser);
    else if (CMD === 'overview') await cmdOverview(browser);
    else if (CMD === 'topics') await cmdTopics(browser);
    else if (CMD === 'hotvideos') await cmdHotVideos(browser);
    else {
      const usage = fs.readFileSync(__filename, 'utf8').split('*/')[0]
        .replace(/^#![^\n]*\n/, '')
        .replace(/^\s*\/\*\*?/, '')
        .replace(/^\s*\*[ ]?/gm, '')
        .trim();
      console.log(usage);
      process.exit(1);
    }
  } finally {
    await browser.disconnect().catch(() => {});
  }
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
