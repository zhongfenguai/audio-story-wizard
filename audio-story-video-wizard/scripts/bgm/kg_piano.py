#!/usr/bin/env python3
"""按『纯音乐/钢琴版』搜索并下载 —— 赛道实际用法是纯音乐铺底，不是原唱。"""
import json, subprocess, urllib.parse, hashlib, os
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

OUT = Path('chart3')
if not os.path.isdir(OUT): os.makedirs(OUT)

TRACKS = [
    ("01", "Track in Time 钢琴版",      ["钢琴","Piano"]),
    ("02", "唯一 钢琴版",                ["钢琴","纯音乐"]),
    ("03", "经济舱 钢琴版",              ["钢琴","纯音乐"]),
    ("04", "Felicity 纯音乐",           ["纯音乐",""]),
    ("05", "Sacred Play Secret Place",  ["matryoshka",""]),
    ("06", "Kiss At Dusk 纯音乐",        ["PM","纯音乐"]),
    ("07", "起风了 钢琴版",              ["钢琴","纯音乐"]),
    ("08", "推开世界的门 纯音乐",         ["纯音乐","钢琴"]),
    ("09", "追光者 钢琴版",              ["钢琴","纯音乐"]),
]

def get(url):
    return subprocess.run(["curl","-s","--max-time","20","-A","Mozilla/5.0",
                           "-H","Referer: https://www.kugou.com/", url],
                          capture_output=True, text=True).stdout

def search(kw):
    u = f"https://songsearch.kugou.com/song_search_v2?keyword={urllib.parse.quote(kw)}&page=1&pagesize=20"
    try: d = json.loads(get(u))
    except Exception: return []
    return (d.get('data') or {}).get('lists') or []

def link(h):
    k = hashlib.md5((h+"kgcloudv2").encode()).hexdigest()
    u = (f"http://trackercdn.kugou.com/i/v2/?key={k}&hash={h}"
         f"&br=hq&appid=1005&pid=2&cmd=25&behavior=play")
    try: d = json.loads(get(u))
    except Exception: return None
    urls = d.get('url') or []
    return urls[0] if urls else None

def one(item):
    tag, kw, prefer = item
    lists = search(kw)
    # 优先：时长 >=100s 且曲名/歌手含纯音乐、钢琴、Piano、纯享
    def score(t):
        blob = f"{t.get('SongName','')}{t.get('SingerName','')}{t.get('AlbumName','')}"
        s = 0
        for p in prefer:
            if p and p.lower() in blob.lower(): s -= 3
        for bad in ['DJ','Live','现场','0.8x','0.8X','加速','remix','Remix','环绕','变速','男版','女版','翻自']:
            if bad in blob: s += 5
        d = t.get('Duration') or 0
        if d < 100: s += 8
        elif d < 150: s += 2
        return s
    if not lists: return {'tag':tag,'kw':kw,'status':'未搜到'}
    lists = sorted(lists, key=score)
    t = lists[0]
    h = t.get('FileHash'); url = link(h)
    if not url: return {'tag':tag,'kw':kw,'status':'无直链','title':t.get('SongName')}
    p = OUT / f"{tag}_{t.get('SongName','?')}.mp3"
    subprocess.run(["curl","-s","--max-time","90","-A","Mozilla/5.0","-H","Referer: https://www.kugou.com/",
                    "-L","-o",str(p),url], capture_output=True)
    ok = p.exists() and p.stat().st_size > 100_000
    return {'tag':tag,'kw':kw,'status':'ok' if ok else 'fail','title':t.get('SongName'),
            'singer':t.get('SingerName'),'album':t.get('AlbumName'),'dur':t.get('Duration'),
            'bytes':p.stat().st_size if ok else 0,'file':p.name if ok else '','hash':h}

with ThreadPoolExecutor(max_workers=3) as ex:
    rows = list(ex.map(one, TRACKS))
for r in rows:
    if r['status']=='ok':
        print(f"{r['tag']} ✓ {r['title'][:34]:<36}{r['singer'][:18]:<20}{r['dur']:>4}s {r['bytes']//1024:>5}KB")
    else:
        print(f"{r['tag']} ✗ {r['kw']} -> {r['status']} ({r.get('title','')})")
json.dump(rows, open(OUT/'manifest.json','w'), ensure_ascii=False, indent=1)
