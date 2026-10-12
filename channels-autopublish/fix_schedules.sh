#!/bin/sh
# 用「裸 CDP + 可信点击」批量把补发作品的定时改成各 spec 里的时间。
# 已修好：ep003 / ep005 / ep015（本来就是 12:30）、ep004、ep006。
#
# 🔴 每集前先把标签页换掉：视频号发布页跑两集就会不回 CDP 话（Page.navigate 超时），
#    换新标签是唯一稳定的解法。关标签前**必须先开一个新的**，否则 Chrome 整个退出、登录态丢。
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
    echo "########## $ep -> $when (try $try)"
    reset_tab
    if node fix_post.cjs --prefix "$pre" --when "$when" 2>&1 | tee /tmp/fix_$ep.log | grep -E "回读|TIME_VERIFY|FAIL|TIMEOUT"; then
      grep -q "TIME_VERIFY OK" /tmp/fix_$ep.log && { ok=1; break; }
    fi
  done
  [ "$ok" = "1" ] || FAIL="$FAIL $ep"
done
echo "===================== FIX_DONE failed:${FAIL:-none}"
