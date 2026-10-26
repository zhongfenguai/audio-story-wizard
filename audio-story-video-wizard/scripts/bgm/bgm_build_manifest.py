#!/usr/bin/env python3
"""生成 assets/bgm/manifest.json —— 曲库的唯一事实源。

输入三份中间产物（都可重算，别手改）：
  _ingest.json      来源（曲名/歌手/hash/原文件）
  _metrics.json     前 120s 口径的频谱/节奏
  _calibration.json 完整链定标的 gain_db / volume / 是否可达

本脚本只负责**拼装**，判断类字段（tags / 适用场景）写在下面的 META 里。曲库不设授权/发布状态（2026-10-24 用户裁决：全部本地资源）。
改判定口径改 META，改测量改上游脚本 —— 不要让 manifest 变成手工维护的表。
"""
import datetime
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / 'assets' / 'bgm'
SFX = ROOT.parent / 'sfx'

# id -> 人工判定字段。指标（重心/BPM/调）由脚本填，这里只写"这首曲子适合干什么"
META = {
    # ---------------- 榜单候选（网友上传版，仅试听） ----------------
    '01-track-in-time-piano': dict(
        tags=['纯钢琴', '极亮', '回忆感'],
        ritual_swell_db=0, ritual_flash_boost_db=0, peak_tamer_threshold_db=-6.5,
        note='楠楠钢琴演奏。重心 539Hz 是库里最亮的一首，中频占 90%，垫在低沉男声下会显得"薄"。'
             '电平极轻，靠 volume 补不回来，必须带 gain_db 才垫得住。'),
    '02-weiyi-piano': dict(
        tags=['抒情', '暖', '电平不合格'],
        note='rms −28.9 全库最轻，加增益后 TP 触顶、loudnorm 转压限，比例到不了当前全库目标。'
             '硬用会让垫底乐明显偏轻 —— 除非重做母带，否则别选。'),
    '03-jingjicang-piano': dict(
        tags=['亮', '轻快', '短'],
        note='108.6s，65s 片够用；再长就要循环拼接。重心 458Hz 偏亮，适合节奏轻的内容。'),
    '04-felicity-pure': dict(
        tags=['小调', '抒情', '中速'],
        note='F minor，情绪偏沉，和"示例账号"的独白气质最接近的一首之一；按当前全库目标定标。'),
    '05-sacred-play-secret-place': dict(
        tags=['暗底', '低频厚', '最贴赛道'],
        note='重心 339Hz / 低频 43%，是全库最接近赛道实测（299Hz / 低频 59%）的一首。'
             '要"像同赛道"就选它；按当前全库目标定标。'),
    '06-kiss-at-dusk': dict(
        tags=['黄昏', '柔和', '亮'],
        note='重心 511Hz，亮但低音量足（31%），不刺耳。202s 长度足够覆盖长片。'),
    '07-qifengle-piano': dict(
        tags=['情绪上扬', '低中平衡', '偏快'],
        ritual_swell_db=0, ritual_flash_boost_db=0,
        note='低频 50% / 中频 50%，是候选里频谱最平衡的一首；85 BPM 比赛道均值（52~67）快，'
             '适合情绪推进段，不适合沉静叙述。'),
    '08-tuikaishijie-piano': dict(
        tags=['纯钢琴', '71s', '电平不合格'],
        note='只有 71.2s（65s 片刚好够，不留余量），且 rms −27.1 需极大增益仍到不了当前全库目标。'
             '唯一可用场景是短片；正式使用建议换同曲的正常电平版本。'),
    '09-zhuiguangzhe-piano': dict(
        tags=['清透', '成长感', '亮'],
        note='重心 450Hz、C major，是全库唯一大调且明亮的曲子 —— 用在"收束/向上"的结尾段。'),
    # ---------------- assets/sfx 现役曲目 ----------------
    # 2026-10-23 曲库治理：beautiful-dream-493 等 6 首旧 Mixkit 曲目已物理删除
    # （manifest 同步移除，git 历史可查），这里不再登记 —— 登记了重跑会在文件检查处 SystemExit。
    'old-old-love-1038': dict(
        tags=['现役', '低频厚', '基准'],
        note='27/30 集在用的现役曲，也是全部定标的基准。2026-10-26 全库目标下调 1.5dB；'
             '具体 volume/比例见 volume_note。⚠ 结尾带人声哼唱，必须配 tail_devoice: [300, 3000]。'),
}

# 老集写的是裸文件名（在 assets/sfx 下），新集写 candidates/ 前缀 —— 显式指定，
# 免得 `glm bgm use` 把老集的 track 改写成 ../sfx/xxx.mp3 这种丑形态。
TRACK_REF_OVERRIDE = {
    'old-old-love-1038': 'old-old-love-1038.mp3',
}

# 定标记录的 id 别名（基准曲在 _calibration.json 里叫 ref-<名字>）
CALIB_ALIAS = {
    'old-old-love-1038': 'ref-old-old-love',
}

