#!/bin/sh
# Chrome 启动包装器：在当前执行环境（外层已有进程沙箱）里，Chrome 自身的
# sandbox 初始化会失败（"sandbox initialization failed: Operation not permitted"），
# 导致 headless Chrome 起不来、puppeteer 等 ws endpoint 超时。
#
# 用途：给 Chrome 补一个 --no-sandbox，绕过它自己的进程沙箱。
# 用法（不动 serve.cjs / config.cjs）：
#   CHROME_BIN=<此文件路径> node serve.cjs --account "示例账号"
# config.cjs 里 CHROME = process.env.CHROME_BIN || <默认路径>，所以这里注入即可生效。
#
# ⚠️ 在普通终端（无外层沙箱）直接用默认 Chrome 路径即可，不需要这个包装器。
exec "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --no-sandbox "$@"
