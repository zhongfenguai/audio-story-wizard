#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""音色匹配：给定一段目标音频(如剪映试听样本)，从火山音色库里找出声学最接近的音色。

思路：把「音色像不像」变成可算的距离。用与对标分析同一把尺子
(benchmarks/radio-host-2026-10-01/analyze_audio.py) 量两个指标：
    · 基频中位 (Hz)  —— 决定"这个人是哪一档嗓子"
    · 谱心中位 (Hz)  —— 决定"亮/闷"
再算归一化欧氏距离排序。

用法:
  voice_match.py --ref <目标音频>                 # 只出排名表
  voice_match.py --ref <目标音频> --top 3 --outdir <dir>   # 顺带产出前 N 名的整篇试听

注意:
  · 目标音频若是剪映 demo，与我们合成的探针句文本不同，故**不比较语速**
    (语速受文本影响，跨文本不可比)。只比基频+谱心。
  · 音色必须在对应资源库已授权,否则会记 FAIL 跳过。
"""
import argparse
import json
import os
import re
import statistics
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import volc_tts as V  # noqa: E402

ANALYZE = os.path.join(HERE, '..', '..', 'benchmarks', 'radio-host-2026-10-01', 'analyze_audio.py')
PY_DEFAULT = 'python3'

# 探针句：中等长度、无特殊语气，用于稳定取基频/谱心
PROBE = '他说，人这一生最难的不是选择，而是承认自己其实早就选过了。'

# 音色目录。res 留空 = 由 volc_tts.pick_resource 自动判断
CATALOG = [
    # --- 豆包语音合成 2.0 (_uranus_bigtts) ---
    ('zh_female_wenroushunv_uranus_bigtts',   '温柔淑女 2.0'),
    ('zh_female_zhixingnv_uranus_bigtts',     '知性女声 2.0'),
    ('zh_female_wenrouxiaoya_uranus_bigtts',  '温柔小雅 2.0'),
    ('zh_female_xinlingjitang_uranus_bigtts', '心灵鸡汤 2.0'),
    ('zh_female_qinqienv_uranus_bigtts',      '亲切女声 2.0'),
    ('zh_female_gaolengyujie_uranus_bigtts',  '高冷御姐 2.0'),
    ('zh_female_jitangnv_uranus_bigtts',      '鸡汤女 2.0'),
    ('zh_female_cancan_uranus_bigtts',        '知性灿灿 2.0'),
    ('zh_female_shuangkuaisisi_uranus_bigtts','爽快思思 2.0'),
    ('zh_female_xiaohe_uranus_bigtts',        '小何 2.0'),
    ('zh_female_meilinvyou_uranus_bigtts',    '魅力女友 2.0'),
    ('zh_female_qingxinnvsheng_uranus_bigtts','清新女声 2.0'),
    ('zh_female_tianmeiexample_pack_uranus_bigtts',  '甜美示例素材 2.0'),
    ('zh_female_wenroumama_uranus_bigtts',    '温柔妈妈 2.0'),
    ('zh_female_liuchangnv_uranus_bigtts',    '流畅女声 2.0'),
    ('zh_female_mizai_uranus_bigtts',         '黑猫侦探社咪仔 2.0'),
    ('zh_female_sophie_uranus_bigtts',        '魅力苏菲 2.0'),
    ('zh_female_vv_uranus_bigtts',            'Vivi 2.0'),
    ('zh_female_gufengshaoyu_uranus_bigtts',  '古风少御 2.0'),
    ('zh_female_tiexinnvsheng_uranus_bigtts', '贴心女声 2.0'),
    ('zh_female_kailangjiejie_uranus_bigtts', '开朗姐姐 2.0'),
    ('zh_female_mengyatou_uranus_bigtts',     '萌丫头 2.0'),
    ('zh_female_roumeinvyou_uranus_bigtts',   '柔美女友 2.0'),
    ('zh_female_qingchezizi_uranus_bigtts',   '清澈梓梓 2.0'),
    ('zh_female_tianmeiyueyue_uranus_bigtts', '甜美悦悦 2.0'),
    ('zh_female_wenjingmaomao_uranus_bigtts', '文静毛毛 2.0'),
    ('zh_female_jiaochuannv_uranus_bigtts',   '娇喘女声 2.0'),
    ('zh_female_chanmeinv_uranus_bigtts',     '谄媚女声 2.0'),
    ('zh_female_nvleishen_uranus_bigtts',     '女雷神 2.0'),
    ('zh_female_lingling_uranus_bigtts',      '玲玲姐姐 2.0'),
    ('zh_female_chunribu_uranus_bigtts',      '春日部姐姐 2.0'),
    ('zh_female_gujie_uranus_bigtts',         '顾姐 2.0'),
    ('zh_female_shaoergushi_uranus_bigtts',   '少儿故事 2.0'),
    ('zh_female_popo_uranus_bigtts',          '婆婆 2.0'),
    ('zh_female_xiaoxue_uranus_bigtts',       '儿童绘本 2.0'),
    ('zh_female_zhishuaiyingzi_uranus_bigtts','直率英子 2.0'),
    # --- 大模型语音合成 1.0 (_moon_bigtts / _mars_bigtts) ---
    ('zh_female_wenrouxiaoya_moon_bigtts',    '温柔小雅 1.0'),
    ('zh_female_xinlingjitang_moon_bigtts',   '心灵鸡汤 1.0'),
    ('zh_female_gaolengyujie_moon_bigtts',    '高冷御姐 1.0'),
    ('zh_female_shuangkuaisisi_moon_bigtts',  '爽快思思 1.0'),
    ('zh_female_wanwanxiaohe_moon_bigtts',    '小何 1.0'),
    ('zh_female_meilinvyou_moon_bigtts',      '魅力女友 1.0'),
    ('zh_female_cancan_mars_bigtts',          '灿灿 1.0'),
]


def metrics(wav, py=PY_DEFAULT):
    """调对标同款分析脚本，取基频中位 / 谱心中位"""
    r = subprocess.run([py, ANALYZE, wav], capture_output=True, text=True)
    out = (r.stdout or '') + (r.stderr or '')
    f0 = re.search(r'基频:\s*中位\s*([\d.]+)', out)
    sc = re.search(r'谱心\(亮度\):\s*中位\s*([\d.]+)', out)
    if not (f0 and sc):
        return None
    return float(f0.group(1)), float(sc.group(1))


def to_wav(src, dst, ff):
    subprocess.run([ff, '-y', '-i', src, '-ac', '1', '-ar', '16000', '-f', 'wav', dst],
                   capture_output=True)


def main():
    ap = argparse.ArgumentParser(description='音色匹配:目标音频 → 火山音色库最近邻')
    ap.add_argument('--ref', required=True, help='目标音频(剪映样本/对标音频)')
    ap.add_argument('--top', type=int, default=0, help='为前 N 名产出整篇试听')
    ap.add_argument('--outdir', help='试听输出目录(--top 时必填)')
    ap.add_argument('--text-file', help='整篇试听用的文案')
    ap.add_argument('--gap', type=float, default=0.30)
    ap.add_argument('--reps', type=int, default=3,
                    help='每个音色重复合成几次取中位(服务端非确定性,单次不可靠)')
    ap.add_argument('--only', help='只测指定音色,逗号分隔的名字片段,如 "开朗姐姐,温柔小雅"')
    a = ap.parse_args()

    ff = V.ffmpeg_bin()
    tmp = tempfile.mkdtemp(prefix='vmatch_')

    ref_wav = os.path.join(tmp, 'ref.wav')
    to_wav(a.ref, ref_wav, ff)
    m = metrics(ref_wav)
    if not m:
        raise SystemExit('目标音频测量失败')
    rf0, rsc = m
    print(f'目标: {os.path.basename(a.ref)}  基频 {rf0:.1f} Hz · 谱心 {rsc:.0f} Hz')
    print(f'{"音色":26s} {"基频":>8s} {"谱心":>8s} {"Δ基频":>8s} {"Δ谱心":>8s} {"距离":>7s}')

    key = V.load_key()
    rows = []
    cat = CATALOG
    if a.only:
        pats = [s.strip() for s in a.only.split(',') if s.strip()]
        cat = [(s, n) for s, n in CATALOG if any(p in n or p in s for p in pats)]
    print(f'候选 {len(cat)} 个 · 每音色重复 {a.reps} 次取中位')
    for sid, name in cat:
        p = os.path.join(tmp, 'p.mp3')
        f0s, scs = [], []
        fail = None
        for k in range(a.reps):
            try:
                data = V.synth(PROBE, sid, key, resource=V.pick_resource(sid), timeout=60)
                open(p, 'wb').write(data)
                w = os.path.join(tmp, 'p.wav')
                to_wav(p, w, ff)
                mm = metrics(w)
                if mm:
                    f0s.append(mm[0]); scs.append(mm[1])
            except SystemExit as e:
                fail = str(e)[:52]; break
            except Exception as e:
                fail = str(e)[:52]; break
        if fail:
            print(f'  {name:26s} FAIL {fail}')
            continue
        if not f0s:
            print(f'  {name:26s} 测量失败')
            continue
        f0, sc = statistics.median(f0s), statistics.median(scs)
        # 归一化距离:基频按 60Hz、谱心按 400Hz 折算成同一量纲
        d = ((f0 - rf0) / 60.0) ** 2 + ((sc - rsc) / 400.0) ** 2
        rows.append({'sid': sid, 'name': name, 'f0': f0, 'sc': sc, 'd': d,
                     'f0_reps': f0s, 'sc_reps': scs,
                     'f0_spread': max(f0s) - min(f0s), 'sc_spread': max(scs) - min(scs)})

    rows.sort(key=lambda r: r['d'])
    for r in rows[:20]:
        print(f'  {r["name"]:26s} {r["f0"]:8.1f} {r["sc"]:8.0f} '
              f'{r["f0"]-rf0:+8.1f} {r["sc"]-rsc:+8.0f} {r["d"]:7.3f}'
              f'   [波动 基频{r["f0_spread"]:.0f} 谱心{r["sc_spread"]:.0f}]')

    if a.top and a.outdir and a.text_file:
        os.makedirs(a.outdir, exist_ok=True)
        print(f'\n产出前 {a.top} 名整篇试听 → {a.outdir}')
        for i, r in enumerate(rows[:a.top], 1):
            out = os.path.join(a.outdir, f'{i:02d}_{r["name"]}.mp3')
            cmd = [sys.executable, os.path.join(HERE, 'volc_tts.py'),
                   '--text-file', a.text_file, '--speaker', r['sid'],
                   '--resource-id', V.pick_resource(r['sid']),
                   '-o', out, '--gap', str(a.gap)]
            pr = subprocess.run(cmd, capture_output=True, text=True)
            tail = [l for l in (pr.stdout or '').splitlines() if l.startswith('✓')]
            print(f'  [{i}] {r["name"]:26s} {tail[-1] if tail else "失败"}')

    json.dump(rows, open(os.path.join(tmp, 'match.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, indent=1)
    print(f'\n中间产物: {tmp}')


if __name__ == '__main__':
    main()