SFX_TITLES = {
    'old-old-love-1038': ('Old Old Love', 'Mixkit'),
}


def main():
    ingest = {r['id']: r for r in json.load(open(ROOT / '_ingest.json'))}
    metrics = {m['id']: m for m in json.load(open(ROOT / '_metrics.json'))}
    calib = {c['id']: c for c in json.load(open(ROOT / '_calibration.json'))}

    tracks = []
    for tid, meta in META.items():
        is_sfx = tid in SFX_TITLES
        m = metrics.get(tid, {})
        # 定标脚本把基准曲单独记成 ref-<名字>（它同时是基准又是曲目）。
        # 映射显式写在这里 —— 用 tid == '...' 的内联特判，下一首基准曲出现时必然踩空。
        c = calib.get(tid) or calib.get(CALIB_ALIAS.get(tid, ''))
        if c is None:
            raise SystemExit(f'{tid} 没有定标数据 —— 先跑 bgm_calibrate.py')
        title, artist = (SFX_TITLES[tid] if is_sfx
                         else (ingest.get(tid, {}).get('title', tid),
                               ingest.get(tid, {}).get('singer', '')))
        rel_file = f'../sfx/{tid}.mp3' if is_sfx else f'candidates/{tid}.mp3'
        abs_file = (ROOT / rel_file).resolve()
        if not abs_file.exists():
            raise SystemExit(f'{tid} 的文件不存在：{abs_file}')
        track = {
            'id': tid,
            'file': rel_file,
            'track_ref': TRACK_REF_OVERRIDE.get(tid, f'candidates/{tid}.mp3'),
            # 字节数 = 完整性校验位。文件被替换/截断时 dur_s 不变、指标也不变，
            # 只有它能发现「清单描述的不是磁盘上这首」。`glm bgm check` 会核对。
            'bytes': abs_file.stat().st_size,
            'title': title,
            'artist': artist,
            # 时长以 metrics(ffprobe) 为准。_ingest.json 是下载时 int() 截断的整数，
            # 两者差 <1s 但不要混用 —— 它会让人以为同一首有两个时长。
            'dur_s': m.get('dur_s') or ingest.get(tid, {}).get('dur_s'),
            'kbps': m.get('kbps'),
            'gain_db': c['gain_db'],
            'volume': c['volume'],
            'volume_note': (f"完整链定标：目标比例 {c.get('target_ratio', c.get('target_ratio_db', 0)):.1f}dB，"
                            f"达成 {c['ratio']:+.1f}dB（{c['iter']} 轮）"),
            'metrics': {k: m.get(k) for k in
                        ('centroid', 'low_pct', 'mid_pct', 'high_pct', 'bpm', 'key',
                         'mode', 'key_conf', 'onsets', 'dyn_sigma', 'rms120')},
            'tags': meta['tags'],
            'note': meta['note'],
        }
        for key in ('ritual_swell_db', 'ritual_flash_boost_db', 'peak_tamer_threshold_db'):
            if key in meta:
                track[key] = meta[key]
        if tid == 'old-old-love-1038':
            track['tail_devoice'] = [300, 3000]
        else:
            # 纯音乐 / 器乐：没有人声哼唱可切，配了反而削掉结尾中频
            track['tail_devoice'] = None
        if c['note']:
            track['note'] = track['note'] + ' 定标备注：' + c['note']
        tracks.append(track)

    tracks.sort(key=lambda t: t['id'])

    ref_cal = calib.get('ref-old-old-love', {})
    ref_offset = ref_cal.get('target_offset_db', 0)
    doc = {
        'version': 1,
        'updated': datetime.date.today().isoformat(),
        'note': '唯一事实源。改曲目改这里的 META 再重跑 bgm_build_manifest.py；'
                '不要手改本文件（会被下一次生成覆盖）。',
        'calibration': {
            'chain': 'tone → amix(normalize=0) → loudnorm(I=-14,TP=-2,LRA=11)',
            'metric': '停顿处 RMS p10 − 人声 RMS p95（16kHz 单声道）',
            'reference': (f"old-old-love-1038 @ gain_db={ref_cal.get('gain_db', 0):+.1f} / "
                          f"volume={ref_cal.get('volume', 1.0):.2f}"
                          f"（全库目标偏移 {ref_offset:+.1f}dB）"),
            'target_ratio_db': ref_cal.get('ratio', 0),
            'target_offset_db': ref_offset,
            'tolerance_db': 0.3,
            'g_max_db': 29.5,
        },
        'dirs': {'sfx 现役': '../sfx/', 'candidates': 'candidates/'},
        'tracks': tracks,
    }
    out = ROOT / 'manifest.json'
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    print(f'{out}  {len(tracks)} 首')
    for t in tracks:
        print(f"  {t['id']:32s} vol {t['volume']:.2f} gain {t['gain_db']:+.1f}dB "
              f"心{t['metrics']['centroid']:>4} {t['metrics']['bpm']:>5.1f}BPM")


if __name__ == '__main__':
    main()
