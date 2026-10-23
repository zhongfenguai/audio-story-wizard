/**
 * 只读:下载对标账号的封面(全部)与选定样本视频(用于拆解剪辑)。
 * 约束:只读,仅公开媒体,只用于本地分析。
 * 用法: node probe/bench_download.cjs --meta FILE --out DIR [--videos id1,id2,...] [--covers all]
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const args = process.argv.slice(2);
const get = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const metaFile = get('--meta');
const outDir = get('--out');
const videoIds = (get('--videos', '') || '').split(',').filter(Boolean);
const wantCovers = args.includes('--covers');

const rows = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
fs.mkdirSync(path.join(outDir, 'covers'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'videos'), { recursive: true });

function dl(url, dest) {
  return new Promise((res) => {
    if (!url) return res({ ok: false, err: 'no url' });
    if (fs.existsSync(dest) && fs.statSync(dest).size > 2000) return res({ ok: true, cached: true });
    // 抖音 CDN 对 douyinvod 视频直链要求带 Referer/UA,否则 403
    const H = [
      '-H', 'Referer: https://www.douyin.com/',
      '-H', 'User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
    ];
    execFile('curl', ['-sL', '--max-time', '180', ...H, '-o', dest, url], (e) => {
      if (e) return res({ ok: false, err: e.message });
      const sz = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
      res({ ok: sz > 2000, size: sz });
    });
  });
}

(async () => {
  if (wantCovers) {
    let i = 0;
    const tasks = rows.map((r) => async () => {
      const dest = path.join(outDir, 'covers', `${r.date.slice(0, 10)}_${r.id}.jpg`);
      const res = await dl(r.cov, dest);
      i++;
      if (i % 10 === 0) console.log(`  covers ${i}/${rows.length}`);
      return { id: r.id, dest, ...res };
    });
    // 限并发 4
    const results = [];
    const running = new Set();
    for (const t of tasks) {
      const p = t().then((r) => { running.delete(p); return r; });
      running.add(p); results.push(p);
      if (running.size >= 4) await Promise.race(running);
    }
    const all = await Promise.all(results);
    console.log(`封面: 成功 ${all.filter((x) => x.ok).length}/${all.length}`);
  }

  for (const id of videoIds) {
    const r = rows.find((x) => x.id === id);
    if (!r) { console.log(`跳过 ${id} (meta 里没有)`); continue; }
    const dest = path.join(outDir, 'videos', `${r.date.slice(0, 10)}_${r.dur}s_${r.digg}赞_${id}.mp4`);
    const res = await dl(r.play, dest);
    console.log(`视频 ${id}: ${res.ok ? 'OK ' + (res.size / 1e6).toFixed(1) + 'MB' : 'FAIL ' + res.err}`);
  }
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
