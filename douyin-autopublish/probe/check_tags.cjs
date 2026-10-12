/**
 * 核实「话题引用」到底生效没有 —— 只读探针。
 *
 * 为什么需要它：作品文案里的 `#好书分享` 有两种命运：
 *   ① 真话题（可点、进话题流量池、可被搜索召回）  → 页面里是 <a href="/search/...#话题">
 *   ② 纯文本（只是一串字符，零分发作用）          → 页面里是普通文本节点
 * 两者在文案里长得**一模一样**，`work_list` 接口也不返回 `text_extra` / `cha_list`，
 * 所以只能开一次公开视频页，从 DOM 里数 <a href> 与文本节点来判。
 *
 * 用法:
 *   node probe/check_tags.cjs --account "示例账号" <aweme_id>
 *   node probe/check_tags.cjs --account "示例账号" --all      # 遍历 out/mine_live.json 里的作品
 *
 * 判据:
 *   HASHTAG_LINKED  n/n  → 话题全部是可点链接
 *   HASHTAG_PLAIN   n/n  → 全是纯文本（= 话题注入失败，文案里的 # 等于没写）
 *   HASHTAG_MIXED        → 部分链接部分纯文本
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage } = require('../lib/cdp.cjs');
const { OUT } = require('../lib/config.cjs');
const accounts = require('../lib/accounts.cjs');

accounts.requireExplicit();

const argv = process.argv.slice(2);
const all = argv.includes('--all');
const ids = argv.filter((a) => /^\d{15,}$/.test(a));

const fromFile = () => {
  const s = fs.readFileSync(path.join(OUT, 'mine_live.json'), 'utf8');
  const d = JSON.parse(s.slice(s.indexOf('{')));
  const find = (o) => {
    if (Array.isArray(o) && o.length && o[0] && o[0].aweme_id) return o;
    if (o && typeof o === 'object') for (const v of Object.values(o)) { const r = find(v); if (r) return r; }
    return null;
  };
  return (find(d) || []).map((x) => ({ id: String(x.aweme_id), play: x.play, desc: x.desc }));
};

(async () => {
  const list = ids.length ? ids.map((id) => ({ id })) : (all ? fromFile() : []);
  if (!list.length) {
    console.error('用法: node probe/check_tags.cjs --account "..." <aweme_id> | --all');
    process.exit(1);
  }

  const browser = await connect();
  const page = await getCreatorPage(browser, 'https://www.douyin.com/');

  for (const it of list) {
    const url = `https://www.douyin.com/video/${it.id}`;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await new Promise((r) => setTimeout(r, 2500));
    } catch (e) {
      console.log(`NAV_FAIL     ${it.id} ${String(e.message).slice(0, 60)}`);
      continue;
    }

    const r = await page.evaluate(() => {
      // ⚠️ 抖音详情页的描述块没有稳定的 data-e2e 钩子，容器的 innerText 也不以 <title> 开头，
      //    所以**不做容器定位**——改用一个更硬的特征：
      //    描述里的 hashtag 链接带 `source=pc_click_hashtag_feed`（来自视频详情页），
      //    而推荐流卡片的话题链接不带这个 source 值。全页扫 href 即可把两者分开。
      const links = [...document.querySelectorAll('a[href]')].map((a) => ({
        href: a.getAttribute('href') || '',
        text: (a.innerText || '').trim(),
      }));
      const descTags = links.filter((l) => /pc_click_hashtag/.test(l.href));
      const topicPages = links.filter((l) => /\/topic\/\d+/.test(l.href) && !/pc_click_hashtag/.test(l.href));
      const title = (document.title || '').replace(/\s*-\s*抖音\s*$/, '');
      const hashInDesc = [...new Set((title.match(/#[^\s#]+/g) || []))];
      const hashAnchors = [...new Set(descTags.map((l) => l.text || l.href))];
      return { title, descText: title, hashInDesc, hashAnchors, topicPages: topicPages.map((l) => l.href).slice(0, 4) };
    });

    const nText = r.hashInDesc.length;
    const nLink = r.hashAnchors.length;
    const verdict = nLink === 0 ? 'HASHTAG_PLAIN' : (nLink >= nText ? 'HASHTAG_LINKED' : 'HASHTAG_MIXED');
    console.log('--------------------------------------------------');
    console.log(`ID           ${it.id}${it.play !== undefined ? '  play=' + it.play : ''}`);
    console.log('DESC_TEXT    ' + JSON.stringify(r.descText.slice(0, 200)));
    console.log('HASH_IN_DESC ' + JSON.stringify(r.hashInDesc));
    console.log('HASH_ANCHORS ' + JSON.stringify(r.hashAnchors));
    console.log('TOPIC_PAGES  ' + JSON.stringify(r.topicPages));
    console.log(`${verdict}  ${nLink}/${nText}`);
  }

  await browser.disconnect();
  process.exit(0);
})().catch((e) => { console.error('CHECK_TAGS_FAILED', e.message); process.exit(1); });
