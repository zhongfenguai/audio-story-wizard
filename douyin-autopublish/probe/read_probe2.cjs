/**
 * 只读探测 2：搜索 + 创作者中心「我的作品」
 * 结果写 out/probe2_search.json / out/probe2_works.json，不打印大段内容
 * 用法: node probe/read_probe2.cjs
 */
const fs = require('fs');
const path = require('path');
const { connect, getAuthCookies } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const save = (name, obj) => {
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj, null, 1));
  log('SAVED', name, `${JSON.stringify(obj).length} bytes`);
};

(async () => {
  const browser = await connect();
  log('AUTH', (await getAuthCookies(browser)).map((c) => c.name).join(',') || 'NONE');
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  // ============ A) 搜索 ============
  const kw = 'AI创业';
  await page.goto(`https://www.douyin.com/search/${encodeURIComponent(kw)}?type=video`,
    { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log('SEARCH_GOTO_FAIL', e.message));
  await sleep(9000);
  const search = await page.evaluate(() => {
    const links = [...document.querySelectorAll('a[href*="/video/"]')].map((a) => ({
      href: a.getAttribute('href'), text: (a.innerText || '').trim().slice(0, 80),
    }));
    // 采样若干个候选"卡片"容器，看哪个含播放量/作者
    const sample = [...document.querySelectorAll('div,li')]
      .filter((el) => /\/video\//.test(el.innerHTML || '') && (el.innerText || '').length > 20 && (el.innerText || '').length < 400)
      .slice(0, 6)
      .map((el) => ({ tag: el.tagName, cls: el.className, text: (el.innerText || '').replace(/\n+/g, ' | ').slice(0, 220) }));
    return {
      title: document.title, url: location.href,
      videoLinkCount: links.length, links: links.slice(0, 8),
      sample, textHead: document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 900),
    };
  });
  save('probe2_search.json', search);

  // 搜索接口试探（带 a_bogus 与否）
  const api = await page.evaluate(async () => {
    const paths = [
      '/aweme/v1/web/general/search/single/?keyword=AI%E5%88%9B%E4%B8%9A&search_channel=aweme_general&enable_history=1&search_source=tab_search&query_correct_type=1&is_filter_search=0&offset=0&count=10&device_platform=webapp&aid=6383&channel=channel_pc_web',
      '/aweme/v1/web/search/item/?keyword=AI%E5%88%9B%E4%B8%9A&offset=0&count=10&device_platform=webapp&aid=6383&channel=channel_pc_web',
    ];
    const out = {};
    for (const p of paths) {
      try {
        const r = await fetch(p, { credentials: 'include' });
        const t = await r.text();
        out[p.slice(0, 40)] = { status: r.status, len: t.length, head: t.slice(0, 300) };
      } catch (e) { out[p.slice(0, 40)] = { error: String(e).slice(0, 150) }; }
    }
    return out;
  });
  save('probe2_search_api.json', api);

  // ============ B) 创作者中心：我的作品 ============
  await page.goto('https://creator.douyin.com/creator-micro/content/manage',
    { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => log('MANAGE_GOTO_FAIL', e.message));
  await sleep(9000);
  const works = await page.evaluate(() => {
    const rows = [];
    for (const tr of document.querySelectorAll('tr')) {
      const t = (tr.innerText || '').replace(/\s+/g, ' ').trim();
      if (t) rows.push(t.slice(0, 200));
    }
    // 作品卡片（列表视图可能是 div）
    const cards = [...document.querySelectorAll('div')]
      .filter((el) => /作品|播放|点赞|评论/.test(el.innerText || '') && (el.innerText || '').length < 300 && (el.innerText || '').length > 30)
      .slice(0, 8).map((el) => ({ cls: el.className, t: (el.innerText || '').replace(/\n+/g, ' | ').slice(0, 200) }));
    return {
      url: location.href, title: document.title,
      tableRows: rows.slice(0, 12), rowCount: rows.length,
      cards, textHead: document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 1500),
    };
  });
  save('probe2_works.json', works);
  fs.writeFileSync(path.join(OUT, 'probe2_manage.html'), await page.content());

  // 创作者中心接口试探
  const capi = await page.evaluate(async () => {
    const paths = [
      '/aweme/v1/creator/pc/work/list/?cursor=0&count=10&status=0',
      '/aweme/v1/creator/item/list/?cursor=0&count=10',
      '/creator-micro/content/manage?tab=video',
    ];
    const out = {};
    for (const p of paths) {
      try {
        const r = await fetch(p, { credentials: 'include' });
        const t = await r.text();
        out[p.slice(0, 45)] = { status: r.status, len: t.length, head: t.slice(0, 300) };
      } catch (e) { out[p.slice(0, 45)] = { error: String(e).slice(0, 150) }; }
    }
    return out;
  });
  save('probe2_works_api.json', capi);

  await page.close();
  await browser.disconnect();
  log('PROBE2_DONE');
})().catch((e) => { console.error('PROBE2_FAILED', e.message); process.exit(1); });
