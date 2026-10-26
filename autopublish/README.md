# 抖音与视频号发布流程

两边都用本机 Chrome、独立账号 profile 和固定 CDP 端口。浏览器由 `serve.cjs` 常驻，发布脚本只连接并操作页面。账号、端口、profile 和输出目录在各自的 `accounts.json` 中登记。

## 浏览器与登录

在对应平台目录运行，`<账号名>` 替换为本机已登记账号：

```bash
node serve.cjs --account "<账号名>" --headed
# 完成扫码，保存或放弃未提交表单后切回后台：
node serve.cjs --account "<账号名>" --headless --restart
```

后台实例已经启动时，后续执行 `node serve.cjs --account "<账号名>" --headless` 会输出 `ALREADY_UP`，无需重启。`--restart` 会关闭该账号浏览器及未保存页面，但沿用原 profile；其他账号实例不受影响。兼容旧的 `HEADLESS=0`，显式 `--headed` / `--headless` 优先。

共同启动实现是 [browser.cjs](browser.cjs)。它核对实际模式与 profile：请求无头时遇到有头实例会报 `BROWSER_MODE_MISMATCH`，端口实例的 profile 不符会报 `BROWSER_PROFILE_MISMATCH`。

## 抖音

```mermaid
flowchart LR
  A[serve 常驻实例] --> B[publish 上传填表]
  B --> C[回读与预览]
  C --> D[do_publish 校验并发布]
  D --> E[结果与截图]
```

1. `lib/accounts.cjs` 按显式 `--account` 解析账号，`lib/config.cjs` 提供端口、profile、OUT。
2. `publish.cjs` 通过 `lib/cdp.cjs` 连接实例，检查登录 cookie 和页面账号 uid，再进入上传页。
3. 从共享 spec 派生独立标题、正文与话题，上传视频，通过 `lib/tags.cjs` 注入话题，通过 `lib/publish_extras.cjs` 设置合集、排期与封面，通过 `lib/declare.cjs` 默认勾 AI 声明（2026-10-24 分平台：抖音必勾，`--no-ai-declare` 才跳过；视频号不标，见下）。
4. 回读并校验表单，写 `form_check.json` 和 `ready_to_publish.png`，停在预览；`verify_form.cjs` 的后续检查只写 `verify_form.json`，保留准备目标。
5. 填表、回读、提交共用 `lib/publish_guard.cjs`：核对账号、正文来源、标题（默认留空；实验臂显式给 `title` 时须仍在表单且含《书名》）、AI 声明回读一致（抖音必勾）、所有目标话题已挂成链接、横竖封面比例与目标排期。`do_publish.cjs` 校验后点发布。缺任一项不点发布，回读失败也不会覆盖准备目标。
6. 等发布结果，写 `publish_result.json` 与 `after_publish.png`。只有 `SUCCESS` 返回退出码 0；验证码、失败和结果未知均失败退出。

```bash
node publish.cjs --spec ../channels-autopublish/spec/epXXX.json --account "<账号名>"
# 只检查提交条件，不点发布：
node do_publish.cjs --account "<账号名>" --check-only
# 核对该账号 OUT 下的准备结果后：
node do_publish.cjs --account "<账号名>"
```

## 视频号

```mermaid
flowchart LR
  A[后台常驻实例] --> B[后台重建发布标签页]
  B --> C[publish 上传填表与定时]
  C --> E[预览核对]
  E --> F[do_publish 发表与列表校验]
```

