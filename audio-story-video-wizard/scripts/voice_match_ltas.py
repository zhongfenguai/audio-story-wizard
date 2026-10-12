#!/usr/bin/env python3
"""音色指纹匹配：用「长时平均谱 LTAS」做文本无关的音色比对。

为什么不用基频+谱心(voice_match.py 那版):
  单值统计受文本内容影响大,且同一音色重复采样自身波动 ±74~108Hz,
  与音色间差距同量级 → 距离不可信(已实测证伪)。
LTAS 是对所有音素做平均后的谱包络,主要反映「声道形状 + 激励特性」,
对文本内容不敏感,是说话人识别里的标准粗特征。
"""
import argparse
import os
import sys
import tempfile

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import volc_tts as V  # noqa: E402

# 火山 2.0 全量中文女声(来自官方文档 docs/6561/1257544,权威列表)
FEMALE_2_0 = [
    ('zh_female_vv_uranus_bigtts', 'Vivi 2.0'),
    ('zh_female_xiaohe_uranus_bigtts', '小何 2.0'),
    ('zh_female_sophie_uranus_bigtts', '魅力苏菲 2.0'),
    ('zh_female_qingxinnvsheng_uranus_bigtts', '清新女声 2.0'),
    ('zh_female_cancan_uranus_bigtts', '知性灿灿 2.0'),
    ('zh_female_sajiaoxuemei_uranus_bigtts', '撒娇学妹 2.0'),
    ('zh_female_tianmeixiaoyuan_uranus_bigtts', '甜美小源 2.0'),
    ('zh_female_tianmeiexample_pack_uranus_bigtts', '甜美示例素材 2.0'),
    ('zh_female_shuangkuaisisi_uranus_bigtts', '爽快思思 2.0'),
    ('zh_female_peiqi_uranus_bigtts', '佩奇猪 2.0'),
    ('zh_female_linjianvhai_uranus_bigtts', '邻家女孩 2.0'),
    ('zh_female_yingyujiaoxue_uranus_bigtts', 'Tina老师 2.0'),
    ('zh_female_kefunvsheng_uranus_bigtts', '暖阳女声 2.0'),
    ('zh_female_xiaoxue_uranus_bigtts', '儿童绘本 2.0'),
    ('zh_female_mizai_uranus_bigtts', '咪仔 2.0'),
    ('zh_female_jitangnv_uranus_bigtts', '鸡汤女 2.0'),
    ('zh_female_meilinvyou_uranus_bigtts', '魅力女友 2.0'),
    ('zh_female_liuchangnv_uranus_bigtts', '流畅女声 2.0'),
    ('zh_female_wenroumama_uranus_bigtts', '温柔妈妈 2.0'),
    ('zh_female_tvbnv_uranus_bigtts', 'TVB女声 2.0'),
    ('zh_female_qiaopinv_uranus_bigtts', '俏皮女声 2.0'),
    ('zh_female_zhishuaiyingzi_uranus_bigtts', '直率英子 2.0'),
    ('zh_female_yingtaowanzi_uranus_bigtts', '樱桃丸子 2.0'),
    ('zh_female_popo_uranus_bigtts', '婆婆 2.0'),
    ('zh_female_gaolengyujie_uranus_bigtts', '高冷御姐 2.0'),
    ('zh_female_mengyatou_uranus_bigtts', '萌丫头 2.0'),
    ('zh_female_tiexinnvsheng_uranus_bigtts', '贴心女声 2.0'),
    ('zh_female_jitangmei_uranus_bigtts', '鸡汤妹妹 2.0'),
    ('zh_female_kailangjiejie_uranus_bigtts', '开朗姐姐 2.0'),
    ('zh_female_linxiao_uranus_bigtts', '林潇 2.0'),
    ('zh_female_lingling_uranus_bigtts', '玲玲姐姐 2.0'),
    ('zh_female_chunribu_uranus_bigtts', '春日部姐姐 2.0'),
    ('zh_female_ganmaodianyin_uranus_bigtts', '感冒电音姐姐 2.0'),
    ('zh_female_chanmeinv_uranus_bigtts', '谄媚女声 2.0'),
    ('zh_female_nvleishen_uranus_bigtts', '女雷神 2.0'),
    ('zh_female_qinqienv_uranus_bigtts', '亲切女声 2.0'),
    ('zh_female_wenjingmaomao_uranus_bigtts', '文静毛毛 2.0'),
    ('zh_female_zhixingnv_uranus_bigtts', '知性女声 2.0'),
    ('zh_female_qingchezizi_uranus_bigtts', '清澈梓梓 2.0'),
    ('zh_female_tianmeiyueyue_uranus_bigtts', '甜美悦悦 2.0'),
    ('zh_female_xinlingjitang_uranus_bigtts', '心灵鸡汤 2.0'),
    ('zh_female_roumeinvyou_uranus_bigtts', '柔美女友 2.0'),
    ('zh_female_wenrouxiaoya_uranus_bigtts', '温柔小雅 2.0'),
    ('zh_female_wuzetian_uranus_bigtts', '武则天 2.0'),
    ('zh_female_gujie_uranus_bigtts', '顾姐 2.0'),
    ('zh_female_shaoergushi_uranus_bigtts', '少儿故事 2.0'),
    ('zh_female_wenroushunv_uranus_bigtts', '温柔淑女 2.0'),
    ('zh_female_gufengshaoyu_uranus_bigtts', '古风少御 2.0'),
]
# 1.0 大模型音色(_moon_bigtts,资源 volc.service_type.10029)
FEMALE_1_0 = [
    ('zh_female_wenrouxiaoya_moon_bigtts', '温柔小雅 1.0'),
    ('zh_female_xinlingjitang_moon_bigtts', '心灵鸡汤 1.0'),
    ('zh_female_gaolengyujie_moon_bigtts', '高冷御姐 1.0'),
    ('zh_female_shuangkuaisisi_moon_bigtts', '爽快思思 1.0'),
    ('zh_female_xiaohe_moon_bigtts', '小何 1.0'),
    ('zh_female_meilinvyou_moon_bigtts', '魅力女友 1.0'),
]

