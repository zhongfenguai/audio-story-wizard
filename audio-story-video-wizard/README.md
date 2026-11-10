# 音频故事视频向导

用于制作音频优先的竖屏书评和金句视频：文案、配音、素材、字幕、预览、成片检查与交付。可作为 Agent Skill 使用，也可以直接运行 Node CLI。

当前默认是 VoiceStudio 本地配音、纯静图素材和 ffmpeg 合成。素材由 glm visual 优先从本地素材池准备（或从夸克按需补充），背景保持账号统一观感，不跟书目或文稿题材绑定。新集 visual.mode 为 static（1 条品牌开场视频 + 至少 10 张正文摄影图，单镜停留 ≈5.8s）；hybrid 额外掺 1 段实拍，video 为全视频模式。默认账号皮肤暖调、素材窗 20–240°、人物 ≥3 张、中文单语字幕；配音引擎、时长、版式及字幕参数集中在 episode.yaml，默认值来自 EPISODE_DEFAULTS，本集已确认的覆盖优先。默认 65 秒、248 字/分、book-label，段落数量按内容决定；不从上一集自动继承预算。

## 开始

在本目录建立命令入口的绝对路径，进入分集目录后仍然使用这个入口：

~~~bash
GLM_ENTRY="$(pwd)/cli/glm.mjs"
node "$GLM_ENTRY" init <本集目录> --title "<标题>" --duration 65 --host <宿主>
cd <本集目录>
node "$GLM_ENTRY" doctor
node "$GLM_ENTRY" status
node "$GLM_ENTRY" run --dry-run
~~~

不要在切换目录后继续用相对的 cli/glm.mjs 路径。宿主调用 Skill 时阅读 [SKILL.md](SKILL.md)；实际制作从 [生产手册 §0](references/production-runbook.md) 开始。

## 制作与验收

流程：

START → BRIEF → BENCHMARKS → WRITING_PACK → SCRIPT → VOICE → VISUAL → SUBTITLE → PREVIEW → FINAL_RENDER → FEEDBACK

确认选题、时长和书目后进入 SCRIPT。script 生成骨架或检查已有文稿；已有稿件不会被 --force 覆盖。文稿定稿后记录人工确认，再继续：

~~~bash
node "$GLM_ENTRY" advance --to SCRIPT --closing-status 已确认 --note "<定稿依据>"
node "$GLM_ENTRY" run
~~~

此命令要求执行前已经处于 SCRIPT；closing-status 记录的是当前阶段。`ep050+` 的 run 停在 SCRIPT 等人工确认；确认只绑定 `SCRIPT.md`、`BRIEF.md` 与 `review/QUOTE_CHECK.md`，不再要求写作包或审稿。机器检查通过不能代替定稿或试听。文稿门是 `glm script --check`（报名/句长/引文/CTA），成片门是 `glm check`（媒体/字幕/响度/封面）；两者分开，都要过。

常用生产命令：

| 命令 | 产物或用途 |
|---|---|
| script | 文稿骨架与自检（`--pack-only` 已退役） |
| voice | 配音、SRT 和句级时间轴 |
| pool | 可选本地缓存取用（视频 / 摄影图），保留来源记录 |
| visual | 夸克取料、质量筛选、来源记录与联系表；显式选择才生成图片 |
| subtitle | 中文字幕（默认单语）；双语需本集配置，缺英文时生成待译清单 |
| assemble | 合成预览，保护已有母片 |
| check | 媒体、字幕、运动、响度、素材与封面检查 |
| bgm | 选曲与换曲：list / show / use / check（曲库见 `assets/bgm/`） |
| render | 母片、抽帧与交付说明 |
| cover | 当前视频选帧、横竖裁切与版本检查 |
| feedback | 制作事实与平台指标复盘 |

母片制作前必须通过 PREVIEW 人工验收。voice、assemble、render 直接调用时也检查对应进入门控。上传和发布需要用户另外授权，生产 CLI 不自动点击发布。

## 恢复与返工

在本集目录运行 status 后继续 run。修改已确认的内容时，先回退到最早受影响阶段：

~~~bash
node "$GLM_ENTRY" advance --to SCRIPT --status 需要返工 --note "<返工原因>"
node "$GLM_ENTRY" run
~~~

返工撤销该阶段及下游的旧确认，保留旧产物供对比。修改配音后重建 subtitle、assemble，并重新检查与验收。

缓存同时检查输入与输出内容指纹。历史缓存没有输出指纹时会重跑一次；已有后端句级或组级缓存仍可减少合成耗时。同一分集的变更命令按顺序执行。

退出码：0 为命令完成，1 为错误，2 为用法或初始化冲突，3 为门控未满足，4 为缺输入或等待确认。详情见 [运行契约](references/runtime-contract.md)。

## 依赖

- Node.js 22.12 或更新版本，CLI 使用内置模块。
- Python 3；基础媒体与测试依赖见 `scripts/requirements.txt`，具体配音引擎的依赖由 doctor 检查。
- ffmpeg：GLM_FFMPEG 指定路径、PATH，或 Python imageio-ffmpeg。
- VoiceStudio 引擎需要本地服务和本集指定的 profile；edge-tts 需要对应 Python 环境与网络。
- 对标深看需要登录态浏览器和 OCR；没有这些能力时使用人工提供的证据。

使用本机已有凭据，不把密钥、cookie 或浏览器 profile 上传或写进文稿。付费资源调用前明确费用与授权范围。

## 小红书文案页面

工作区根目录的小红书同步页面直接在浏览器打开。发布目录从分集配置、文稿和真实母片生成：

~~~bash
node <技能目录>/scripts/build_publish_catalog.mjs <工作区目录>
~~~

新增分集、修改发布文案或出母片后重跑，页面会包含最新分集。预览文件仅标记待验收，不能作为可发布母片提供。视频仍需人工上传。

## 验证

~~~bash
# 使用项目生产解释器；也可在自建环境先安装 scripts/requirements.txt。
TTS_PYTHON=python3 \
  python3 -m unittest discover -s tests -v
node --test tests/*.mjs
~~~

默认验证不需要付费 API 或登录态平台。浏览器与媒体体验另外执行，使用临时目录，不触碰现有发布流程。

## 阅读入口

- [SKILL.md](SKILL.md)：宿主入口、流程及授权边界。
- [生产手册](references/production-runbook.md)：制作步骤与排障。
- [运行契约](references/runtime-contract.md)：缓存、返工、退出码与恢复。
- [选品与连排规则](assets/writer-rules.md)：选书、挑句、排序、逐字核。
- [选书](references/selection.md)：句子密度、可连排性与候选淘汰。
- [来源与权利](references/content-sources.md)：书中原句、出处与隐私边界。
- [风格与素材](references/style-pack.md)：账号观感、色域与准入。
- [夸克摄影素材流程](references/quark-material-spec.md)：本机配置、取料、预算与恢复。
- [状态规范](references/state-schema.md)：状态结构与更新规则。

基于 image-story-video-wizard 二次开发，许可为 MIT，见 LICENSE。

## 发布封面选帧

新集默认从当前构建视频提取画面，不单独重排书封。`glm init` 已写入标准品牌帧 6.5s（书名卡+水印在场、书封段之后）；开场参数有改动时先运行 `cover --candidates 6,6.5,8` 查看review候选，再用 `cover --at-v <秒数> --at-h <秒数>`选定横竖版，最后 `cover --check`。没有当前预览版本或未选时间点时停止；纯封面改动不触发音频和视频重建。具体配置与兼容方式见[发布封面](references/cover-design.md)。
