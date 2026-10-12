/**
 * 只读探测：热榜 / 搜索 —— 接口与 DOM 两条路都试，看哪条不用签名也能拿到数据
 * 只读，不改任何东西。用法: node probe/read_probe.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

(async () => {
  const browser = await connect();
  const auth = await getAuthCookies(browser);
  log('AUTH_COOKIES', auth.length ? auth.map((c) => c.name).join(',') : 'NONE(未登录)');

  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  // ---------- 1) www.douyin.com 落地 + 同源 fetch 试探 ----------
  await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log('GOTO_HOME_FAIL', e.message));
  await sleep(4000);
  log('HOME_TITLE', await page.title().catch(() => '?'));
  log('HOME_URL', page.url());

  const candidates = [
    ['hot_min', '/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1&source=6'],
    ['hot_pc', '/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1&source=6&pc_client_type=1&version_code=170400&version_name=17.4.0&cookie_enabled=true&platform=PC&browser_name=Chrome&browser_version=120.0.0.0'],
  ];

  const fetchInPage = async (url, opts = {}) =>
    page.evaluate(async (u, o) => {
      try {
        const r = await fetch(u, { credentials: 'include', ...o });
        const t = await r.text();
        return { status: r.status, len: t.length, head: t.slice(0, 400) };
      } catch (e) { return { error: String(e).slice(0, 200) }; }
    }, url, opts);

  for (const [name, u] of candidates) {
    const r = await fetchInPage(u);
    log(`FETCH[${name}]`, JSON.stringify(r));
  }

  // ---------- 2) 热榜页面 DOM ----------
  await page.goto('https://www.douyin.com/hot', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log('GOTO_HOT_FAIL', e.message));
  await sleep(7000);
  const hot = await page.evaluate(() => {
    const items = [];
    for (const a of document.querySelectorAll('a[href]')) {
      const t = (a.innerText || '').trim();
      if (t && /hot|search|billboard|topic/i.test(a.getAttribute('href') || '')) {
        items.push({ text: t.slice(0, 60), href: (a.getAttribute('href') || '').slice(0, 90) });
      }
    }
    return {
      title: document.title,
      url: location.href,
      anchors: items.slice(0, 25),
      anchorCount: items.length,
      textHead: document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 1200),
    };
  });
  log('HOT_DOM', JSON.stringify(hot, null, 1).slice(0, 2500));
  fs.writeFileSync(path.join(OUT, 'probe_hot.html'), await page.content());

  // ---------- 3) 搜索页面 DOM ----------
  await page.goto('https://www.douyin.com/search/AI%E5%88%9B%E4%B8%9A?type=video', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log('GOTO_SEARCH_FAIL', e.message));
  await sleep(8000);
  const sr = await page.evaluate(() => {
    const links = [...document.querySelectorAll('a[href*="/video/"]')].map((a) => ({
      href: (a.getAttribute('href') || '').slice(0, 80),
      text: (a.innerText || '').trim().slice(0, 60),
    }));
    // 找卡片：包含播放/点赞数字的容器
    const cards = [...document.querySelectorAll('li, div')]
      .filter((el) => /^\d+(\.\d+)?[万w]?$/.test(((el.innerText || '').match(/\d+(\.\d+)?[万w]?/g) || []).slice(-1)[0] || ''))
      .length;
    return { title: document.title, url: location.href, videoLinks: links.slice(0, 12), videoLinkCount: links.length, cardish: cards, textHead: document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 1500) };
  });
  log('SEARCH_DOM', JSON.stringify(sr, null, 1).slice(0, 3000));
  fs.writeFileSync(path.join(OUT, 'probe_search.html'), await page.content());

  // 搜索接口试探
  const s = await fetchInPage('/aweme/v1/web/general/search/single/?keyword=AI%E5%88%9B%E4%B8%9A&search_channel=aweme_general&enable_history=1&search_source=tab_search&query_correct_type=1&is_filter_search=0&offset=0&count=10&device_platform=webapp&aid=6383&channel=channel_pc_web');
  log('FETCH[search]', JSON.stringify(s));

  await page.close();
  await browser.disconnect();
  log('PROBE_DONE');
})().catch((e) => { console.error('PROBE_FAILED', e.message); process.exit(1); });
