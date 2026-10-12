#!/bin/sh
# 视频号补发：逐集「publish.cjs（上传+填表+定时） → do_publish.cjs（点发表+校验）」。
# 每集 schedule 已写在 spec 里（错峰 12:30），所以点发表后是「定时发表」而非立即上线。
# 已成功：ep014(已发) / ep003(10-11) / ep005(10-13)。本脚本跑剩下的。
cd "$(dirname "$0")" || exit 1

EPS="ep006 ep007 ep008 ep009 ep010 ep012 ep013 ep015"
FAIL=""

for ep in $EPS; do
  echo "##################### $ep : publish"
  if node publish.cjs --spec "spec/$ep.json" --account "可燃冰冰冰-"; then
    echo "##################### $ep : do_publish"
    node do_publish.cjs --spec "spec/$ep.json" --account "可燃冰冰冰-" || FAIL="$FAIL $ep"
  else
    FAIL="$FAIL $ep(fill)"
  fi
done

echo "===================== BACKFILL_DONE failed:${FAIL:-none}"
