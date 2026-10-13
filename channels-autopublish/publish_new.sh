#!/bin/sh
# 默认账号批量发布：后台换页 → 填表（含封面和去定位）→ 发表。
# 用法：sh publish_new.sh epXXX epYYY；本命令包含真实发表。
cd "$(dirname "$0")" || exit 1
[ "$#" -gt 0 ] || { echo '用法：sh publish_new.sh epXXX [epYYY ...]' >&2; exit 2; }
FAIL=""

for ep in "$@"; do
  echo "##################### $ep"
  if ! node reset_tab.cjs; then
    echo "!!!!! $ep 换页失败"; FAIL="$FAIL $ep(reset)"; continue
  fi
  if ! node publish.cjs --spec "spec/$ep.json"; then
    echo "!!!!! $ep 填表失败"; FAIL="$FAIL $ep(fill)"; continue
  fi
  if ! node do_publish.cjs --spec "spec/$ep.json"; then
    echo "!!!!! $ep 发表失败"; FAIL="$FAIL $ep(pub)"
  fi
done

echo "===================== NEW_DONE failed:${FAIL:-none}"
[ -z "$FAIL" ]
