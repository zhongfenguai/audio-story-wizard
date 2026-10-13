# 视频号发布工具

上传填表、AI 标注、定时、去定位、发表与列表回读。代码调用链和浏览器管理见 [统一发布流程](../autopublish/README.md)。

在本目录运行，日常发布使用无头实例：

```bash
node serve.cjs --account "<账号名>" --headless
# 扫码时使用 --headed；保存或放弃表单后切回后台：
node serve.cjs --account "<账号名>" --headless --restart
```

| 操作 | 命令 |
|---|---|
| 后台换页，丢弃旧发布表单 | `node reset_tab.cjs` |
| 上传填表，带封面并去定位，停在预览 | `node publish.cjs --spec spec/epXXX.json` |
| 填表中途失败后补去定位 | `node nolocation_raw.cjs` |
| 对照 spec 检查整表 | `node verify_form.cjs --spec spec/epXXX.json` |
| 只检查提交条件 | `node do_publish.cjs --spec spec/epXXX.json --check-only` |
| 核对后发表 | `node do_publish.cjs --spec spec/epXXX.json` |
| 默认账号批量填表并发表 | `sh publish_new.sh epXXX epYYY` |
| 只读列表，保留发布表单 | `node read_list.cjs --json` |
| 改定时，停在提交前 | `node reschedule_raw.cjs --prefix "<描述前缀>" --when "YYYY-MM-DD HH:mm" --no-submit` |

账号参数可传给各 Node 入口；省略时取 `accounts.json` 的默认账号。排期使用可信鼠标选择器并强制回读，填表与改定时共用 `lib/schedule.cjs`。视频号标注在编辑页可能不回显，提交前必须检查当前标注。
