---
name: audio-story-video-wizard
description: 制作音频优先的竖屏书评、金句和有声故事视频，包含文稿、配音、素材、字幕、预览与成片验收；不用于单独写稿、单张生图或普通视频剪辑。
---

# 音频故事视频向导

把一本书或一个主题制作成可验收、可恢复的竖屏短视频。宿主无关：支持读写文件、执行命令的 Agent 可以执行；能力不足时按降级路径交付。

新集默认纯静图模式（static）：1 条品牌开场视频 + 至少 10 张正文摄影静图（单镜停留 ≈5.8s）。`visual.mode` 显式选择 static、hybrid 或 video；hybrid 会额外掺 1 段实拍，只有明确需要时才开。素材数量、色域和模式的统一说明见 [风格与素材](references/style-pack.md)。默认使用本地 VoiceStudio 配音、ffmpeg 合成和中文单语字幕（双语按本集配置），账号皮肤暖调、素材窗 20–240°（暖/绿/蓝）/人物 ≥3 张（参考）。默认目标 65 秒、预算语速 248 字/分、`script.template: book-label`；本集已确认的 episode.yaml 覆盖默认，成片长度以音频实测为准，不从上一集自动继承时长。

## 交互与授权

能自主执行的步骤连续完成。需要确认、缺输入、产生费用或遇到错误时，说明：

- 现在进行到：当前阶段、已有产物和验证结果。
- 需要你：最小的具体输入或决策。
- 我的建议：明确的下一步及理由。

授权沿用当前会话中用户已经确认的范围；不能把“继续”解释成另一次付费、上传或发布的授权。人工验收与机器检查分别记录，机器自检通过不能代表内容已经定稿。

## 启动与恢复

阶段顺序：

START → BRIEF → BENCHMARKS → WRITING_PACK → SCRIPT → VOICE → VISUAL → SUBTITLE → PREVIEW → FINAL_RENDER → FEEDBACK

1. 定位技能目录和本集目录。命令入口使用技能目录下 cli/glm.mjs 的绝对路径，进入本集后继续使用同一入口。
2. 没有 PROJECT_STATE.json 时执行 init；有状态时先 status，读取 pending_request，恢复当前阶段。
3. 执行 doctor 实测依赖。只声明已实测的能力；vision 与 web_search 由宿主判断。
4. 做新集先读 [生产手册](references/production-runbook.md) 的 §0；遇到执行、缓存或返工问题读 [运行契约](references/runtime-contract.md)。
5. 状态只能经 scripts/project_state.py 修改。不要复制旧集状态，也不要手改 JSON 伪造确认。

~~~bash
node <技能目录>/cli/glm.mjs init <本集目录> --title "<标题>" --duration 65 --host <宿主>
cd <本集目录>
node <技能目录>/cli/glm.mjs doctor
node <技能目录>/cli/glm.mjs status
node <技能目录>/cli/glm.mjs run --dry-run
node <技能目录>/cli/glm.mjs run
~~~

## 6 道硬门控

1. 选题、时长、书目未确认，不动笔。
2. 文案未定稿，不做正式配音。`ep046+` 的 SCRIPT 确认须有完整写作包和结构化审稿，且认领/指认、来源与选书关联、阻塞项、复核结论均已关闭；确认绑定包、稿、审稿版本。
3. 画面与字幕样式未确认，不做全量合成。
4. 预览未验收，不渲染成片。
5. 未获授权，不调用任何付费 API。
6. 未获单独授权，不发布、不上传、不改频道或合集设置。

阶段推进与正式生产检查前四道门控；空骨架、写作包准备及只读文稿自检可提前执行，不代表文稿已获确认。人工先进入要确认的阶段，验收后在同一阶段记录确认，例如当前阶段是 SCRIPT：

~~~bash
node <技能目录>/cli/glm.mjs advance --to SCRIPT --closing-status 已确认 --note "<验收依据>"
node <技能目录>/cli/glm.mjs run
~~~

closing-status 记录的是执行命令前的当前阶段。没有进入目标阶段时，不要用它声称目标已经验收。返工使用 advance --to <最早受影响阶段> --status 需要返工，目标与下游的旧确认会失效，产物保留供对比。

glm run 在 SCRIPT、VISUAL、PREVIEW 等尚未人工确认的阶段停下。退出码 3 表示门控未满足，4 表示缺输入或等待确认，1 表示检查或执行失败，0 才表示该命令完成。

## 按阶段读取

