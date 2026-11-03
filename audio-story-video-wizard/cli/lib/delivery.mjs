/**
 * `glm deliver` —— 交付审核页（renders/delivery.html）。
 *
 * 2026-10-24 用户裁决：每集跑完完整制作后出一个交付页 HTML，集中展示
 * 成片、发布面（文案/标签）、文稿与机检、配音与 BGM、素材、封面、引文核验，
 * 方便人工审核，不用在目录里翻文件。
 *
 * 纪律：
 *   1. 只读不写（唯一产物是 delivery.html 本身）；数据全部来自集内文件与
 *      parseScript/validateScript/readBgmManifest 的单一口径，不另算一套。
 *   2. 文件引用一律用相对路径（页面住在 renders/ 下），页面随集走、不内嵌大文件。
 *   3. 缺什么就显示"缺失"，不假装存在；preview/母带/封面按存在性展示。
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadEpisode, deriveBudget, buildTags } from './project.mjs';
import { parseScript, validateScript, cjkCount } from './text.mjs';
import { readBgmManifest, resolveBgmRef } from './bgm.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rel = (from, to) => path.relative(path.dirname(from), to).split(path.sep).join('/');
const fmtBytes = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)}MB` : `${Math.round(n / 1e3)}KB`);

function fileCard(p, pagePath, { label, tag = 'img', poster = '' } = {}) {
  if (!fs.existsSync(p)) return `<div class="card missing">${esc(label)}<span>缺失</span></div>`;
  const src = rel(pagePath, p);
  const size = fmtBytes(fs.statSync(p).size);
  if (tag === 'video') {
    const posterSrc = poster && fs.existsSync(poster) ? ` poster="${rel(pagePath, poster)}"` : '';
    return `<figure class="card"><video src="${src}"${posterSrc} controls preload="metadata"></video><figcaption>${esc(label)} · ${size}</figcaption></figure>`;
  }
  if (tag === 'audio') {
    return `<figure class="card audio"><figcaption>${esc(label)} · ${size}</figcaption><audio src="${src}" controls preload="none"></audio></figure>`;
  }
  return `<figure class="card"><img src="${src}" loading="lazy" alt="${esc(label)}"><figcaption>${esc(label)} · ${size}</figcaption></figure>`;
}

/** 文案摘录位置：每句来自哪个节拍（如「节拍 1/4/5」）。 */
function captionBeatMap(script, caption) {
  const sentences = caption.split(/[。！？!?]/).map((s) => s.trim()).filter(Boolean);
  const norm = (s) => s.replace(/[，、,；;\s]/g, '');
  const at = [];
  for (const sent of sentences) {
    const hit = script.beats.find((b) => norm(b.text).includes(norm(sent)));
    if (hit) at.push(hit.index);
  }
  return [...new Set(at)];
}

export function buildDeliveryPage(root, renderInfo = {}) {
  const episode = loadEpisode(root);
  if (!episode) throw new Error(`找不到 episode.yaml（在 ${root}）`);
  const stem = episode.episode || path.basename(root);
  const pagePath = path.join(root, 'renders', 'delivery.html');
  const scriptFile = path.join(root, 'SCRIPT.md');
  const script = fs.existsSync(scriptFile)
    ? parseScript(fs.readFileSync(scriptFile, 'utf8'))
    : { meta: {}, beats: [], narration: '', chars: 0 };
  const budget = deriveBudget(episode);
  const verdict = script.beats.length ? validateScript(script, episode, budget) : { errors: ['SCRIPT.md 缺失'], warnings: [], stats: {} };

  // BGM 定位
  const bgmRef = episode.audio?.bgm?.track;
  let bgmEntry = null;
  if (bgmRef) {
    try {
      bgmEntry = readBgmManifest().tracks.find((t) => resolveBgmRef(null, t.track_ref) === resolveBgmRef(root, bgmRef)) || null;
    } catch { /* 清单缺失时仍展示 episode 配置 */ }
  }

  const caption = String(script.meta['文案'] || '').trim();
  const captionStats = caption
    ? { chars: cjkCount(caption), sentences: caption.split(/[。！？!?]/).filter((s) => s.trim()).length, beats: captionBeatMap(script, caption) }
    : null;
  const quotes = script.narration.match(/「[^」]+」/g) || [];

  const materials = [];
  for (const dir of ['visual/images', 'visual/clips']) {
    const d = path.join(root, dir);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d).sort()) {
      if (/\.(mp4|mov)$/i.test(f)) materials.push({ p: path.join(d, f), label: `${dir}/${f}`, tag: 'video' });
      else if (/\.(png|jpe?g|webp)$/i.test(f)) materials.push({ p: path.join(d, f), label: `${dir}/${f}`, tag: 'img' });
    }
  }

  const s = verdict.stats || {};
  const rows = (arr) => arr.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('');
  const html = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>交付审核 — ${esc(episode.title || stem)}</title>
