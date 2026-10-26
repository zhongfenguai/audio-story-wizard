#!/usr/bin/env python3
"""开场 ASR 自检 —— 对标账号A对照收尾(2026-10-26,对照方案 §5-C / intro-template 验收节)。

用本机 faster-whisper(VoiceStudio 运行时 venv,定位逻辑同 voice_content.py)词级转写
**自己成片**的开场(前 ~10s),比对三段时序与对标账号A逐帧+ASR 双实测:

    栏目语 0~1.1s(压栏目卡) → 书名 ≈2.9~4.4s(压识别段) → 钩子 ≈4.9s

用法:
    python3 scripts/opening_asr_check.py renders/ep033.mp3      # 母带开场音轨(自动 ffmpeg 抽取)
    python3 scripts/opening_asr_check.py renders/ep033.mp4 --json

输出:三段实测起点 + 与对标账号A带(0 / 2.9 / 4.9s,容差 ±1.5s)的同构判定;
退出码 0 = 同构,1 = 不同构(段缺/超带),2 = 环境缺(无 ffmpeg/whisper)。
"""
import json
import shutil
from typing import Optional
import subprocess
import sys
import tempfile
from pathlib import Path

# 对标账号A实测带(intro-template.md「取料与验收」同一口径)
YIXI = {"slogan": 0.0, "book": 2.9, "hook": 4.9}
TOL = 1.5
OPENING_S = 12.0          # 只转写前 12s:三段都在前 6s,快闪咔哒与 BGM 底更少干扰
VENV_CANDIDATES = [
    Path.home() / "Library/Application Support/VoiceStudio/runtime/project/.venv/bin/python",
]
MARKERS = {
    "slogan": ("今天分享的是", ("今天分享", "分享的是", "today")),
    "book": None,   # 书名词不固定,从 episode.yaml 读
    "hook": None,   # 钩子 = 报名段后第一句,按词序取
}


def find_venv_python():
    env = shutil.os.environ.get("VOICE_CHECK_PYTHON")
    if env and Path(env).exists():
        return env
    for p in VENV_CANDIDATES:
        if p.exists():
            return str(p)
    return None


def probe_book(root: Path):
    yaml = root / "episode.yaml"
    if not yaml.exists():
        return None
    for line in yaml.read_text().splitlines():
        s = line.strip()
        if s.startswith("name:") and "《" not in s:
            return s.split(":", 1)[1].strip().strip('"')
    return None