1. `lib/config.cjs` 按 `--account` 或默认账号给出端口与 OUT。视频号操作默认要求实际无头实例；若仍是扫码窗口，报 `BROWSER_VISIBLE`。
2. `reset_tab.cjs` 调用 `lib/rawcdp.cjs::resetTab`，通过浏览器级 `Target.createTarget` 创建后台空白页，再关闭旧的视频号页与空白页。其他站点页面保留。重建页面会丢弃当前视频号未保存表单，适用于开始下一条作品。
3. `publish.cjs` 通过 Puppeteer 连接实例，复用平台页，进入同域表单 iframe。拦截 file chooser 上传视频，填描述和短标题（2026-10-24 起**不选 AI 标注**，回读带 AI 取值反而中止）。
4. 有排期时调用 `lib/schedule.cjs::setSchedule`：可信点击定时、日期面板、目标年月日和时分，回读必须等于目标。不可见元素、无效日期、选月失败或回读不符会中止。
5. 同一轮里换上集目录的竖封面，并把位置改成「不显示位置」。封面宽高比或位置回读不符就停，不把城市位置留到提交前。准备结果写 `form_check.json` 与 `publish_preview.png`，此时未发表。`nolocation_raw.cjs` 只用于这一步失败后的补跑。
6. `do_publish.cjs` 检查描述含《书名》、短标题、竖封面、发表按钮和「不显示位置」（AI 标注须为空）；传入 spec 时还核对描述和排期。然后发表，检查作品列表是否出现描述前缀，写 `publish_result.json` 与 `after_publish.png`。

```bash
node reset_tab.cjs --account "<账号名>"
node publish.cjs --spec spec/epXXX.json --account "<账号名>"
node verify_form.cjs --spec spec/epXXX.json --account "<账号名>"
# 只检查提交条件，不点发表：
node do_publish.cjs --spec spec/epXXX.json --account "<账号名>" --check-only
# 核对该账号 OUT 下的准备结果后：
node do_publish.cjs --spec spec/epXXX.json --account "<账号名>"
```

`spec` 字段：`video`、`hook`、`book`、`body`、`tags`，可选 `author`、`schedule`、`douyinSchedule`、`cover` 和抖音 `coverH`（旧 spec 里的 `markTag` 已随 2026-10-24 规则废弃，发布不再选 AI 标注）。排期格式为 `YYYY-MM-DD HH:mm`，使用平台本地时间；视频号用 `schedule`，抖音依次取 `--schedule`、`douyinSchedule`、`schedule`；均未提供时表示立即发表。未写 `cover` 时，两边使用视频所在集的 `renders/cover_vertical.jpg`；抖音横封面默认用同目录的 `cover_horizontal.jpg`。路径按命令当前工作目录解析。

两边的文案统一由 [copy.cjs](copy.cjs) 派生：抖音标题 = 《书名》（2026-10-26 裁决，两平台一致；10-24「留空」口径已废止，spec 里的 `title` 不再覆盖），视频号短标题同为《书名》并限 16 字；正文使用同一段 `body`，视频号追加缺少的作者书名及话题，抖音话题挂成链接。现有 spec 已迁到这个格式。视频号各入口也兼容只有 `desc` / `shortTitle` 的格式，但该格式不能供抖音派生文案；混入手写字段且与派生结果不一致时停止。

金句已经包含《书名》且没有超长时，抖音标题直接保留，避免重复追加。新分集封面从当前视频选帧：先 `glm cover --candidates ...`，再分别选横竖时间点，运行 `glm cover --check`。旧书封排版只作显式兼容。填表前验证当前PREVIEW验收及源视频/封面组指纹，不能只检查文件存在。

如果某个话题在抖音保存后被平台移除，可用 `douyinTags` 显式配置该平台的替代话题；视频号仍沿用 `tags`。这种差异应有实际保存后回读依据，不能用它掩盖自动填表失败。

```json
{
  "video": "../episodes/epXXX/renders/epXXX.mp4",
  "hook": "示例金句",
  "book": "示例书名",
  "author": "示例作者",
  "body": "示例正文。",
  "tags": ["示例话题"],
  "schedule": "YYYY-MM-DD HH:mm"
}
```

视频号不带 `--spec` 发表时，读取同账号 `form_check.json` 保存的目标；无准备记录或账号不符时停止。`nolocation_raw.cjs` 只用于填表失败后的补跑；批量新片链路直接在填表阶段完成封面与去定位。

