// 只读探针：逐条打开作品详情页，抓 aweme/detail 接口正文，提取 music 元信息。
// 用法：node probe/music_of_works.cjs <ids.json|逗号分隔id> [--limit 10]
// ids.json 形如 [{"aweme_id":"...","desc":"..."}]，也支持纯 id 数组。
const fs = require('fs');
const path = require('path');
const { connect } = require('../lib/cdp.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = process.argv[2];
if (!arg) { console.error('用法: node probe/music_of_works.cjs <ids.json|id,id> [--limit N]'); process.exit(1); }
const limit = (() => { const i = process.argv.indexOf('--limit'); return i >= 0 ? Number(process.argv[i + 1]) : 999; })();

let ids;
if (fs.existsSync(arg)) {
  const j = JSON.parse(fs.readFileSync(arg, 'utf8'));
  ids = j.map((x) => (typeof x === 'string' ? x : x.aweme_id));
} else {
  ids = arg.split(',').map((s) => s.trim()).filter(Boolean);
}

const OUT = path.join(__dirname, '..', 'out', 'benchmark', 'music_probe.json');

(async () => {
  const browser = await connect();
  const results = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
  for (const id of ids.slice(0, limit)) {
    if (results[id]) { console.log(`${id} cached -> ${results[id].music_title || results[id].error}`); continue; }
    const page = await browser.newPage();
    page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
    let bodies = [];
    try {
      const cdp = await page.target().createCDPSession();
      await cdp.send('Network.enable');
      cdp.on('Network.responseReceived', (e) => {
        if (/aweme\/detail/.test(e.response.url)) bodies.push({ url: e.response.url, requestId: e.requestId });
      });
      await page.goto(`https://www.douyin.com/video/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await sleep(7000);
      let rec = { aweme_id: id, error: 'no-detail-api' };
      for (const b of bodies.slice(0, 3)) {
        try {
          const r = await cdp.send('Network.getResponseBody', { requestId: b.requestId });
          const j = JSON.parse(r.body);
          const aw = j.aweme_detail || (j.aweme_list && j.aweme_list[0]);
          if (!aw) continue;
          const m = aw.music || {};
          rec = {
            aweme_id: id,
            author: aw.author && aw.author.nickname,
            desc: String(aw.desc || '').slice(0, 50),
            create_time: new Date((aw.create_time || 0) * 1000).toISOString().slice(0, 16),
            video_duration: aw.video && aw.video.duration,
            music_title: m.title,
            music_author: m.author,
            music_id_str: m.id_str,
            mid: m.mid,
            is_original: m.is_original,
            is_original_sound: m.is_original_sound,
            owner_nickname: m.owner_nickname,
            owner_id: m.owner_id,
            music_duration: m.duration,
            music_status: m.status,
            sec_uid: m.sec_uid,
            source_platform: m.source_platform,
            audition_duration: m.audition_duration,
          };
          break;
        } catch (e) { rec = { aweme_id: id, error: 'body:' + e.message.slice(0, 60) }; }
      }
      results[id] = rec;
      fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
      console.log(`${id} -> ${rec.error || (rec.music_title + ' | ' + rec.music_author)}`);
    } finally {
      await page.close().catch(() => {});
    }
  }
  console.log('saved', OUT, Object.keys(results).length);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
