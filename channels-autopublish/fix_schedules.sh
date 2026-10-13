#!/bin/sh
# 默认账号批量改定时，可信选择器与新片填表共用。
cd "$(dirname "$0")" || exit 1
[ "$#" -gt 0 ] || { echo '用法：sh fix_schedules.sh epXXX [epYYY ...]' >&2; exit 2; }
FAIL=""
for ep in "$@"; do
  pre=$(node -e 'console.log(require("../autopublish/copy.cjs").resolveChannelsSpec(require("./" + process.argv[1])).desc.slice(0, 10))' "spec/$ep.json") || exit 2
  when=$(node -e 'console.log(require("./" + process.argv[1]).schedule)' "spec/$ep.json") || exit 2
  echo "########## $ep -> $when"
  node reschedule_raw.cjs --prefix "$pre" --when "$when" || FAIL="$FAIL $ep"
done
echo "===================== FIX_DONE failed:${FAIL:-none}"
[ -z "$FAIL" ]
