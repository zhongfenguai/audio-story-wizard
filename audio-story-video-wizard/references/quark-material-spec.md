# 夸克摄影素材流程

新集素材优先从本地素材池（`glm pool`）获取；本地补不齐的缺口再按本规范从夸克按需获取实拍视频与摄影原图。背景按账号治愈氛围、画质、构图、运动及重复情况选择，不与书目、文稿题材或节拍场景绑定。分类用于查找，可以跨分类取材。

## 本机配置

节点信息放在技能目录的 `.quark-materials.local.json`，或使用环境变量 `GLM_QUARK_CONFIG` 指向本机 JSON。此文件应忽略提交；不要把私人节点、分享地址、凭据和临时下载链接写进通用说明。

```json
{
  "mode": "account",
  "root_fid": "<个人网盘根节点>",
  "video_folders": ["videos"],
  "image_folders": ["photos"],
  "folders": {
    "photos": {"fid": "<图片节点>", "name": "<显示名称>"},
    "videos": {"fid": "<视频节点>", "name": "<显示名称>"}
  }
}
```

个人网盘使用 Chrome 中已有的夸克登录会话；缺少标签页时自动打开夸克页，登录失效或 Apple Events JavaScript 权限不足才报告会话阻塞。公开分享使用 `--url <分享地址>`，根目录与节点属于分享自身；不将个人网盘节点传入分享，也不因会话失败悄悄切换命名空间。分享可以浏览不代表一定允许下载，按真实接口结果报告。

## 会话阻塞：分享直连（2026-10-20 立）

`SESSION` 表示 Chrome 标签页/登录态或 Apple Events JavaScript 权限不可用，不等于分享素材不可用。按下面的顺序恢复；不点 GUI、不读 cookie、不自动换素材源：

1. 个人网盘会话正常时，仍走默认 account 模式。
2. 出现 `SESSION` 时，用本机配置里的 `share_url` 建一个临时 `mode: share` 配置；分享模式直接发 HTTP 请求，不使用 Chrome。分享页首次访问会建立访客会话 cookie，下载时随会话使用；这不是个人账号 cookie，不读取或导出 Chrome 登录态。
3. 分享也不可用（分享失效、需要提取码、无下载权限）时，停下并报告实测错误，等用户决定改用其他来源；不自动切到图库或抽帧。

临时配置只保留分享所需字段，建议放 `/tmp/quark-share.json`；不要提交，也不要打印分享地址或提取码：

```bash
python3 - <<'PY'
import json
src = '<技能目录>/.quark-materials.local.json'
d = json.load(open(src))
out = {'mode': 'share', 'share_url': d['share_url'], 'passcode': d.get('passcode', '')}
json.dump(out, open('/tmp/quark-share.json', 'w'), ensure_ascii=False)
PY
GLM_QUARK_CONFIG=/tmp/quark-share.json node <技能目录>/cli/glm.mjs quark list
GLM_QUARK_CONFIG=/tmp/quark-share.json node <技能目录>/cli/glm.mjs visual
```

分享模式的边界：

- 根节点和节点属于分享自身；个人网盘的 `root_fid`、`folders` 别名和 `video_folders`/`image_folders` 不适用。用分享内的精确 FID 或唯一目录名定位。
- 分享根目录可能包含很多大目录；全量索引容易在预算内停在 `stop_reason: budget`。先用 `quark list --folder <FID或唯一目录名>` 看结构，再用 `--folder` 定向取料；`budget` 只表示未查完，不能判定分享没有素材。
- `glm visual --folder` 同时作用于视频和图片搜索。目录只有一种媒体时，先跑一次填满该类型，再对另一类型目录跑第二次；第二次只补剩余缺口。
- 分享可浏览不代表可下载；下载失败按 `AUTH`/`DOWNLOAD`/`NETWORK` 原样报告，不回退到其他命名空间。
- 下载域名返回 412 通常是访客会话缺失；分享模式会先访问分享页并随会话带 cookie。不要改用 Chrome 账号 cookie 绕过。
- 本机默认配置保持 account 模式；分享直连使用临时配置，不因为一次 `SESSION` 改写默认来源或分享命名空间。

## 生产入口

在分集目录执行，入口始终使用技能目录下 `cli/glm.mjs` 的绝对路径：

```bash
node <技能目录>/cli/glm.mjs visual --dry-run
node <技能目录>/cli/glm.mjs visual
```

`glm run` 到达 VISUAL 时先执行素材准备，再检查并等待画面验收。默认 hybrid 模式准备一段视频和至少八张摄影原图，数量以本集配置为准；video 和 static 按各自模式补缺。默认不生成与旁白逐拍对应的场景提示词。

取料流程：清点已选素材 → 分页与子目录索引 → 排除已用来源 → 下载候选 → 解码与质量筛选 → 记录来源与内容指纹 → 正式选用 → 输出联系表。已知低清只影响对应候选，继续查找其他目录和分页；未知尺寸须实测，不能填默认尺寸。

预算来自 `visual.material_max_pages`、`material_max_candidates`、`material_max_seconds` 和 `material_max_bytes`；代码默认统一维护在 `EPISODE_DEFAULTS`。索引保存于本集 `.cache/quark/`，仅缓存元数据与续查位置；拒收一批后在剩余预算内继续下一批，重跑沿用候选与拒收记录。`video_folders`、`image_folders` 可指定账号优先检索的目录别名，其后继续根目录，均不由书目决定。预算耗尽须标记未查完，不能声称整个网盘没有合格素材。

摄影原图不足时保持已选模式和来源，报告已查范围、拒收原因和剩余数量。视频抽帧、AI 图、外部图库及全视频替换均不是默认兜底，需要明确选择相应方案。

## 浏览与人工检查

```bash
node <技能目录>/cli/glm.mjs quark list --folder <节点或别名>
node <技能目录>/cli/glm.mjs quark index --kind image --max-pages 60 --max-items 400
node <技能目录>/cli/glm.mjs quark search <文件名关键词> --kind video
node <技能目录>/cli/glm.mjs quark preview <精确FID> -o <预览目录>
node <技能目录>/cli/glm.mjs quark fetch <精确FID> -o <候选目录>
```

`fetch` 是单文件候选下载，不代表正式选用，不写入分集使用台账。自动准备由 `visual` 完成。目录名称不唯一或找不到时明确报错，不默默退回根目录。错误区分会话、权限、网络、接口响应、解码与素材不足。

## 证据与验收

- `visual/materials.json`：候选、拒收、正式选择、来源标识、SHA256、实测规格及检索范围。不可手工伪造已验证记录。
- `references/素材台账.md`：正式选用才登记；同来源同一集的重跑不重复写入，视频和图片都记录。
- `review/materials/contact-sheet.jpg`：正式素材联系表；候选留在其下的 candidates 目录，不能直接参与合成。
- 图片必须实际解码，裁切后有效尺寸足以覆盖本集内容区；文件大小不是最终画质判据。视频规格与时长来自文件实测，不能仅相信目录标签。
- 来源与内容指纹对应，不能仅靠池内同名判定来源。保留来源证据的更名可恢复，内容变化须重新验证。

机器完成尺寸、解码、去重与色域检查；画面氛围、人物、构图和运动仍须真实审阅。准备完成不等于 VISUAL 已获人工确认。
