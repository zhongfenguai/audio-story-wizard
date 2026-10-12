const { connect } = require('douyin-autopublish/lib/cdp.cjs');
const fs = require('fs');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
(async () => {
  const d = JSON.parse(fs.readFileSync('out/probe_video_src.json', 'utf8'));
  const url = d[0].media.find(m => /audio/.test(m.url)).url;
  const browser = await connect();
  const cookies = await browser.cookies();
  const ck = cookies.map(c => `${c.name}=${c.value}`).join('; ');
  await browser.disconnect();
  console.log('cookie 数:', cookies.length, '| 长度', ck.length);
  const h = { 'User-Agent': UA, 'Referer': 'https://www.douyin.com/', 'Cookie': ck, 'Range': 'bytes=0-262143' };
  const t = Date.now();
  const r = await fetch(url, { headers: h });
  const buf = Buffer.from(await r.arrayBuffer());
  console.log('HTTP', r.status, r.headers.get('content-type'), '| bytes', buf.length, '| ms', Date.now()-t);
  console.log('content-range:', r.headers.get('content-range'), '| accept-ranges:', r.headers.get('accept-ranges'));
  fs.writeFileSync('/tmp/dl_head.bin', buf);
  // 判断是不是合法 mp4: ftyp box
  const i = buf.indexOf('ftyp');
  console.log('ftyp 偏移:', i, '| 前 32 字节 hex:', buf.slice(0, 32).toString('hex'));
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
