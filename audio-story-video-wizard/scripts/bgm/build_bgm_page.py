#!/usr/bin/env python3
"""生成 BGM 试听页 —— 听的是成品链片段（旁白 + 定标后的垫底乐），不是原曲。"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
PREV = HERE / 'preview'
rows = json.load(open(PREV / 'index.json'))

GROUPS = [
    ('licensed', '可发布 · 授权曲目', 'Mixkit 免费商用授权，可以直接进成片。'),
    ('candidate-ok', '榜单候选 · 可用（仅试听）', '网友上传版，无授权；听感可用，但要发布必须先换授权版。'),
    ('candidate-bad', '榜单候选 · 定标不可达', '峰值因子撑不到基准比例，硬用会明显偏轻。'),
]


def group_of(r):
    if r['safe']:
        return 'licensed'
    return 'candidate-ok' if r['feasible'] else 'candidate-bad'


def card(r):
    status = ('<span class="pill ok">可发布</span>' if r['safe']
              else '<span class="pill warn">仅试听</span>' if r['feasible']
              else '<span class="pill bad">不可用</span>')
    tags = ''.join(f'<span class="tag">{t}</span>' for t in r['tags'])
    size = (PREV / r['file']).stat().st_size // 1024
    return f'''
    <article class="card{' dim' if not r['feasible'] else ''}">
      <div class="head">
        <div>
          <h3>{r['title']}</h3>
          <p class="sub">{r['artist'] or '—'} <span class="dot">·</span> {r['id']}</p>
        </div>
        {status}
      </div>
      <div class="metrics">
        <div><b>{r['centroid']}</b><span>重心 Hz</span></div>
        <div><b>{r['low']}</b><span>低频 %</span></div>
        <div><b>{r['mid']}</b><span>中频 %</span></div>
        <div><b>{r['bpm']}</b><span>BPM</span></div>
        <div class="hl"><b>{r['vol']:.2f}</b><span>volume</span></div>
        <div class="hl"><b>{r['gain']:+.1f}</b><span>gain dB</span></div>
      </div>
      <div class="player" data-src="preview/{r['file']}">
        <button class="btn" aria-label="播放">▶</button>
        <div class="bar"><i></i></div>
        <span class="time">0:00</span>
      </div>
      <div class="tags">{tags}</div>
      <p class="note">{r['note']}</p>
      <p class="file">preview/{r['file']} · {size}KB · 15s 片段</p>
    </article>'''


groups_html = []
for key, title, desc in GROUPS:
    items = [r for r in rows if group_of(r) == key]
    if not items:
        continue
    groups_html.append(f'''
  <section>
    <h2>{title} <span class="count">{len(items)}</span></h2>
    <p class="lede">{desc}</p>
    <div class="grid">{''.join(card(r) for r in items)}</div>
  </section>''')

# JS 单独成串：整页是 f-string，脚本里的每个 { } 都要转义，写进 f-string 必错。
SCRIPT = '''<script>
  // 自绘播放器：Chrome 原生 audio 控件在深色页上是一条白条，和整页不搭。
  // 同时只允许一路在播 —— 对比两条混音时最忌讳串着听。
  const players = [...document.querySelectorAll('.player')];
  const fmt = (s) => (isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00');
  players.forEach((p) => {
    const a = new Audio(p.dataset.src);
    a.preload = 'none';
    const btn = p.querySelector('.btn');
    const bar = p.querySelector('.bar');
    const fill = p.querySelector('.bar i');
    const tm = p.querySelector('.time');
    const card = p.closest('.card');
    const stop = () => { a.pause(); btn.textContent = '▶'; if (card) card.classList.remove('playing'); };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (a.paused) {
        players.forEach((o) => o !== p && o._stop && o._stop());
        a.play();
        btn.textContent = '❚❚';
        if (card) card.classList.add('playing');
      } else stop();
    });
    bar.addEventListener('click', (e) => {
      const r = bar.getBoundingClientRect();
      if (a.duration) a.currentTime = ((e.clientX - r.left) / r.width) * a.duration;
    });
    a.addEventListener('timeupdate', () => {
      fill.style.width = (a.duration ? (a.currentTime / a.duration) * 100 : 0) + '%';
      tm.textContent = fmt(a.currentTime) + ' / ' + fmt(a.duration);
    });
    a.addEventListener('ended', () => {
      stop(); fill.style.width = '0';
      tm.textContent = '0:00 / ' + fmt(a.duration);
    });
    p._stop = stop;
  });
</script>'''

html = f'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>BGM 曲库试听 · 成品链片段</title>
<style>
  :root {{
    --bg:#14110f; --panel:#1c1815; --panel2:#221d19; --line:#332c26;
    --text:#ece4da; --dim:#a2968a; --accent:#d8a765; --ok:#6fb37f; --warn:#d8a765; --bad:#c9705f;
  }}
  * {{ box-sizing:border-box; }}
  body {{
    margin:0; padding:40px 24px 80px; background:var(--bg); color:var(--text);
    font:15px/1.7 -apple-system,"PingFang SC","Hiragino Sans GB",system-ui,sans-serif;
    -webkit-font-smoothing:antialiased;
  }}
  .wrap {{ max-width:1080px; margin:0 auto; }}
  header {{ border-bottom:1px solid var(--line); padding-bottom:24px; margin-bottom:36px; }}
  h1 {{ font-size:26px; margin:0 0 10px; letter-spacing:.01em; font-weight:600; }}
  .kicker {{ color:var(--accent); font-size:12px; letter-spacing:.18em; text-transform:uppercase; margin:0 0 12px; }}
  .intro {{ color:var(--dim); margin:0; max-width:74ch; }}
  .intro b {{ color:var(--text); font-weight:600; }}
  code {{ font-family:ui-monospace,SFMono-Regular,monospace; font-size:.9em; color:var(--accent);
         background:var(--panel2); border-radius:4px; padding:1px 5px; }}
  section {{ margin-bottom:48px; }}
  h2 {{ font-size:17px; margin:0 0 6px; font-weight:600; display:flex; align-items:center; gap:10px; }}
  .count {{ font-size:12px; color:var(--dim); border:1px solid var(--line); border-radius:20px; padding:1px 9px; font-weight:400; }}
  .lede {{ color:var(--dim); font-size:13.5px; margin:0 0 18px; }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(320px,1fr)); gap:16px; }}
  .card {{ background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:18px 18px 14px; }}
  .card.dim {{ opacity:.62; }}
  .head {{ display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:14px; }}
  .head h3 {{ margin:0; font-size:16px; font-weight:600; line-height:1.35; }}
  .sub {{ margin:4px 0 0; color:var(--dim); font-size:12.5px; }}
  .dot {{ opacity:.5; }}
  .pill {{ font-size:11px; padding:2px 9px; border-radius:20px; white-space:nowrap; border:1px solid; }}
  .pill.ok {{ color:var(--ok); border-color:rgba(111,179,127,.4); background:rgba(111,179,127,.08); }}
  .pill.warn {{ color:var(--warn); border-color:rgba(216,167,101,.4); background:rgba(216,167,101,.08); }}
  .pill.bad {{ color:var(--bad); border-color:rgba(201,112,95,.4); background:rgba(201,112,95,.08); }}
  .metrics {{ display:grid; grid-template-columns:repeat(6,1fr); gap:6px; margin-bottom:14px; }}
  .metrics div {{ background:var(--panel2); border-radius:7px; padding:7px 4px; text-align:center; }}
  .metrics b {{ display:block; font-size:14px; font-variant-numeric:tabular-nums; }}
  .metrics span {{ display:block; font-size:10px; color:var(--dim); margin-top:2px; }}
  .metrics .hl b {{ color:var(--accent); }}
  audio {{ width:100%; height:34px; margin-bottom:12px; filter:sepia(.18) saturate(.9); }}
  .player {{ display:flex; align-items:center; gap:10px; margin-bottom:12px; }}
  .btn {{ flex:none; width:32px; height:32px; border-radius:50%; border:1px solid var(--line);
         background:var(--panel2); color:var(--accent); font-size:11px; cursor:pointer;
         display:flex; align-items:center; justify-content:center; transition:.15s; }}
  .btn:hover {{ border-color:var(--accent); background:rgba(216,167,101,.1); }}
  .card.playing .btn {{ background:var(--accent); color:#1a1512; border-color:var(--accent); }}
  .card.playing {{ border-color:rgba(216,167,101,.45); }}
  .bar {{ flex:1; height:3px; background:var(--line); border-radius:3px; overflow:hidden; cursor:pointer; }}
  .bar i {{ display:block; height:100%; width:0; background:var(--accent); border-radius:3px; }}
  .time {{ flex:none; font-size:11px; color:var(--dim); font-variant-numeric:tabular-nums; min-width:64px; text-align:right; }}
  .tags {{ display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; }}
  .tag {{ font-size:11px; color:var(--dim); background:var(--panel2); border-radius:4px; padding:2px 7px; }}
  .note {{ margin:0; font-size:13px; color:#c9bfb2; line-height:1.62; }}
  .file {{ margin:10px 0 0; font-size:11px; color:#6d635a; font-family:ui-monospace,SFMono-Regular,monospace; }}
  .compare {{ background:var(--panel2); border:1px solid var(--line); border-radius:12px; padding:20px; }}
  .compare h3 {{ margin:0 0 4px; font-size:15px; }}
  .compare p {{ color:var(--dim); font-size:13.5px; margin:0 0 14px; }}
  .ab {{ display:grid; grid-template-columns:1fr 1fr; gap:14px; }}
  .ab div {{ background:var(--panel); border:1px solid var(--line); border-radius:9px; padding:12px; }}
  .ab b {{ display:block; font-size:12.5px; margin-bottom:8px; font-weight:600; }}
  .ab .wrong b {{ color:var(--bad); }}
  .ab .right b {{ color:var(--ok); }}
  .ab audio {{ margin:0; }}
  .ab .player {{ margin:0; }}
  footer {{ margin-top:60px; padding-top:20px; border-top:1px solid var(--line); color:#6d635a; font-size:12px; }}
  @media (max-width:640px) {{
    body {{ padding:28px 16px 60px; }}
    .grid {{ grid-template-columns:1fr; }}
    .metrics {{ grid-template-columns:repeat(3,1fr); }}
    .ab {{ grid-template-columns:1fr; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <p class="kicker">assets/bgm · manifest v1</p>
    <h1>BGM 曲库试听 · 成品链片段</h1>
    <p class="intro">
      每条都是<b>同一段旁白 + 该曲按自身定标混音</b>（tone → amix → loudnorm），
      跟产线 assemble 的链一致，只是截了 15 秒。所以听到的是"垫在人声底下是什么感觉"，
      不是原曲。<b>volume</b> 与 <b>gain_db</b> 已写进 manifest，<code>glm bgm use</code> 会自动带入。
    </p>
  </header>
{''.join(groups_html)}
  <section>
    <h2>对照：为什么要定标</h2>
    <p class="lede">同一首 Sacred Play Secret Place，只差"按定标调"和"想当然地 volume=1.0"。</p>
    <div class="compare">
      <h3>05-sacred-play-secret-place</h3>
      <p>这首本身电平比现役高，直接 volume=1.0 会盖住旁白；定标值是 volume 0.86。</p>
      <div class="ab">
        <div class="wrong">
          <b>✗ 未定标（G=1.0 / volume=1.0）</b>
          <div class="player" data-src="preview/_naive-05.mp3">
            <button class="btn" aria-label="播放">▶</button>
            <div class="bar"><i></i></div>
            <span class="time">0:00</span>
          </div>
        </div>
        <div class="right">
          <b>✓ 按 manifest 定标（volume 0.86）</b>
          <div class="player" data-src="preview/05-sacred-play-secret-place.mp3">
            <button class="btn" aria-label="播放">▶</button>
            <div class="bar"><i></i></div>
            <span class="time">0:00</span>
          </div>
        </div>
      </div>
    </div>
  </section>
  <footer>
    manifest：audio-story-video-wizard/assets/bgm/manifest.json ·
    定标口径：完整链后测「停顿处 p10 − 人声 p95」，基准 old-old-love-1038 @ gain 0 / vol 1.0 = −12.6dB
  </footer>
</div>
{SCRIPT}
</body>
</html>'''

out = HERE / '试听-BGM曲库.html'
out.write_text(html, encoding='utf-8')
print(out, f'{len(rows)} 首')
