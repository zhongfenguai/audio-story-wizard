#!/usr/bin/env python3
"""快闪音效「试听包」生成器 —— 把候选素材**按产线的电平口径**渲染成一条可连续听的音频。

为什么要有它(2026-10-09):选音效是**人耳判据**,但听"素材原声"会骗人 ——
素材出厂电平参差极大(放映机 -28.4dB / 快门 -22.2dB,差 6dB),直接听会按"谁响"来选,
而产线里每轨都有各自的 volume,响度是可以配的。所以这里先按**角色**把电平对齐,
再去听音色。对齐口径 = ep010 现用素材在产线里的**折算后电平**:

  床(bed)   RMS 对齐  -26.1 dB   (= movie-projector-1441  -28.4 + 20log10(1.30))
  点(tick)  PEAK 对齐  -1.0 dBFS (= camera-click-1434 逐本打点,削顶上限就设在这)
  落点(card) PEAK 对齐 -7.0 dBFS (= page-turn-single-1104 -3.9 + 20log10(0.70))

用法:
    python3 scripts/sfx_audition.py <spec.json> <输出.mp3>

spec.json:
{
  "raw":  [{"id":"1442","file":"/path/1442.mp3","role":"bed","label":"床·放映机高速"}, ...],
  "sets": [{"label":"方案一 · 纸感","bed":"1096","tick":"2384","card":"1104"}, ...]
}
其中 sets 里的 bed/tick/card 是 `raw` 的 id(用于取电平折算),素材路径从 raw 里查。
"""
import json
import os
import subprocess
import sys
import tempfile

FF = os.environ.get("FFMPEG", "ffmpeg")
VOICE = os.environ.get("SAY_VOICE", "Tingting")

# 产线折算后电平(基准见模块 docstring)
TARGET = {"bed": ("rms", -26.1), "tick": ("peak", -1.0), "card": ("peak", -7.0)}

SR = 48000
FMT = f"aformat=sample_rates={SR}:channel_layouts=stereo"
CEIL_DB = -1.5      # 试听件统一峰上限,避免"谁削顶谁听着刺"带偏判断


def run(args, **kw):
    p = subprocess.run(args, capture_output=True, text=True, **kw)
    if p.returncode != 0:
        raise RuntimeError(f"命令失败:{' '.join(args[:6])}...\n{p.stderr[-800:]}")
    return p


def probe_levels(path, dur=None):
    """返回 (rms_db, peak_db)。dur 给定时只看前 dur 秒 —— 与产线 atrim 后的口径一致。"""
    import re
    cmd = [FF, "-hide_banner", "-nostats", "-i", path]
    if dur:
        cmd += ["-t", str(dur)]
    cmd += ["-af", "volumedetect", "-f", "null", "-"]
    p = subprocess.run(cmd, capture_output=True, text=True)
    txt = p.stderr
    m_rms = re.search(r"mean_volume:\s*(-?[\d.]+) dB", txt)
    m_pk = re.search(r"max_volume:\s*(-?[\d.]+) dB", txt)
    if not m_rms or not m_pk:
        raise RuntimeError(f"读不到电平:{path}")
    return float(m_rms.group(1)), float(m_pk.group(1))


def duration(path):
    p = subprocess.run([FF, "-hide_banner", "-i", path], capture_output=True, text=True)
    import re
    m = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", p.stderr)
    if not m:
        raise RuntimeError(f"读不到时长:{path}")
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


def gain_for(path, role, dur=None):
    """把素材折算到该角色的目标电平,返回线性增益(float)。"""
    kind, target = TARGET[role]
    rms, peak = probe_levels(path, dur)
    cur = rms if kind == "rms" else peak
    return 10 ** ((target - cur) / 20.0)


def to_wav(src_args, dst, gain, dur, fade=0.25):
    """渲染成统一规格 wav:48k 立体声 + 线性增益 + 尾部淡出。"""
    af = [FMT, f"volume={gain:.4f}"]
    if dur:
        af.append(f"atrim=0:{dur:.3f}")
        if fade and dur > fade * 2:
            af.append(f"afade=t=out:st={dur - fade:.3f}:d={fade:.3f}")
    af.append("asetpts=PTS-STARTPTS")
    run([FF, "-y", "-loglevel", "error", *src_args, "-af", ",".join(af), dst])


def label_wav(text, dst):
    """生成中文语音标签(自带 0.2s 静音头尾),用它避免"第 3 个是哪个"的歧义。"""
    with tempfile.NamedTemporaryFile(suffix=".aiff", delete=False) as f:
        aiff = f.name
    subprocess.run(["say", "-v", VOICE, "-o", aiff, text], check=True)
    run([FF, "-y", "-loglevel", "error", "-i", aiff,
         "-af", f"{FMT},adelay=150:all=1,apad=pad_dur=0.20,asetpts=PTS-STARTPTS", dst])
    os.unlink(aiff)


def silence(dst, dur):
    run([FF, "-y", "-loglevel", "error", "-f", "lavfi",
         "-i", f"anullsrc=r={SR}:cl=stereo", "-t", str(dur), dst])


