#!/bin/sh
# 批量去掉作品定位（视频号发布页默认继承账号城市，对外可见）。
# 用法：sh fix_locations.sh epXXX epYYY
# 每集先换后台标签页，保留实例和登录态。
cd "$(dirname "$0")" || exit 1
reset_tab() {
  node reset_tab.cjs
}

FAIL=""
for ep in "$@"; do
  pre=$(node -e 'console.log(require("../autopublish/copy.cjs").resolveChannelsSpec(require("./" + process.argv[1])).desc.slice(0, 10))' "spec/$ep.json") || exit 2
  when=$(node -e 'console.log(require("./" + process.argv[1]).schedule)' "spec/$ep.json") || exit 2
  ok=0
  for try in 1 2; do
    echo "########## $ep 去定位 -> $when (try $try)"
    reset_tab || break
    node fix_post.cjs --prefix "$pre" --when "$when" --nolocation 2>&1 | tee /tmp/loc_$ep.log | grep -E "去|作品上回读|TIME_VERIFY|FAIL|TIMEOUT"
    grep -q '"place":null' /tmp/loc_$ep.log && grep -q "TIME_VERIFY OK" /tmp/loc_$ep.log && { ok=1; break; }
  done
  [ "$ok" = "1" ] || FAIL="$FAIL $ep"
done
echo "===================== LOC_DONE failed:${FAIL:-none}"
[ -z "$FAIL" ]
