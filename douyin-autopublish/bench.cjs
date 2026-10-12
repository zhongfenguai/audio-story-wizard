/**
 * 对标深看 —— 把一条抖音视频"拿下来"，交给 AI 深读
 *
 * 只读:不改动账号任何状态(不点赞/不评论/不关注/不发布)。
 * 原理:抖音 Web 用 DASH,画面与声音是两条独立 mp4。我们在已登录浏览器里
 *      打开视频页,用 CDP 抓出这两条 CDN 直链,再用浏览器 cookie 直接下载。
 *
 * 用法:
 *   node bench.cjs grab <aweme_id> [<aweme_id> ...] [--every 60] [--keep-src]
 *   node bench.cjs grab --url https://www.douyin.com/video/<aweme_id>
 *
 * 产出(out/deep/<aweme_id>/):
 *   audio.m4a   原始音轨(喂 ASR)
 *   video.mp4   原始视频轨
 *   full.mp4    音视频合流(可回看)
 *   audio.wav   16k 单声道(ASR 直读)
 *   frames/     抽帧
 *   meta.json   页面/网络侧能拿到的全部元数据
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { connect } = require('./lib/cdp.cjs');
const { ROOT } = require('./lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';

const argv = process.argv.slice(2);
const CMD = argv[0];
const flag = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(`--${name}`);

function ids() {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') {
      const m = String(argv[++i] || '').match(/video\/(\d{6,})/);
      if (m) out.push(m[1]);
    } else if (a === '--every' || a === '--out') {
      i++;
    } else if (/^\d{6,}$/.test(a)) {
      out.push(a);
    }
  }
  return [...new Set(out)];
}

function ff(args, label) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${label} 失败: ${(r.stderr || '').trim().slice(0, 400)}`);
}

async function download(url, dest, cookie) {
  const t = Date.now();
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://www.douyin.com/', Cookie: cookie },
  });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  const { pipeline } = require('stream/promises');
  const { Readable } = require('stream');
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
  const size = fs.statSync(dest).size;
  return { file: path.basename(dest), bytes: size, declared: total, ms: Date.now() - t };
}

/** 打开视频页,抓 DASH 音视频直链 + 页面元数据 */
async function capture(browser, awemeId) {
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');

  const media = [];
  const apis = [];
  cdp.on('Network.responseReceived', (e) => {
    const { url, mimeType, status } = e.response;
    if (/^video\//.test(mimeType || '') && /douyinvod/.test(url)) {
      const key = url.split('?')[0];
      if (!media.some((m) => m.key === key)) media.push({ key, url, mimeType, status });
    }
    if (/aweme\/detail|aweme\/v1\/web\/aweme|aweme\/post/.test(url)) {
      apis.push({ url, requestId: e.requestId });
    }
  });

  await page.goto(`https://www.douyin.com/video/${awemeId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(9000);

  // 点一下播放,确保音频轨也被请求(DASH 按需拉流)
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) { v.muted = true; v.play().catch(() => {}); }
  }).catch(() => {});
  await sleep(4000);

  const pageMeta = await page.evaluate(() => {
    const txt = (sel) => { const e = document.querySelector(sel); return e ? e.textContent.trim() : null; };
    const v = document.querySelector('video');
    return {
      docTitle: document.title,
      desc: txt('h1') || txt('[data-e2e="video-desc"]'),
      author: txt('[data-e2e="video-author-name"]') || txt('.account-name'),
      duration: v ? v.duration : null,
      w: v ? v.videoWidth : null,
      h: v ? v.videoHeight : null,
      videoSrc: v ? v.currentSrc || v.src : null,
      url: location.href,
    };
  }).catch(() => ({}));

  const apiBodies = [];
  for (const a of apis.slice(0, 4)) {
    try {
      const r = await cdp.send('Network.getResponseBody', { requestId: a.requestId });
      const body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
      apiBodies.push({ url: a.url, len: body.length, body: body.slice(0, 400000) });
    } catch { /* body 可能已丢弃 */ }
  }

  await page.close().catch(() => {});
  return { awemeId, pageMeta, media, apiBodies };
}

/**
 * 从 Vision 的逐条观测里抽出**字幕**,而不是画面里的背景文字。
 *
 * 依据:实测衣服/招牌上的英文在裁切带上方(y≈0.73~0.88),字幕块在下方(y≈0.46~0.60)。
 * 所以规则是:含中文的观测一律保留;不含中文的只有在贴着中文字块时才保留(那是英文对照行)。
 * 整帧都没有中文 → 这帧不可靠,交给上层向前填充。
 */
/**
 * 找字幕的主带 —— 汉字观测的 y 分布直方图取峰值。
 * 视频里的字幕永远在同一高度,而封面字/招牌/衣服字是飘的,峰值天然分得开。
 */
function pickSubtitleBand(rows) {
  const ys = [];
  let total = 0;
  for (const row of rows) {
    for (const o of row.obs || []) {
      if (!o.box) continue;
      total += 1;
      if (/[\u4e00-\u9fff]/.test(o.text || '')) ys.push(o.box[1]);
    }
  }
  if (ys.length < 20) return null;
  const bins = new Map();
  for (const y of ys) {
    const b = Math.round(y / 0.02);
    bins.set(b, (bins.get(b) || 0) + 1);
  }
  let best = null;
  for (const [b, n] of bins) if (!best || n > best.n) best = { b, n };
  const center = best.b * 0.02;
  // 带内覆盖中文行,并向下延伸以容纳其下的英文对照行
  const lo = center - 0.20;
  const hi = center + 0.08;
  const hits = ys.filter((y) => y >= lo && y <= hi).length;
  return { center, lo, hi, hits, total, cjk: ys.length };
}

function extractSubtitle(row, band) {
  const obs = Array.isArray(row.obs) ? row.obs : null;
  const fallback = { text: (row.text || '').trim(), conf: row.conf || 0, kept: 0, dropped: 0 };
  if (!obs || !obs.length) return fallback;

  const hasCjk = (t) => /[\u4e00-\u9fff]/.test(t || '');
  // 有带就用带:位置比置信度可靠
  const scoped = band
    ? obs.filter((o) => o.box && o.box[1] >= band.lo && o.box[1] <= band.hi)
    : obs;
  const cjk = scoped.filter((o) => hasCjk(o.text));
  if (!cjk.length) return { text: '', conf: 0, kept: 0, dropped: obs.length };

  const ys = cjk.map((o) => (o.box ? o.box[1] : 0.5));
  const lo = Math.min(...ys) - 0.25;
  const hi = Math.max(...ys) + 0.08;
  const kept = scoped.filter((o) => hasCjk(o.text) || (o.box && o.box[1] >= lo && o.box[1] <= hi));

  const text = kept.map((o) => o.text).join(' ').replace(/\s+/g, ' ').trim();
  const conf = kept.reduce((sum, o) => sum + (o.conf || 0), 0) / kept.length;
  return { text, conf, kept: kept.length, dropped: obs.length - kept.length };
}

/** 从 detail 接口正文里挖出结构化元数据 */
function digMeta(apiBodies) {
  for (const b of apiBodies) {
    try {
      const j = JSON.parse(b.body);
      const aw = j.aweme_detail || (j.aweme_list && j.aweme_list[0]);
      if (!aw) continue;
      return {
        aweme_id: aw.aweme_id,
        desc: aw.desc,
        create_time: aw.create_time,
        duration_ms: aw.video && aw.video.duration,
        author: aw.author && { uid: aw.author.uid, sec_uid: aw.author.sec_uid, nick: aw.author.nickname, fans: aw.author.follower_count },
        stats: aw.statistics,
        music: aw.music && { title: aw.music.title, author: aw.music.author, duration: aw.music.duration },
        text_extra: (aw.text_extra || []).map((t) => t.hashtag_name).filter(Boolean),
        cover: aw.video && aw.video.cover && aw.video.cover.url_list && aw.video.cover.url_list[0],
      };
    } catch { /* 非 JSON,跳过 */ }
  }
  return null;
}

async function grab(browser, awemeId) {
  const dir = path.join(ROOT, 'out', 'deep', awemeId);
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });

  console.log(`\n=== ${awemeId}`);
  console.log('  [1/5] 抓流地址…');
  const cap = await capture(browser, awemeId);
  // 抖音 Web 有两种发放方式,必须都支持:
  //   dash        —— 画面/声音是两条独立 mp4(长视频常见)
  //   progressive —— 单个 mp4 直链(短视频常见,currentSrc 就是它)
  const audio = cap.media.find((m) => /media-audio/.test(m.url));
  const video = cap.media.find((m) => /media-video/.test(m.url));
  const rawSrc = cap.pageMeta.videoSrc || '';
  const progressive = /^https?:/.test(rawSrc) && /douyinvod|douyin/.test(rawSrc) ? rawSrc : null;
  const mode = audio && video ? 'dash' : progressive ? 'progressive' : null;
  if (!mode) throw new Error('没抓到可下载的媒体地址(既非 DASH 也无直链 MP4)');
  console.log(`        流模式: ${mode}`);

  const meta = { ...cap.pageMeta, deep: digMeta(cap.apiBodies), capturedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ meta, media: cap.media.map((m) => m.key) }, null, 1));
  console.log(`  元数据: 时长 ${meta.duration}s | ${meta.deep ? meta.deep.desc : meta.desc}`);
  if (meta.deep && meta.deep.stats) {
    console.log(`  互动: 赞 ${meta.deep.stats.digg_count} 评 ${meta.deep.stats.comment_count} 藏 ${meta.deep.stats.collect_count} 转 ${meta.deep.stats.share_count}`);
  }

  const cookies = (await browser.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const full = path.join(dir, 'full.mp4');

  if (mode === 'dash') {
    console.log('  [2/5] 下载音轨…');
    const a = await download(audio.url, path.join(dir, 'audio.m4a'), cookies);
    console.log(`        ${(a.bytes / 1e6).toFixed(1)} MB / ${a.ms} ms`);
    console.log('  [3/5] 下载视频轨…');
    const v = await download(video.url, path.join(dir, 'video.mp4'), cookies);
    console.log(`        ${(v.bytes / 1e6).toFixed(1)} MB / ${v.ms} ms`);
    ff(['-i', path.join(dir, 'video.mp4'), '-i', path.join(dir, 'audio.m4a'), '-c', 'copy', full], '合流');
  } else {
    console.log('  [2/5] 下载单文件 MP4…');
    const d = await download(progressive, full, cookies);
    console.log(`        ${(d.bytes / 1e6).toFixed(1)} MB / ${d.ms} ms`);
    console.log('  [3/5] 无需合流(单文件自带音轨)');
  }

  console.log('  [4/5] 转 16k 单声道 wav(喂 ASR)…');
  ff(['-i', full, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', path.join(dir, 'audio.wav')], '转 wav');

  console.log('  [5/5] 抽帧…');
  let n = 0;
  if (!has('no-frames')) {
    const every = Number(flag('every', 60));
    ff(['-i', full, '-vf', `fps=1/${every}`, '-q:v', '3', path.join(dir, 'frames', 'f_%04d.jpg')], '抽帧');
    n = fs.readdirSync(path.join(dir, 'frames')).length;
    console.log(`        每 ${every}s 一帧,共 ${n} 帧`);
  }

  const manifest = { aweme_id: awemeId, dir, mode, frames: n, wav: 'audio.wav', at: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  return manifest;
}

/**
 * 读字幕 —— 把烧录在画面底部的字幕条 OCR 成带时间戳的逐字稿
 * 不需要浏览器,也不需要装任何 ASR:用 macOS 自带 Vision(见 ocr.swift)
 */
async function readSubtitles(awemeId) {
  const dir = path.join(ROOT, 'out', 'deep', awemeId);
  const full = path.join(dir, 'full.mp4');
  const src = fs.existsSync(full) ? full : path.join(dir, 'video.mp4');
  if (!fs.existsSync(src)) throw new Error('先跑 `bench.cjs grab`');
  const metaRaw = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).meta;
  const w = metaRaw.w || 960;
  const h = metaRaw.h || 720;

  const fps = Number(flag('fps', 2));
  // 默认只裁底部字幕带(实测:正文落在 y≈0.72h~0.91h)
  const crop = flag('crop', `${w}:${Math.round(h * 0.19)}:0:${Math.round(h * 0.72)}`);
  const strip = path.join(dir, 'strip');
  fs.rmSync(strip, { recursive: true, force: true });
  fs.mkdirSync(strip, { recursive: true });

  console.log(`\n=== ${awemeId} 读字幕`);
  ff(['-i', src, '-vf', `fps=${fps},crop=${crop}`, '-q:v', '2', path.join(strip, 'c_%05d.png')], '裁字幕条');
  const files = fs.readdirSync(strip).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(strip, f));
  console.log(`  抽字幕条 ${files.length} 张 @${fps}fps  crop=${crop}`);

  const ocrBin = path.join(ROOT, 'bin', 'ocr');
  if (!fs.existsSync(ocrBin)) throw new Error(`缺 OCR 二进制,先编译: swiftc -O -o bin/ocr ocr.swift`);
  const rows = [];
  const B = 400;
  const t0 = Date.now();
  for (let i = 0; i < files.length; i += B) {
    const r = spawnSync(ocrBin, ['zh-Hans,en-US', ...files.slice(i, i + B)], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`OCR 失败: ${(r.stderr || '').slice(0, 200)}`);
    rows.push(...JSON.parse(r.stdout));
  }
  fs.writeFileSync(path.join(dir, 'ocr_raw.json'), JSON.stringify(rows));

  // 字幕带定位:字幕在全片占**稳定的 y**,画面里的封面字/衣服字位置是飘的。
  // 先在全体观测上做主带,再只保留带内的观测 —— 这比调置信度阈值可靠得多。
  const band = pickSubtitleBand(rows);
  if (band) {
    console.log(`  字幕带 y=${band.center.toFixed(2)}(带内 ${band.hits}/${band.total} 条观测)`);
  } else {
    console.log('  ⚠ 未能定位字幕带,退回全量识别结果');
  }
  const filtered = rows.map((row) => extractSubtitle(row, band));
  console.log(`  OCR 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // 空帧向前填充(转场会漏),再合并连续同文本
  let last = '';
  const filled = filtered.map((r, i) => {
    const text = (r.text || '').trim();
    if (text) last = text;
    return { t: i / fps, text: text || last, conf: r.conf || 0, own: !!text };
  });
  const raw = [];
  for (const f of filled) {
    if (!f.text) continue;
    const cur = raw[raw.length - 1];
    if (cur && cur.text === f.text) { cur.end = +(f.t + 1 / fps).toFixed(2); cur.n++; cur.conf = Math.max(cur.conf, f.conf); }
    else raw.push({ start: +f.t.toFixed(2), end: +(f.t + 1 / fps).toFixed(2), text: f.text, n: 1, conf: f.conf });
  }

  // 三次清洗:
  //  a) 转场帧会把上一句"回声"出来(只出现 1~2 帧且低置信) -> 丢
  //  b) 其上一步的片段残影(是前一句的子串且很短) -> 丢
  //  c) 数字被 OCR 成 "5,000" / "3.000" -> 还原
  const clean = [];
  const cjk = (t) => t.replace(/[^\u4e00-\u9fff]/g, '');
  // 碎片合并:OCR 会把完整句认成残片(如"才能写山" vs "才能写出这样通透的文字"),
  // 残片不是完整句的子串,靠 includes 抓不住 —— 改用前若干字的前缀比对。
  const head = (t, n = 4) => cjk(t).slice(0, n);
  const fragmentOf = (shortText, longText) => {
    const a = cjk(shortText); const b = cjk(longText);
    if (!a || !b) return false;
    if (a.length >= b.length) return false;
    if (b.includes(a)) return true;
    const h = head(a);
    return h.length >= 4 && b.includes(h);
  };
  for (const s of raw) {
    // 不再用"低置信 + 短"当噪声判据:实测它把整段真字幕(conf 0.45)吃掉了。
    // 现在噪声已在 extractSubtitle 里按结构滤掉,这里只留一个极低的兜底。
    if (cjk(s.text).length < 2 && !/[A-Za-z]{3,}/.test(s.text)) continue;
    if (s.n <= 1 && s.conf < 0.2) continue;
    const prev = clean[clean.length - 1];
    if (!prev) { clean.push(s); continue; }
    // 中英双语字幕的英文部分 OCR 会抖动,用"仅取中文"的指纹判断是否同一句
    const k = cjk(s.text);
    const pk = cjk(prev.text);
    if (prev.text === s.text || (k && k === pk)) {
      prev.end = s.end; prev.n += s.n;
      if (s.text.length > prev.text.length) prev.text = s.text;
      continue;
    }
    if (s.n <= 3 && (prev.text.includes(s.text) || (k && pk.includes(k)) || fragmentOf(s.text, prev.text))) continue;
    if (prev.n <= 3 && (s.text.includes(prev.text) || (k && k.includes(pk)) || fragmentOf(prev.text, s.text))) { clean[clean.length - 1] = s; continue; }
    clean.push(s);
  }
  for (const s of clean) s.text = s.text.replace(/(\d)[,.](\d{3})/g, '$1$2');

  const hms = (t) => {
    const s = Math.floor(t);
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, '0')).join(':');
  };
  const srt = clean.map((s, i) => `${i + 1}\n${hms(s.start)},000 --> ${hms(s.end)},000\n${s.text}\n`).join('\n');
  const plain = clean.map((s) => s.text).join('');
  const dur = metaRaw.duration || (clean.length ? clean[clean.length - 1].end : 0);

  fs.writeFileSync(path.join(dir, 'subtitle.json'), JSON.stringify(clean, null, 1));
  fs.writeFileSync(path.join(dir, 'subtitle.srt'), srt);
  fs.writeFileSync(path.join(dir, 'script.txt'), plain);
  // 字幕条是中间产物(2522 张 ≈ 200MB/条),批量跑会爆盘 -> 默认清掉
  if (!has('keep-strip')) fs.rmSync(strip, { recursive: true, force: true });

  const density = clean.length / (dur / 60);
  console.log(`  字幕段 ${clean.length} 条 | 纯文稿 ${plain.length} 字 | 平均 ${density.toFixed(1)} 段/分钟`);
  console.log(`  语速粗估 ${(plain.length / (dur / 60)).toFixed(0)} 字/分钟`);
  if (plain.length < dur / 60 * 20) {
    console.log('  ⚠️ 文本密度偏低:这条视频可能没有烧录字幕,需要走 ASR');
  } else {
    console.log(`  样张: ${clean.slice(0, 3).map((s) => `${hms(s.start)} ${s.text}`).join(' | ')}`);
  }
  return { awemeId, segments: clean.length, chars: plain.length, dir };
}