PROBE = ('他这一生都在替别人活，直到四十二岁那年，他才第一次问自己，'
         '我到底想要什么。后来他才明白，答案从来不在别人的评价里。')


def to_wav(src, dst, ff, sr=16000):
    import subprocess
    subprocess.run([ff, '-y', '-i', src, '-ac', '1', '-ar', str(sr), '-f', 'wav', dst],
                   capture_output=True)


def read_wav(path):
    import wave
    with wave.open(path, 'rb') as w:
        sr = w.getframerate()
        n = w.getnframes()
        raw = w.readframes(n)
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    return x, sr


def ltas(x, sr, n_bands=24, fmin=120.0, fmax=6000.0):
    """长时平均谱：帧 25ms / hop 10ms，功率谱折叠到 n_bands 个对数频带后取平均。"""
    win = int(0.025 * sr)
    hop = int(0.010 * sr)
    if len(x) < win * 2:
        return None
    nfft = 1 << int(np.ceil(np.log2(win)))
    frames = []
    for st in range(0, len(x) - win, hop):
        seg = x[st:st + win] * np.hanning(win)
        frames.append(np.abs(np.fft.rfft(seg, nfft)) ** 2)
    if len(frames) < 5:
        return None
    P = np.mean(np.array(frames), axis=0)          # 平均功率谱
    freqs = np.fft.rfftfreq(nfft, 1.0 / sr)
    edges = np.geomspace(fmin, fmax, n_bands + 1)
    band = np.array([P[(freqs >= edges[i]) & (freqs < edges[i + 1])].sum()
                     for i in range(n_bands)])
    band = band / (band.sum() + 1e-12)             # 归一化 → 纯谱形状
    return np.log10(band + 1e-8)


def cos_dist(a, b):
    return 1.0 - float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-12))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ref', required=True, help='目标音色的参考音频')
    ap.add_argument('--top', type=int, default=10)
    ap.add_argument('--only', help='只测含这些中文名的音色(逗号分隔)')
    a = ap.parse_args()

    ff = V.ffmpeg_bin()
    tmp = tempfile.mkdtemp()
    ref_wav = os.path.join(tmp, 'ref.wav')
    to_wav(a.ref, ref_wav, ff)
    x, sr = read_wav(ref_wav)
    rv = ltas(x, sr)
    if rv is None:
        raise SystemExit('参考音频太短，无法提取指纹')
    print(f'参考: {os.path.basename(a.ref)}  LTAS {len(rv)} 维')
    print()

    cat = FEMALE_2_0 + FEMALE_1_0
    if a.only:
        keys = [k.strip() for k in a.only.split(',') if k.strip()]
        cat = [c for c in cat if any(k in c[1] for k in keys)]

    key = V.load_key()
    rows = []
    for sid, name in cat:
        p = os.path.join(tmp, 'p.mp3')
        try:
            data = V.synth(PROBE, sid, key, resource=V.pick_resource(sid), timeout=60)
            open(p, 'wb').write(data)
            w = os.path.join(tmp, 'p.wav')
            to_wav(p, w, ff)
            xx, ss = read_wav(w)
            v = ltas(xx, ss)
            if v is None:
                continue
        except SystemExit as e:
            print(f'  {name:20s} FAIL {str(e)[:48]}')
            continue
        except Exception as e:
            print(f'  {name:20s} ERR {str(e)[:48]}')
            continue
        rows.append((cos_dist(v, rv), sid, name))

    rows.sort()
    print(f'{"音色":<20}{"LTAS余弦距离":>12}')
    print('-' * 34)
    for d, sid, name in rows[:a.top]:
        print(f'{name:<20}{d:>12.4f}  {sid}')
    print()
    if rows:
        best = rows[0]
        print(f'最接近: {best[2]}  距离 {best[0]:.4f}')
        print('判读: 同一音色的 LTAS 距离典型 < 0.010；> 0.03 基本可判定不是同一个音色。')


if __name__ == '__main__':
    main()
