#!/usr/bin/env bash
# 建素材池 —— 一条命令把某个 motif pack 的候选池拉齐（搜候选 → 判色 → 下载 → 入账）
#
# 用法:
#   scripts/build_pool.sh sea                      # 用内置的 sea 词表
#   scripts/build_pool.sh mist "green mist" "foggy"  # 没有内置词表的 pack，显式给词
#
# 🔴 为什么要在**你自己的终端**跑（`SRC=pixabay` 时）：
#   Agent 执行环境的网络出口在境外（洛杉矶机房），在那里测速和下载都不代表你本机
#   —— 见 references/素材源速度调研.md 的「测量环境警告」。本机跑通常快得多。
#   而且实测 **Pixabay API 与网页从那个出口直接 403**（数据中心 IP 被挡），
#   Agent 侧整条断掉。`SRC=mixkit` 是唯一免 key、Agent 侧也通的渠道
#   （实测 2.4 MB/s），但要的判断口径见 fetch_mixkit.py 头部。
#
# 幂等：已下好的素材自动跳过（并且不重复占 API 额度），中断了直接重跑即可。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PY="${PYTHON:-python3}"
SRC="${SRC:-pixabay}"          # pixabay | pexels | mixkit（各自的 fetch_<src>.py，CLI 同形）
FETCH="$HERE/fetch_${SRC}.py"
[ -f "$FETCH" ] || { echo "没有这个素材源脚本：$FETCH（可选 pixabay / pexels / mixkit）"; exit 2; }

PACK="${1:-sea}"
shift || true
OUT="$ROOT/assets/pool/$PACK"
LEDGER="$OUT/POOL.md"
CAND="$OUT/CANDIDATES.txt"

mkdir -p "$OUT"

# 词表：**只用颜色指向明确的词**。实测通过率 `turquoise sea` 36% vs 泛题材词 0~7%
# —— 池子的出料率由关键词决定，不是由 pack 决定（详见 runbook §4「素材池」，同目录 POOL.md）。
# 同一规律在 Mixkit 上也成立（2026-10-11 实测 n=274）：精确色词 30.9% vs 泛词 12.8%。
if [ "$#" -gt 0 ]; then
  QUERIES=("$@")
elif [ "$SRC" = "mixkit" ]; then
  # Mixkit 索引里 `emerald sea` / `teal ocean` 是 0 命中，换成实测有量的词
  case "$PACK" in
    sea) QUERIES=(
      "turquoise sea" "turquoise water" "green sea" "emerald water"
      "lagoon" "teal" "turquoise"
    ) ;;
    *)
      echo "「$PACK」没有 mixkit 词表。请显式给关键词，例如："
      echo "  SRC=mixkit $0 $PACK \"turquoise water\" \"teal lagoon\""
      exit 2
      ;;
  esac
else
  case "$PACK" in
    sea) QUERIES=(
      "turquoise sea" "emerald sea" "green sea water" "teal ocean"
      "turquoise water" "green lake water" "emerald water"
      "green ocean" "turquoise waves" "green water surface"
    ) ;;
    *)
      echo "「$PACK」没有内置词表。请显式给关键词，例如："
      echo "  $0 $PACK \"green water\" \"teal surface\""
      exit 2
      ;;
  esac
fi

echo "== 1/2 搜候选   pack=$PACK   ${#QUERIES[@]} 个词   （每词 1 次 API，最多 200 条）=="
: > "$CAND"
for q in "${QUERIES[@]}"; do
  n=$(PYTHONPATH="$HERE" "$PY" "$FETCH" search "$q" --limit 200 --min-duration 12 2>/dev/null \
      | awk '/^[0-9]/{print $1}' | tee -a "$CAND" | wc -l | tr -d ' ')
  echo "  $q → $n 条"
done
# 去重 + **打乱**：候选默认按 id 升序 —— 老素材永远排前面，而「取前 N 条」就变成
# 反复从同一批旧素材开始，不是无偏抽样。打乱后前 N 条才代表整个候选集。
sort -u "$CAND" | awk 'BEGIN{srand()} {print rand()"\t"$0}' | sort -k1,1n | cut -f2 > "$CAND.tmp"
mv "$CAND.tmp" "$CAND"
echo "  去重后 $(wc -l < "$CAND" | tr -d ' ') 条候选（已打乱）→ $CAND"

echo
# 候选通常几百条，但池子只要几十条 —— 全下会白烧几 GB 和几小时。
# 实测通过率 ~27%，240 条候选够筛出 ~60 条合格。要更多：MAXCAND=500 $0 $PACK
MAXCAND="${MAXCAND:-240}"
echo "== 2/2 下载   （逐条判色 → 下载 → 自动入账；已下好的自动跳过）=="
echo "   API 内置限流 ~85 次/分；下载并发 --jobs 4"
echo "   本轮最多下 $MAXCAND 条候选（共 $(wc -l < "$CAND" | tr -d ' ') 条可选）"
# 每 40 个 id 一批，避免命令行过长
head -n "$MAXCAND" "$CAND" | xargs -n 40 "$PY" "$FETCH" fetch -o "$OUT" \
      --episode pool --ledger "$LEDGER" --max-height 1080 --jobs 4

echo
echo "== 完成 =="
printf '  素材: %s 条 / %s\n' \
       "$(ls -1 "$OUT"/*.mp4 2>/dev/null | wc -l | tr -d ' ')" \
       "$(du -sh "$OUT" | cut -f1)"
echo "  台账: $LEDGER"
echo
echo "  下一步（人工，机器替代不了）:"
echo "    · 抽帧亲眼看地域与调性 —— 分类名和地域都会骗人（runbook §4）"
echo "    · 不合格的删掉：mp4 和 POOL.md 那行一起删（留着会被 glm pool 取给某一集）"
echo "    · 取用走 glm pool —— 别手工 cp（glm check 第 6 条只认池内同名文件，"
echo "      分界常量 POOL_EPOCH_EP：ep ≥ 12 阻塞）"