/**
 * 关注页信息流 —— 你关注的号最近发了什么(对标池的入口)
 * 只读:只加载 /follow 页面,不产生任何写操作。
 */
async function feed(browser) {
  const page = await browser.newPage();
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');

  let target = null;
  cdp.on('Network.responseReceived', (e) => {
    if (/\/aweme\/v1\/web\/follow\/feed\//.test(e.response.url)) target = e.requestId;
  });

  await page.goto('https://www.douyin.com/follow', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await sleep(9000);
  for (let i = 0; i < Number(flag('scroll', 2)); i++) {
    await page.evaluate(() => { const s = document.scrollingElement || document.documentElement; s.scrollTop = s.scrollHeight; }).catch(() => {});
    await sleep(5000);
  }

  const items = [];
  if (target) {
    const r = await cdp.send('Network.getResponseBody', { requestId: target });
    const body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
    const j = JSON.parse(body);
    for (const d of j.data || []) {
      const a = d.aweme;
      if (!a) continue;
      items.push({
        aweme_id: a.aweme_id,
        desc: (a.caption || a.desc || '').replace(/\s+/g, ' ').slice(0, 90),
        author: a.author && a.author.nickname,
        sec_uid: a.author && a.author.sec_uid,
        create_time: a.create_time ? new Date(a.create_time * 1000).toISOString().slice(0, 19).replace('T', ' ') : null,
        duration_s: a.video && a.video.duration ? Math.round(a.video.duration / 1000) : null,
        digg: a.statistics && a.statistics.digg_count,
        comment: a.statistics && a.statistics.comment_count,
        collect: a.statistics && a.statistics.collect_count,
        share: a.statistics && a.statistics.share_count,
        play: a.statistics && a.statistics.play_count,
        hashtags: (a.text_extra || []).map((t) => t.hashtag_name).filter(Boolean),
      });
    }
  }
  await page.close().catch(() => {});

  const outDir = path.join(ROOT, 'out', 'deep');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'feed.json'), JSON.stringify(items, null, 1));
  console.log(`\n=== 关注页信息流: ${items.length} 条`);
  for (const it of items.slice(0, Number(flag('limit', 15)))) {
    const m = Math.floor((it.duration_s || 0) / 60);
    console.log(`  ${it.aweme_id}  ${String(m).padStart(2)}m  ${String(it.digg || 0).padStart(7)}赞  藏${String(it.collect || 0).padStart(6)}  ${it.author} | ${it.desc.slice(0, 40)}`);
  }
  console.log(`\n已存 out/deep/feed.json`);
  return items;
}

(async () => {
  if (!['grab', 'read', 'feed'].includes(CMD)) {
    console.log(`用法:
  node bench.cjs feed [--limit 15] [--scroll 2]                # 关注页最近在发什么(对标池)
  node bench.cjs grab <aweme_id|--url ...> [--every 60]        # 抓视频(音轨+画面+抽帧)
  node bench.cjs read <aweme_id> [--fps 2] [--crop w:h:x:y]    # 读烧录字幕 -> 逐字稿`);
    process.exit(CMD ? 1 : 0);
  }

  if (CMD === 'feed') {
    const browser = await connect();
    await feed(browser);
    await browser.disconnect();
    return;
  }

  const list = ids();
  if (!list.length) { console.error('没给 aweme_id'); process.exit(1); }

  if (CMD === 'read') {
    for (const id of list) {
      try { await readSubtitles(id); } catch (e) { console.error(`  ✗ ${id} ${e.message}`); }
    }
  } else {
    const browser = await connect();
    for (const id of list) {
      try { await grab(browser, id); } catch (e) { console.error(`  ✗ ${id} ${e.message}`); }
    }
    await browser.disconnect();
  }
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