<style>
:root{color-scheme:dark}
body{margin:0;background:#14171c;color:#dfe4ea;font:14px/1.7 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:1060px;margin:0 auto;padding:28px 20px 80px}
h1{font-size:22px;margin:0 0 4px} h2{font-size:16px;margin:36px 0 12px;padding-bottom:8px;border-bottom:1px solid #2a3038;color:#9fc7e8}
.meta{color:#8b95a3;font-size:13px}
table{border-collapse:collapse;width:100%;margin:8px 0}
th,td{border:1px solid #2a3038;padding:6px 10px;text-align:left;vertical-align:top}
th{width:130px;color:#8b95a3;font-weight:500;background:#1a1e25}
.tags span{display:inline-block;background:#1f2937;border:1px solid #334155;border-radius:99px;padding:1px 10px;margin:2px 4px 2px 0;font-size:13px}
.caption{background:#1c2417;border:1px solid #33472e;border-radius:10px;padding:12px 14px;margin:8px 0;font-size:15px}
.warn,.err,.ok{border-radius:8px;padding:6px 12px;margin:4px 0;font-size:13px}
.warn{background:#2b2413;border:1px solid #55461c;color:#e8c877}
.err{background:#2d1517;border:1px solid #5c2026;color:#ef9a9a}
.ok{background:#15251c;border:1px solid #1f4a30;color:#8fd6a8}
.beat{margin:10px 0;padding:10px 14px;background:#1a1e25;border-radius:10px}
.beat h3{margin:0 0 4px;font-size:13px;color:#8b95a3;font-weight:500}
q{color:#9fc7e8}
.wall{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px}
figure.card{margin:0;background:#1a1e25;border:1px solid #2a3038;border-radius:10px;overflow:hidden}
figure.card img{width:100%;display:block;aspect-ratio:3/4;object-fit:cover}
figure.card video{width:100%;display:block;max-height:240px;background:#000}
figcaption{padding:6px 10px;font-size:12px;color:#8b95a3}
.card.missing{display:flex;justify-content:space-between;align-items:center;padding:14px;border:1px dashed #5c2026;border-radius:10px;color:#ef9a9a}
.card.audio{padding:8px 10px}
.check{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px dashed #232a33}
.check input{margin-top:4px}
footer{margin-top:40px;color:#5c6470;font-size:12px}
</style></head><body><main>
<h1>${esc(episode.title || stem)}</h1>
<div class="meta">交付审核页 · 由 glm deliver 生成（每次重新生成覆盖） · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}</div>

<h2>概览</h2>
<table>${rows([
    ['集号 / 书目', `${esc(stem)} · 《${esc(episode.book?.name || '?')}》 ${esc(episode.book?.author || '')}`],
    ['时长', renderInfo.duration ? `${renderInfo.duration.toFixed(1)}s 实测（目标 ${episode.duration_s}s）` : `目标 ${episode.duration_s}s（render 后补实测）`],
    ['文稿', `${script.chars} 字 · ${script.beats.length} 段 · 预算 ${budget.char_budget} ±10% · ${episode.wpm} 字/分${s.estimated_s ? ` · 估算 ${s.estimated_s}s` : ''}`],
    ['响度', renderInfo.loudness || '（render 后补实测）'],
    ['发布窗口', `视频号 ${esc(episode.publish?.channels_window || '18:00')} / 抖音 ${esc(episode.publish?.window || '18:00')} · 平台 ${esc(episode.publish?.platform || 'douyin')}`],
  ])}</table>

<h2>成片</h2>
<div class="wall">
${fileCard(path.join(root, 'renders', 'preview.mp4'), pagePath, { label: '预览 preview.mp4', tag: 'video', poster: path.join(root, 'renders', 'cover_vertical.jpg') })}
${fileCard(path.join(root, 'renders', `${stem}.mp4`), pagePath, { label: `母带 ${stem}.mp4`, tag: 'video' })}
</div>

<h2>发布面（单一文案工件）</h2>
<div class="caption">${esc(caption || '（发布信息缺「文案:」行）')}</div>
<table>${rows([
    ['文案统计', captionStats ? `${captionStats.chars} 字 · ${captionStats.sentences} 句 · 摘自节拍 ${captionStats.beats.join('/') || '?'}` : '—'],
    ['标签', `<span class="tags">${(script.meta['标签'] || buildTags(episode).join(' ')).split(/[\\s,，#]+/).filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join('')}</span>`],
    ['标题框', '《书名》（2026-10-26 裁决：两平台标题都填《书名》；原「留空」口径已废止）'],
  ])}</table>

<h2>文稿（旁白全文）</h2>
${script.beats.map((b) => `<div class="beat"><h3>节拍 ${b.index} · ${esc(b.title)}（${b.chars} 字）</h3>${esc(b.text).replace(/「([^」]+)」/g, '<q>「$1」</q>')}</div>`).join('\n')}
<div class="meta">引文核对（如引用）：${quotes.map((q) => `<q>${esc(q)}</q>`).join(' ') || '无（纯语录体）'}</div>

<h2>机检（glm script --check 实时复算）</h2>
${verdict.errors.length ? verdict.errors.map((e) => `<div class="err">✗ ${esc(e)}</div>`).join('') : '<div class="ok">✓ 0 error</div>'}
${verdict.warnings.length ? verdict.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('') : '<div class="ok">0 warning</div>'}

<h2>配音与 BGM</h2>
<div class="wall">
${fileCard(path.join(root, 'audio', `${stem}.mp3`), pagePath, { label: '旁白配音', tag: 'audio' })}
${bgmEntry && resolveBgmRef(root, bgmRef) ? fileCard(resolveBgmRef(root, bgmRef), pagePath, { label: `BGM · ${bgmEntry.id}`, tag: 'audio' }) : '<div class="card missing">BGM<span>未配置或解析不到</span></div>'}
</div>
<table>${rows([
    ['BGM', bgmEntry
      ? `${esc(bgmEntry.title)} · ${esc(bgmEntry.metrics?.key || '?')}${bgmEntry.metrics?.mode === 'minor' ? 'm' : ''} ${esc(bgmEntry.metrics?.bpm || '?')} BPM · vol ${esc(bgmEntry.volume)} · gain ${Number(bgmEntry.gain_db ?? 0) > 0 ? '+' : ''}${esc(bgmEntry.gain_db ?? 0)}dB`
      : `<code>${esc(bgmRef || '未配置')}</code>`],
    ['voice', `${esc(episode.voice?.engine || '?')} · tone ${esc(episode.voice?.tone || 'radio')} · pace ${esc(episode.voice?.pace ?? '?')} · seed ${esc(episode.voice?.seed ?? '?')}`],
  ])}</table>

<h2>素材（${materials.length} 项 · 联系表见 review/materials/）</h2>
<div class="wall">
${fileCard(path.join(root, 'review', 'materials', 'contact-sheet.jpg'), pagePath, { label: '联系表' })}
${materials.map((m) => fileCard(m.p, pagePath, { label: m.label, tag: m.tag })).join('\n')}
</div>

<h2>封面</h2>
<div class="wall">
${fileCard(path.join(root, 'renders', 'cover_vertical.jpg'), pagePath, { label: '竖封面 3:4' })}
${fileCard(path.join(root, 'renders', 'cover_horizontal.jpg'), pagePath, { label: '横封面 4:3' })}
</div>

<h2>人工审核清单（勾选存本地）</h2>
${(() => {
  // 封面选帧秒数按本集 publish.cover_frames 实读，不写死 —— 每集选帧不同（ep034=6.2 / ep035=6.9 / ep036=6.0），
  // 写死会让审核人拿着错误秒数去核，属于"清单与产物不一致"。
  const vAt = episode.publish?.cover_frames?.vertical?.at;
  const hAt = episode.publish?.cover_frames?.horizontal?.at;
  const frameNote = (vAt == null && hAt == null)
    ? '未选帧'
    : (vAt === hAt || hAt == null ? `${esc(vAt)}s` : `竖 ${esc(vAt)}s / 横 ${esc(hAt)}s`);
  return ['开场五段：钩子→报名→快闪→墨+书名字→书名卡齐', '书名卡动效（墨散后淡入）与可读性', '字幕不碰边、逐字节奏自然', '声口：过来人在总结，不是辩护', '旁白与 BGM 密度配比（垫底在但不见）', '结尾留白无杂音', '文案摘录是全稿最强 2–6 句（73–110 字）', '（如引用）引文逐字与出处', `封面横竖裁切（品牌帧 ${frameNote}）`, '标签含书名压轴', '人物素材 ≥3 张且无正脸/禁忌杂景（联络表人工核对）'].map((item, i) => `<label class="check"><input type="checkbox" data-k="${stem}-${i}"><span>${esc(item)}</span></label>`).join('\n');
})()}

<footer>数据口径：SCRIPT.md / episode.yaml / assets/bgm manifest / 集内产物 · 机检为页面生成时实时复算 · 勾选状态只存在浏览器 localStorage</footer>
<script>document.querySelectorAll('input[data-k]').forEach(i=>{i.checked=localStorage.getItem(i.dataset.k)==='1';i.onchange=()=>localStorage.setItem(i.dataset.k,i.checked?'1':'0')});</script>
</main></body></html>`;
  return html;
}

export function writeDeliveryPage(root, renderInfo = {}) {
  const pagePath = path.join(root, 'renders', 'delivery.html');
  fs.mkdirSync(path.dirname(pagePath), { recursive: true });
  fs.writeFileSync(pagePath, buildDeliveryPage(root, renderInfo), 'utf8');
  return pagePath;
}
