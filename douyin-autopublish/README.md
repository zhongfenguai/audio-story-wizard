# 抖音发布工具

账号隔离、上传填表、话题、合集、横竖封面、AI 声明勾选与回读校验、独立发布（2026-10-24 分平台：抖音默认必勾，`--no-ai-declare` 才跳过；视频号在 channels-autopublish，不带标注）。调用链和浏览器管理见 [统一发布流程](../autopublish/README.md)。

在本目录运行：

```bash
node serve.cjs --account "<账号名>" --headless
node publish.cjs --spec ../channels-autopublish/spec/epXXX.json --account "<账号名>"
# 排期依次取 --schedule、spec.douyinSchedule、spec.schedule。
node verify_form.cjs --account "<账号名>"
node do_publish.cjs --account "<账号名>" --check-only
# 核对账号 OUT 下的 form_check.json 和 ready_to_publish.png 后：
node do_publish.cjs --account "<账号名>"
```

扫码使用 `node serve.cjs --account "<账号名>" --headed`；保存或放弃表单后用 `--headless --restart` 切回后台。填表和发布必须显式给 `--account`。标题 = 《书名》（2026-10-26 裁决，两平台一致）；显式给了 `--title` 却未写进表单或不含《书名》、话题没挂成链接、横竖封面没生效时，`publish.cjs` 以 `FORM_INCOMPLETE` 退出，`do_publish.cjs` 也不会点发布。只有 `SUCCESS` 返回成功退出码。

填表、整表回读、提交共用完整性校验；正文按输入来源核对，话题逐项核对名称，排期核对目标时间与发布模式。`verify_form.cjs` 只更新 `verify_form.json`，保留 `form_check.json` 中的准备目标，检查失败后应重新填表。

账号配置与详细选项见 [多账号发布](多账号发布.md)。