| 阶段或问题 | 阅读入口 | 执行要求 |
|---|---|---|
| 选题与选书 | [选题与选书](references/selection.md)、[需求模板](assets/brief-template.md)、[内容来源](references/content-sources.md) | ep046+ 先定心理任务、独有发现与证据锚；内部比较候选，默认只交付一个推荐；书中事实/引文须有 QUOTE_CHECK |
| BRIEF | [需求模板](assets/brief-template.md)、[阶段流程](references/workflow.md) | 确认书目、主题、目标时长和范围 |
| BENCHMARKS | [对标方法](references/benchmark-playbook.md)、[对标账号A对标规范](references/benchmark-notes.md) | 区分实测、推算与未知，OCR 引用人工核对 |
| WRITING_PACK / SCRIPT | [写作与审稿](references/writing-and-review.md)、[写稿审稿清单](references/script-review-checklist.md)、[写作工序](references/writing-craft.md)、[写手规则](assets/writer-rules.md)、[口播审阅·语言工艺](references/narration-craft.md) | 默认 book-label；显式实验 literary-note。按心理任务写最短组织线：被理解/陪伴不强制机制，解释型稿查条件与句间因果；交稿先过认领而非指认，工艺不设配额；发布文案摘最强发现段 |
| VOICE | [配音选型](references/voice-selection.md)、生产手册 §3 | 保留已确认的音色；修改参数后重建音频与时间轴 |
| VISUAL | [风格与素材](references/style-pack.md)、[素材交接规范](references/quark-material-spec.md)、[开场结构](references/intro-template.md)、生产手册 §4 | 先从本地素材池补齐，缺口再从夸克按需补齐，输出联系表；按账号观感验收，不与内容题材绑定；BENCHMARKS 的视觉母题只作参考，不作选材判据 |
| SUBTITLE | 生产手册 §5 | 配音变化后重建；英文用中文原文或起声时间锚定 |
| PREVIEW / FINAL_RENDER | 生产手册 §6、[运行契约](references/runtime-contract.md) | 机检、抽帧、完整试听后再确认 |
| HyperFrames 替代路线 | [渲染注意事项](references/hyperframes-pitfalls.md) | local() 字体需用 scripts/check_font_face_local.py 检查 |
| FEEDBACK | [复盘流程](references/workflow.md) | 使用本集 publish.platform；未知数据留空，不编造指标 |
| 状态字段 | [状态规范](references/state-schema.md) | 进度不替代真实产物；返工撤销旧确认 |

`ep046` 起写作默认走 `book-label`（共鸣语录），也可在 BRIEF 显式选 `literary-note`（文学微解读）。唯一事实源是 [写手规则](assets/writer-rules.md)：先定心理任务、读者处境、独有发现与证据锚，再写本集主任务需要的最短组织线。被理解/陪伴稿不强制误因推翻或机制教学；解释型稿检查条件与句间因果。先检查“认领而非指认”：动作与补写内心分开，允许听众只认同一部分、仍然说不清、没有进步，不用“终于明白/讲清”验收听众。命名、排比、类比、时间纵深、词锋、回环与许可收尾按材料选，不设配额；至少一处真实具体材料仍是底线。书中事实/引文必须有 `review/QUOTE_CHECK.md`，读者评论只提炼脱敏处境。发布文案摘自旁白最强发现段，不机械抄首段。机器通过不代表温柔、共鸣或人工定稿。

## 生产约束

