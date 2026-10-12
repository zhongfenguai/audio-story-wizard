#!/bin/sh
# 批量去掉作品定位（视频号发布页默认继承账号城市，对外可见）。
# 用法：sh fix_locations.sh ep003 ep005 ...
# 每集前换新标签页：视频号页面跑两集就不回 CDP 话；关旧页前必须先开新页，否则 Chrome 整个退出。
cd "$(dirname "$0")" || exit 1
PORT=9224

reset_tab() {
  OLD=$(curl -s --max-time 5 "http://127.0.0.1:${PORT}/json/list" | python3 -c "import sys,json;d=json.load(sys.stdin);print(' '.join([x['id'] for x in d if x.get('type')=='page']))" 2>/dev/null)
  curl -s --max-time 8 -X PUT "http://127.0.0.1:${PORT}/json/new?about:blank" >/dev/null 2>&1
  sleep 2
  for t in $OLD; do curl -s --max-time 5 "http://127.0.0.1:${PORT}/json/close/$t" >/dev/null 2>&1; done
  sleep 2
}

FAIL=""
for ep in "$@"; do
  pre=$(python3 -c "import json;print(json.load(open('spec/$ep.json'))['desc'][:10])")
  when=$(python3 -c "import json;print(json.load(open('spec/$ep.json'))['schedule'])")
  ok=0
  for try in 1 2; do
    echo "########## $ep 去定位 -> $when (try $try)"
    reset_tab
    node fix_post.cjs --prefix "$pre" --when "$when" --nolocation 2>&1 | tee /tmp/loc_$ep.log | grep -E "去|作品上回读|TIME_VERIFY|FAIL|TIMEOUT"
    grep -q '"place":null' /tmp/loc_$ep.log && grep -q "TIME_VERIFY OK" /tmp/loc_$ep.log && { ok=1; break; }
  done
  [ "$ok" = "1" ] || FAIL="$FAIL $ep"
done
echo "===================== LOC_DONE failed:${FAIL:-none}"