def render_set(spec_raw, item, dst, lead=0.5, flash=1.30, tail=0.90):
    """把一条快闪段(0.5s 前导 + 1.3s 快闪 + 尾部)渲染出来 —— 参数照抄产线 assemble。

    lead/flash/tail 可由 spec 顶层同名键覆盖(2026-10-25:快闪加长到 1.6s 后,
    写死的 1.3s 会把"减速收尾"型音效的尾巴切掉,试听失真)。
    两遍:先按角色电平对齐混一版,再整体峰归一到 -1.5 dBFS 出成品。
    为什么要第二遍:九枪瞬时峰叠在床底噪上,现状那套(点 vol 2.0)实测已经**削顶**;
    试听件再削一次就没法比音色了。峰归一**不改变三轨之间的相对关系**,只把上限抬平。
    """
    by_id = {r["id"]: r for r in spec_raw}
    beds = [by_id.get(item.get("bed")), by_id.get(item.get("tick")), by_id.get(item.get("card"))]
    step = 4 / 30.0          # fSlot − xfF = 4 帧 @30fps(交叉溶解吃掉重叠)
    gains = {}
    for role, r in zip(("bed", "tick", "card"), beds):
        if r:
            gains[role] = gain_for(r["file"], role, flash if role == "bed" else None)

    ins, labels = [], []
    for role, r in zip(("bed", "tick", "card"), beds):
        if r:
            ins += ["-i", r["file"]]
            labels.append(role)
    fc = []
    for i, role in enumerate(labels):
        base = f"[{i}:a]{FMT}"
        if role == "bed":
            fc.append(f"{base},atrim=0:{flash:.3f},volume={gains['bed']:.4f},"
                      f"afade=t=in:st=0:d=0.10,afade=t=out:st={flash - 0.25:.3f}:d=0.25,"
                      f"adelay={int(lead * 1000)}:all=1[b]")
        elif role == "tick":
            n = 9
            outs = "".join(f"[t{k}]" for k in range(n))
            fc.append(f"{base},asplit={n}{outs}")
            for k in range(n):
                t = int((lead + k * step) * 1000)
                fc.append(f"[t{k}]atrim=0:{step:.3f},volume={gains['tick']:.4f},"
                          f"adelay={t}:all=1[t{k}v]")
        else:
            fc.append(f"{base},volume={gains['card']:.4f},"
                      f"adelay={int((lead + flash) * 1000)}:all=1[c]")
    n_in = 1 + (9 if "tick" in labels else 0) + (1 if "card" in labels else 0)
    mix = "".join(["[b]"] + [f"[t{k}v]" for k in range(9) if "tick" in labels]
                  + (["[c]"] if "card" in labels else []))
    total = lead + flash + tail
    fc.append(f"{mix}amix=inputs={n_in}:duration=longest:normalize=0,"
              f"apad=whole_dur={total:.3f},atrim=0:{total:.3f},asetpts=PTS-STARTPTS[out]")
    raw = dst + ".raw.wav"
    run([FF, "-y", "-loglevel", "error", *ins, "-filter_complex", ";".join(fc),
         "-map", "[out]", raw])
    _, peak = probe_levels(raw, None)
    trim = round(CEIL_DB - peak, 2)        # 峰归一到 CEIL_DB
    run([FF, "-y", "-loglevel", "error", "-i", raw,
         "-af", f"{FMT},volume={10 ** (trim / 20):.6f}", dst])
    os.unlink(raw)
    return total, trim


def main():
    spec = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    tmp = tempfile.mkdtemp(prefix="sfxaud-")
    parts = []

    def add(name):
        parts.append(os.path.join(tmp, name))

    label_wav("快闪音效，候选素材试听", os.path.join(tmp, "p000.wav")); add("p000.wav")
    k = 0
    for r in spec.get("raw", []):
        if r.get("sample", True) is False:
            continue                     # 只当折算基准用(现用素材),不出试听段
        k += 1
        label_wav(f"素材 {k}", os.path.join(tmp, f"p{k:03d}a.wav")); add(f"p{k:03d}a.wav")
        d = 1.5 if r["role"] == "bed" else min(duration(r["file"]), 1.6)
        g = gain_for(r["file"], r["role"], None)
        to_wav(["-i", r["file"]], os.path.join(tmp, f"p{k:03d}b.wav"), g, d)
        add(f"p{k:03d}b.wav")
        silence(os.path.join(tmp, f"p{k:03d}c.wav"), 0.25); add(f"p{k:03d}c.wav")

    if spec.get("sets"):
        label_wav("供选组合", os.path.join(tmp, "q000.wav")); add("q000.wav")
        report = []
        for j, s in enumerate(spec["sets"], 1):
            label_wav(f"方案 {j}", os.path.join(tmp, f"q{j:03d}a.wav")); add(f"q{j:03d}a.wav")
            _, trim = render_set(spec["raw"], s, os.path.join(tmp, f"q{j:03d}b.wav"),
                                 lead=spec.get("lead", 0.5), flash=spec.get("flash", 1.30),
                                 tail=spec.get("tail", 0.90))
            add(f"q{j:03d}b.wav")
            silence(os.path.join(tmp, f"q{j:03d}c.wav"), 0.30); add(f"q{j:03d}c.wav")
            report.append(f"方案 {j} · {s['label']:<10} 床={s.get('bed')} 点={s.get('tick')} "
                          f"落点={s.get('card')} · 峰归一 {trim:+.1f} dB")
        print("\n".join(report))

    lst = os.path.join(tmp, "list.txt")
    with open(lst, "w") as f:
        for p in parts:
            f.write(f"file '{p}'\n")
    run([FF, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst,
         "-c:a", "libmp3lame", "-q:a", "3", out])
    print(f"✓ {out} · {duration(out):.1f}s · {len(parts)} 段")


if __name__ == "__main__":
    main()