- 时长预算：中文字数 = duration_s ÷ 60 × wpm。改时长或语速预算后重新检查文稿。
- 选题与选书按 [选题与选书](references/selection.md)：内部保留候选比较与淘汰理由，默认只给用户一个明确推荐、依据和必要风险；不把筛选责任转成交互多选题。BRIEF 记录心理任务、独有发现、证据锚、选书理由、版本、备选和失败条件；默认 `book-label`，`literary-note` 仅显式实验，旧模板只读兼容。
- 配音引擎支持 voicestudio、volc 和 edge-tts。VoiceStudio 按统一计划合成语义单元，缓存与新候选都经内容验收后装配样本级时间轴；身份漂移、识别失败和候选耗尽时停止交付，契约见运行契约。
- 机器不能判定的读音只能在真实人耳听审后使用 voice-accept，记录绑定原声音频；不是免验收。共享配音判据变更前先审计存量验收，迁移和覆盖配置见 [运行契约](references/runtime-contract.md)。切换引擎或音色先确认，已有授权沿用。
- 新集素材优先从本地素材池准备（`glm pool`：`--pack` 取视频，`--images` 取摄影图），缺口再由 glm visual 从夸克按需补充，glm color 检查本集色域。背景按账号统一观感选择，不与书目或文稿题材绑定；分类不决定调色板。来源与 SHA256 随正式选用记录，书封末张必须对应本集书目。不得以“是否出现书中元素”或“匹配度”为由拒收、换料或要求补拍。C6a 绿系占比仅记录（绿不是硬指标）、C6b 人物 ≥3 张为参考（`PEOPLE.json` 数据底座）；干净治愈由逐图明度/饱和 + 人工验收，正脸/姿态纪律仍是人工关。
- 一集内同一实拍素材只使用一次。开场占用的文件不再排进正文；素材短于分段时长要补料或调整结构。
- **作品构成（2026-10-30 口径）**：**1 条品牌开场视频 + 多张图**。正文默认 `visual.mode: static`（纯图）；`hybrid` 会额外掺 1 段实拍，只有明确需要时才开。
- 混合模式与纯静图模式的摄影图使用 Ken Burns 缓推、交叉溶解和可配置颗粒层。素材模式由 visual.mode 决定，不能因候选文件存在而切换；未选用的候选放 review。
- 缺素材先在预算内检索其他目录和分页、下载验真，完成后再交画面验收；无法继续时说明实测阻塞与剩余缺口。英文、字体与音效缺失须明确报告，不能以命令退出正常推断成片完整。
- 开场、字幕、封面共用版式和时间轴口径。开场只此一套（2026-11-04 inkflow 定版）：**钩子（0–1.7s）→ 报名语（栏目语+书名，念不给字幕）→ 前 N-1 本别人的书封 + 末张本集书快闪（0.10–0.20s/刀、无黑场）→ 墨吞末张 + 书名字透出 → 正文第一镜 → 书名卡叠在活场景上**；C3/C4 按相对报名起点判（书名卡 ≤4.5s、正文首句 5.5–7.0s），C7 查墨/书名字/卡结构。classic/drop 仅存量兼容。**开场画面来自品牌资产 `assets/brand/opening.json`**（唯一真源，分集覆盖需 `brand_override: true`）。封面从当前视频取品牌常驻帧，快闪与墨窗禁止选帧。字幕全库统一**单行**（`max_lines: 1`，每句 ≤12 字，超长按标点拆条）。
- 修改音频后依次重建 subtitle、assemble，并重新 check 与人工验收。输出指纹不符时缓存失效。
- 垫底乐只从曲库选：`glm bgm list` 读 `assets/bgm/manifest.json`（唯一事实源），换曲用 `glm bgm use <id>`。
  它会把该曲定标过的 `volume`（BGM/人声比例）和 `gain_db`（素材电平修正）一起写入；只改 track 不改这两个值，
  垫底乐比例就会跑偏，而 loudnorm 会把整体响度拉回 −14 LUFS 把这个错误盖住，听感上只是"有点糊"。
  `glm bgm use` 只改 `audio.bgm` 块（不重写整份 yaml、保留块内注释），遇到 `segments` 分段编排会直接拒绝而不是假成功。
  `glm bgm check` 校验清单自洽（含文件字节校验位）、本集引用可解析、volume/gain 与定标一致。
  曲库不设授权/发布状态标签（2026-10-24 用户裁决），全部按本地 BGM 资源对待；`glm init` 默认随机选曲，
  换曲用 `glm bgm use --random`（技术门槛：gain>+15dB 垫不住的曲不入池；排除上一集同款防连集重复）。