def main() -> int:
    src = Path(sys.argv[1] if len(sys.argv) > 1 else "").resolve() if len(sys.argv) > 1 else None
    as_json = "--json" in sys.argv
    if not src or not src.exists():
        print(__doc__)
        return 2
    if shutil.which("ffmpeg") is None:
        print("缺 ffmpeg", file=sys.stderr)
        return 2
    py = find_venv_python()
    if not py:
        print("缺 faster-whisper venv(VOICE_CHECK_PYTHON 或 VoiceStudio 运行时)", file=sys.stderr)
        return 2

    book = probe_book(src.parent.parent) if src.parent.name == "renders" else None
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "opening.wav"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(src),
                        "-t", str(OPENING_S), "-vn", "-ac", "1", "-ar", "16000", str(wav)],
                       check=True)
        code = (
            "import json,sys\n"
            "from faster_whisper import WhisperModel\n"
            "m = WhisperModel('small', device='cpu', compute_type='int8')\n"
            "segs, info = m.transcribe(sys.argv[1], language='zh', word_timestamps=True, vad_filter=True)\n"
            "words = [w for s in segs for w in (s.words or [])]\n"
            "print(json.dumps([{'t': round(w.start, 2), 'w': w.word.strip()} for w in words], ensure_ascii=False))\n"
        )
        proc = subprocess.run([py, "-c", code, str(wav)], capture_output=True, text=True, timeout=600)
        if proc.returncode != 0:
            print(f"转写失败: {proc.stderr.strip()[:300]}", file=sys.stderr)
            return 2
        words = json.loads(proc.stdout)

    # 🔴 whisper 对治愈系旁白常出繁体(实测 ep033「自在独行」→「自在獨行」),
    #    匹配前先做繁简归一 —— 不归一的话简体书名一个都命中不了。
    T2S = {"獨": "独", "們": "们", "裡": "里", "說": "说", "與": "与", "點": "点", "後": "后",
           "來": "来", "過": "过", "還": "还", "見": "见", "個": "个", "體": "体", "時": "时",
           "間": "间", "氣": "气", "東": "东", "兩": "两", "車": "车", "門": "门", "關": "关",
           "長": "长", "樂": "乐", "萬": "万", "書": "书", "無": "无", "風": "风", "雲": "云",
           "電": "电", "視": "视", "覺": "觉", "聽": "听", "寫": "写", "讓": "让", "識": "识",
           "線": "线", "熱": "热", "現": "现", "發": "发", "變": "变", "導": "导", "驗": "验",
           "藝": "艺", "運": "运", "總": "总", "顏": "颜", "聲": "声", "響": "响", "證": "证",
           "別": "别"}
    norm = (lambda w: "".join(T2S.get(ch, ch) for ch in w))

    def find_seq(needles, after: float = 0.0):
        """找 needle 词序列(逐词连续命中,词内子串即可 + 相邻词间隔 ≤1.2s),返回 (起点, 末词时间)。"""
        n = len(needles)
        for i in range(len(words)):
            if words[i]["t"] < after:
                continue
            ok = True
            prev_t = None
            for k, needle in enumerate(needles):
                j = i + k
                if j >= len(words) or needle not in norm(words[j]["w"]):
                    ok = False
                    break
                t = words[j]["t"]
                if prev_t is not None and t - prev_t > 1.2:
                    ok = False
                    break
                prev_t = t
            if ok:
                return words[i]["t"], words[i + n - 1]["t"]
        return None

    slogan = find_seq(["今天", "分享"]) or find_seq(["分享"])
    slogan_at = slogan[0] if slogan else None
    # 书名匹配:① 逐词子串序列;② 一字一词切分 + 时间连续性(相邻字间隔 ≤1.2s)的**最长后缀**兜底 ——
    #    whisper 会把长停顿后的首字错标到停顿前(ep033 实测「自」被标到 0.84s,真值 3.25s;
    #    「在獨行」三字时间连续,后缀匹配即真锚点)。
    book_run = None
    if book:
        book_run = find_seq(list(book))
        if book_run is None:
            chars = [c for c in book]
            best = None  # (匹配字数, 起点, 末字时间)
            for i in range(len(words)):
                for off in range(len(chars)):
                    seq = chars[off:]
                    k, j, last_t, run_start = 0, i, None, None
                    while k < len(seq) and j < len(words):
                        if norm(words[j]["w"]) != seq[k]:
                            break
                        t = words[j]["t"]
                        if last_t is not None and t - last_t > 1.2:
                            break
                        if k == 0:
                            run_start = t
                        last_t = t
                        k += 1
                        j += 1
                    if k >= 2 and (best is None or k > best[0]):
                        best = (k, run_start, last_t)
            if best:
                book_run = (best[1], best[2])
    book_at = book_run[0] if book_run else None
    # 钩子 = 书名念白末字(或栏目语末词,书名没识别到时)之后的第一个词。
    anchor_end = (book_run or slogan or (None,))[1] if (book_run or slogan) else None
    hook_at = next((w["t"] for w in words if anchor_end is not None and w["t"] > anchor_end + 0.3), None)

    result = {"file": src.name, "words": len(words),
              "slogan_at": slogan_at, "book_at": book_at, "hook_at": hook_at,
              "yixi": YIXI, "tolerance": TOL}
    verdict, misses = [], []
    for key, ykey, label in [("slogan_at", "slogan", "栏目语"), ("book_at", "book", "书名"), ("hook_at", "hook", "钩子")]:
        at = result[key]
        if at is None:
            misses.append(f"{label}:转写里找不到")
        elif abs(at - YIXI[ykey]) > TOL:
            misses.append(f"{label}:{at:.2f}s 偏离对标账号A {YIXI[ykey]}s 超过 ±{TOL}s")
        else:
            verdict.append(f"{label} {at:.2f}s(对标账号A {YIXI[ykey]}s)")
    result["verdict"] = "同构" if not misses else "不同构"
    result["detail"] = "; ".join(verdict + misses)

    if as_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"{src.name}: {result['detail']} → {result['verdict']}")
    return 0 if not misses else 1


if __name__ == "__main__":
    sys.exit(main())
