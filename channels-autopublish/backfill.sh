#!/bin/sh
# 补发与新片共用发布链路，集数由调用方显式给出。
exec sh "$(dirname "$0")/publish_new.sh" "$@"