- 不手工调整缓存代际来掩盖错误。改变分段实现时同步检查 commands.mjs 中 segKey 的真实依赖。
- 画面缓推与字幕逐字是"去机器感"的两条口径：zoompan 的输入必须走 `supersampled()` 上采样（`visual.zoom_supersample`，默认 3），低帧率素材由 `fpsNormalize()` 混合补帧；字幕逐字走固定打字速度（`subtitle.progressive_char_s`，默认 0.09s/字）加 `\t(\alpha)` 淡入。改任一条要同步 `tests/test_motion_smoothness.mjs` 与 runbook 联动表 #39 —— 画面抖与逐字过慢都**不报错**，只有人眼能发现。
- 交付审核：`glm assemble` 出预览即自动生成 `renders/delivery.html`（render 出母带后再生成一次补实测；也可随时 `glm deliver` 手动生成）——集中成片、发布面（文案/标签）、旁白全文与实时机检、配音与 BGM 试听、素材与联系表、横竖封面、引文核对（如引用）和人工审核勾选清单，供用户一站式审核；机检区块为页面生成时实时复算。
- 发布封面使用 glm cover，从当前视频生成候选后独立选择横竖帧；不固定截第几秒，不另做书封排版。默认标准位 6.5s（书名卡+水印在场的品牌帧），开场参数改动后以 `coverFrameFloor`/`glm cover` 打印的可用起点为准。严禁选帧落在开场书封快闪区间（代码级硬拦截；显式 `intro_flash: false` 关闭快闪时无该区间）；书封识别段与开场溶解也一律禁选。钩子文案单行容量 ≤14 字（支持自动标点折行与 \\N）。选帧和版本校验见 [发布封面](references/cover-design.md)。音效试听使用 scripts/sfx_audition.py。成品响度和峰值以成片实测为准。
- 新能力落地标准：口径保持单一真相源，同时接入配置默认、命令入口、成品判据、行为测试和对应参考文档。默认值在 EPISODE_DEFAULTS，模板只说明参数。

## 降级路径

- 无 shell：给出本集需要的命令和验收清单，用户运行后读取实际产物。
- 无本地 TTS：先说明可用替代及听感差异；系统 say 不产出字幕，需要补时间轴。
- 无 vision：完成数量、尺寸、格式检查，图像内容与地域交给用户验收。
- 无登录态浏览器、OCR 或 ASR：请用户提供可用证据，明确证据等级，不能补写假读数。
- 素材源按实际可达性选择：Mixkit 使用 scripts/fetch_mixkit.py；Pexels 需要 PEXELS_API_KEY，Pixabay 需要 PIXABAY_API_KEY。其他来源需明确选择，不自动替换夸克或把视频抽帧当摄影原图。
- 夸克会话 `SESSION` 时先用本机 `share_url` 的 share 直连（临时 `GLM_QUARK_CONFIG`，不点 GUI、不读 cookie）；分享也不可用再报告阻塞，不自动换源。

## 凭据与清理

只检查密钥是否配置，绝不读取明文或让用户贴进会话。环境变量可能仅在交互式 shell 中加载，不能仅凭非交互 shell 的空值判断未配置；必要时用 zsh -ic 只验证存在性。

密钥、cookie 和账号登录态不得进入项目提示词或输出日志。付费 API 和发布动作必须在用户已授权的范围内。

分集产物清理由 scripts/episode_cleanup.py 执行，默认只演练。看过清单并得到删除授权后才能 --apply；保留母片、剧本、音频、字幕、共享资源与来源台账。

素材池与产物的分层见 references/storage-layers.md（L0 引擎 / L1 资产库 / L2 工程 / L3 归档）。各 pack 的状态（在用/备用/空/特殊资产）与母题定位见 assets/pool/README.md。要点：L1 是**常驻素材库（不做已用回收）**，入库未用是预期状态，每 pack 需 ≥60 条、同一条素材间隔 ≥10 集保证不撞图，**禁止按引用率删备料**；scripts/prune_pool.py 保留为可选工具、默认不运行。池内账实不一致时跑 scripts/rebuild_pool_index.py（默认只演练），不要手工编辑 COLOR.json / PEOPLE.json / manifest.csv。

## 维护边界

**只维护 `ep033` 及其后的分集；`ep024`、`ep026`–`ep032` 已发布，作为历史集封存**（2026-10-27 用户裁决）。封存集**不重新合成、不重出封面、不追改配置**；它们报的「封面渲染实现变化」是预期状态，不是待修故障 —— 看到先查集号，落在封存区间就跳过。（「预览或构建输入已变化」这条硬拦截已于 2026-10-27 取消，版本只绑成片字节，见 runbook §预览版本口径。）`ep026`–`ep029` 的 `visual.mode: vinyl` 是旧模式值，不要为了让它通过而迁移。完整口径（含共享判据改动的影响面处理）见 [生产手册 §维护边界](references/production-runbook.md)。

## 完成判据

文稿先过 `glm script --check`，成片再通过 `glm check`（含对标账号A对照 C1–C6：开场五段、封面重抽、书名卡进场、钩子起声、包装参数一致、绿系/人物素材）和人工验收；项目文件可恢复，交付说明与真实产物一致。分别说明未做、已做待验、已验收；记录真实工时与人工干预，不因一条样片成功声称整条流程稳定。
