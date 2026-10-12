#!/usr/bin/env python3
"""从剪映本地缓存里抓「文本朗读 / 试听」生成的音频，接进 glm 产线。

背景
----
剪映（JianyingPro）不开放任何 API，但它在**试听和生成朗读时会把 mp3 落到本机磁盘**。
所以「用剪映音色（火山/豆包系）」这条路的正确做法是：

    你在剪映里点一次朗读  →  剪映落盘 mp3  →  本脚本抓出来  →  glm 产线接手（字幕/画面/合成全自动）

实测路径（2026-10-01，剪映专业版 macOS）：
  ~/Movies/JianyingPro/User Data/Cache/tryInputText/<hash>/<hash>_0.mp3   # 试听缓存
  ~/Movies/JianyingPro/User Data/Cache/tryInputText/lru_cache.json        # 时间戳→hash 顺序表
  ~/Movies/JianyingPro/User Data/Cache/tts/                               # 正式朗读缓存（当前为空）
  ~/Movies/JianyingPro/User Data/Resources/templateDraft/<hash>/audio/    # 模板自带音频

限制
----
- 音色**名字**只在剪映云端，本地拿不到（hash 是服务端算的），所以抓到的文件只能按时间/时长区分。
- 「试听」缓存会被截断成几秒；要拿整段旁白必须在剪映里点**「开始朗读」**（不是试听）。

用法
----
    python jianying_grab.py --list                 # 列出最近抓到的候选（按时间）
    python jianying_grab.py --since 30 --list      # 只看最近 30 分钟
    python jianying_grab.py --latest --out /path/x.mp3   # 抓最新一个到指定位置
    python jianying_grab.py --latest --into <episode_dir>  # 抓最新一个到 <episode>/audio/
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time

JY = os.path.expanduser("~/Movies/JianyingPro/User Data")

SEARCH_ROOTS = [
    os.path.join(JY, "Cache", "tryInputText"),
    os.path.join(JY, "Cache", "tts"),
    os.path.join(JY, "Cache", "ttsTemp"),
    os.path.join(JY, "Cache", "music", "audio"),
    os.path.join(JY, "Projects"),
    os.path.join(JY, "Resources", "templateDraft"),
]

AUDIO_EXT = (".mp3", ".wav", ".m4a", ".aac", ".flac")


def ffmpeg_bin():
    """定位 ffmpeg：环境变量 > PATH > imageio_ffmpeg 自带。"""
    if os.environ.get("GLM_FFMPEG"):
        return os.environ["GLM_FFMPEG"]
    if shutil.which("ffmpeg"):
        return "ffmpeg"
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def audio_duration(path, ff):
    """用 ffmpeg -i 读时长（本机没有 ffprobe）。注意此调用必定非零退出，只能看输出。"""
    if not ff:
        return None
    try:
        out = subprocess.run(
            [ff, "-hide_banner", "-i", path],
            capture_output=True, text=True, timeout=30,
        )
        text = (out.stderr or "") + (out.stdout or "")
    except Exception:
        return None
    for line in text.splitlines():
        if "Duration:" in line:
            raw = line.split("Duration:")[1].split(",")[0].strip()
            try:
                h, m, s = raw.split(":")
                return int(h) * 3600 + int(m) * 60 + float(s)
            except Exception:
                return None
    return None


def collect(since_minutes=None):
    """扫描全部候选目录，返回 [(mtime, path, size)]，按时间倒序。"""
    cutoff = time.time() - since_minutes * 60 if since_minutes else 0
    found = []
    for root in SEARCH_ROOTS:
        if not os.path.isdir(root):
            continue
        for dirpath, _dirnames, filenames in os.walk(root):
            for name in filenames:
                if not name.lower().endswith(AUDIO_EXT):
                    continue
                full = os.path.join(dirpath, name)
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                if st.st_mtime < cutoff or st.st_size < 8192:
                    continue
                found.append((st.st_mtime, full, st.st_size))
    found.sort(reverse=True)
    return found


def main():
    ap = argparse.ArgumentParser(description="抓取剪映本地朗读/试听音频")
    ap.add_argument("--list", action="store_true", help="列出候选（默认动作）")
    ap.add_argument("--latest", action="store_true", help="抓取最新一个")
    ap.add_argument("--since", type=float, default=None, help="只看最近 N 分钟")
    ap.add_argument("--out", help="输出文件路径（--latest 时用）")
    ap.add_argument("--into", help="输出目录（会命名成 jianying_voice_<时间>.mp3）")
    ap.add_argument("--min-duration", type=float, default=0, help="只保留时长 >= N 秒的")
    args = ap.parse_args()

    ff = ffmpeg_bin()
    rows = collect(args.since)
    if not rows:
        print("没找到候选音频。先在剪映里点一次「开始朗读」或试听一个音色，再跑本脚本。")
        return 1

    # 时长过滤（只对需要时长的场景算，避免全量扫描太慢）
    if args.min_duration:
        kept = []
        for mtime, path, size in rows:
            dur = audio_duration(path, ff)
            if dur and dur >= args.min_duration:
                kept.append((mtime, path, size, dur))
        rows = [(m, p, s) for m, p, s, _ in kept]

    if not args.latest:
        print(f"找到 {len(rows)} 个候选" + (f"（最近 {args.since:g} 分钟）" if args.since else "") + "：\n")
        for i, (mtime, path, size) in enumerate(rows[:40], 1):
            t = time.strftime("%m-%d %H:%M:%S", time.localtime(mtime))
            dur = audio_duration(path, ff) if i <= 20 else None
            d = f"{dur:5.2f}s" if dur else "     -"
            rel = path.replace(JY, "…")
            print(f"{i:2d}  {t}  {size // 1024:>5}KB  {d}  {rel}")
        if len(rows) > 40:
            print(f"… 另有 {len(rows) - 40} 个")
        print("\n抓最新一个：加 --latest")
        return 0

    mtime, path, size = rows[0]
    if args.into:
        os.makedirs(args.into, exist_ok=True)
        dest = os.path.join(args.into, f"jianying_voice_{time.strftime('%H%M%S', time.localtime(mtime))}.mp3")
    elif args.out:
        dest = os.path.expanduser(args.out)
        os.makedirs(os.path.dirname(dest) or ".", exist_ok=True)
    else:
        print(f"最新一个：{path}")
        print("加 --out <文件> 或 --into <目录> 才会复制出来。")
        return 0

    shutil.copy2(path, dest)
    dur = audio_duration(dest, ff)
    print(json.dumps({
        "ok": True,
        "source": path,
        "dest": dest,
        "size_kb": os.path.getsize(dest) // 1024,
        "duration_s": round(dur, 2) if dur else None,
        "modified": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(mtime)),
    }, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