`sh publish_new.sh epXXX epYYY` 针对默认账号顺序执行换页、填表和发表，封面与去定位在填表阶段完成；包含真实提交，不在预览处暂停。任一步失败跳过该集，最终有失败返回非零退出码。`backfill.sh` 复用同一链路，必须显式传入集数。

## 为什么会反复弹窗口

旧流程存在三个连续触发点：

- 扫码后有头实例留在端口上，`serve.cjs` 只检查端口在线，默认启动仍会复用可见窗口。
- 批处理和列表查询通过 `/json/new` 重建标签页，且列表查询会关闭所有原页面。
- 去定位、改定时直接调用 `Page.bringToFront`，每次执行都会激活浏览器。

当前默认无头发布；后台建页设置 `background: true`、`newWindow: false`，连接页面时用焦点模拟保持过渡和动画帧运行。去定位、改定时不再主动激活桌面窗口。`read_list.cjs` 使用独立后台页，结束时只关闭自己的查询页，保留待发布表单。

人工排障可以临时设置 `ALLOW_VISIBLE_BROWSER=1` 连接有头实例；此时浏览器本身可见。日常发布不设置这个变量。

## 维护入口

| 操作 | 入口 | 说明 |
|---|---|---|
| 视频号只读列表 | `read_list.cjs --json` | 保存 `list_status.json`，保留发布表单 |
| 视频号改排期 | `reschedule_raw.cjs --prefix "<描述前缀>" --when "YYYY-MM-DD HH:mm" --no-submit` | 无 `--no-submit` 时会提交 |
| 视频号批量改排期 | `fix_schedules.sh epXXX epYYY` | 与新片填表共用可信定时实现 |
| 视频号补标注、封面或去定位 | `fix_post.cjs` / `fix_locations.sh` | 修改现有作品，可能再次进入审核 |
| 抖音确认实例账号 | `whoami.cjs` | 核对登记信息与实际账号 |

`lib/rawcdp.cjs` 用于视频号的列表、定时、定位和编辑操作，避免连接重页面时启用无关 CDP 域；上传仍走 Puppeteer。它同时支持普通同域 iframe 和 Wujie 挂载的主页面 DOM：沙箱 iframe 本身不可见时，按可见宿主选择微应用，元素坐标直接使用主页面坐标。

`lib/form.cjs` 提供完整表单回读和校验，填表、整表检查与提交入口共用。上传框消失只能表示文件已被接收，准备就绪还要求视频可播放、发表按钮可用，且描述、短标题、标注和定时模式都与 spec 一致。提交阶段额外检查“不显示位置”。

`lib/list.cjs` 按 `.post-feed-item` 分别读取描述、时间与指标，避免页面文本顺序变化造成时间和下一条描述配对。主页重定向由统一导航处理，从可见“发表视频”或“全部视频”入口进入目标页面。

## 验证范围

```bash
npm run test:publish
CHROME_BIN="<Chrome 可执行文件或启动包装器>" npm run test:publish
```

不指定 `CHROME_BIN` 时只跑纯逻辑测试。指定后使用临时 profile 测试无头实例复用、模式检查、后台标签页、焦点、请求超时和重启，并用本地表单验证普通 iframe / 隐藏沙箱下的可信定时点击、整表回读和列表配对。这套自动测试不使用账号 profile，不上传或发表平台作品。

真实平台测试记录见 [测试报告](TEST_REPORT.md)。发表后的现有校验只确认列表描述前缀，未证明服务端保存的排期与全部字段完全一致。

选帧模式的表单准备与提交通过`media-evidence.cjs`共用本地版本校验：准备记录保存视频、封面和清单内容指纹，点击前再次核对；同名新文件、旧选帧、未验收视频或平台智能封面覆盖均停止。此检查不能替代平台预览的裁切人工核对，也不构成发布授权。
