---
name: audio-story-video-wizard
description: 制作音频优先的竖屏书评、金句和有声故事视频，包含文稿、配音、素材、字幕、预览与成片验收；不用于单独写稿、单张生图或普通视频剪辑。
---

# 音频故事视频向导

把一本书或一个主题制作成可验收、可恢复的竖屏短视频。宿主无关：支持读写文件、执行命令的 Agent 可以执行；能力不足时按降级路径交付。

实拍优先，静态图仅为显式兜底。默认使用本地 VoiceStudio 配音、ffmpeg 合成和中英双语字幕；实际参数以本集 episode.yaml 为准。默认目标 54 秒，通常参考 50~59 秒形态，成片长度以音频实测为准。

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
node <技能目录>/cli/glm.mjs init <本集目录> --title "<标题>" --duration 54 --host <宿主>
cd <本集目录>
node <技能目录>/cli/glm.mjs doctor
node <技能目录>/cli/glm.mjs status
node <技能目录>/cli/glm.mjs run --dry-run
node <技能目录>/cli/glm.mjs run
~~~

## 6 道硬门控

1. 选题、时长、书目未确认，不动笔。
2. 文案未定稿，不做正式配音。
3. 画面与字幕样式未确认，不做全量合成。
4. 预览未验收，不渲染成片。
5. 未获授权，不调用任何付费 API。
6. 未获单独授权，不发布、不上传、不改频道或合集设置。

前四道由状态机和生产命令检查。人工先进入要确认的阶段，验收后在同一阶段记录确认，例如当前阶段是 SCRIPT：

~~~bash
node <技能目录>/cli/glm.mjs advance --to SCRIPT --closing-status 已确认 --note "<验收依据>"
node <技能目录>/cli/glm.mjs run
~~~

closing-status 记录的是执行命令前的当前阶段。没有进入目标阶段时，不要用它声称目标已经验收。返工使用 advance --to <最早受影响阶段> --status 需要返工，目标与下游的旧确认会失效，产物保留供对比。

glm run 在 SCRIPT、VISUAL、PREVIEW 等尚未人工确认的阶段停下。退出码 3 表示门控未满足，4 表示缺输入或等待确认，1 表示检查或执行失败，0 才表示该命令完成。

## 按阶段读取

| 阶段或问题 | 阅读入口 | 执行要求 |
|---|---|---|
| BRIEF | [需求模板](assets/brief-template.md)、[阶段流程](references/workflow.md) | 确认书目、主题、目标时长和范围 |
| BENCHMARKS | [对标方法](references/benchmark-playbook.md) | 区分实测、推算与未知，OCR 引用人工核对 |
| WRITING_PACK / SCRIPT | [写作与审稿](references/writing-and-review.md)、[文笔工序](references/narration-craft.md)、[写手规则](assets/writer-rules.md) | 采用本集 script.framework 和 template；事实和摘抄有可追溯来源 |
| VOICE | [配音选型](references/voice-selection.md)、生产手册 §3 | 保留已确认的音色；修改参数后重建音频与时间轴 |
| VISUAL | [风格与素材](references/style-pack.md)、[开场结构](references/intro-template.md)、生产手册 §4 | 从素材池取料，抽帧看调性与地域，不用文件名代替判断 |
| SUBTITLE | 生产手册 §5 | 配音变化后重建；英文用中文原文或起声时间锚定 |
| PREVIEW / FINAL_RENDER | 生产手册 §6、[运行契约](references/runtime-contract.md) | 机检、抽帧、完整试听后再确认 |
| HyperFrames 替代路线 | [渲染注意事项](references/hyperframes-pitfalls.md) | local() 字体需用 scripts/check_font_face_local.py 检查 |
| FEEDBACK | [复盘流程](references/workflow.md) | 使用本集 publish.platform；未知数据留空，不编造指标 |
| 状态字段 | [状态规范](references/state-schema.md) | 进度不替代真实产物；返工撤销旧确认 |

对标禁用句、摘抄配比、认知槽与落点规则以写手规则为准。不要把某个账号的句式当成通用模板。

## 生产约束

- 时长预算：中文字数 = duration_s ÷ 60 × wpm。改时长或语速预算后重新检查文稿。
- 配音引擎支持 voicestudio、volc 和 edge-tts。VoiceStudio 按统一计划合成语义单元，缓存与新候选都经内容验收后装配样本级时间轴；身份漂移、识别失败和候选耗尽时停止交付，契约见运行契约。
- 识别器词表外的音节（如 `póu`）音节比对判不了：用 `glm voice-accept --unit <id> --reason "<听审依据>"` 登记人已听审的那条原声（绑定音频 SHA256），重跑 voice 后以 `accepted` 放行。不是免验收标记，登记前必须真的人耳听过。共享判据文件（voice_content.py 等）一改会让全部分集验收过期，先跑 `scripts/audit_voice_acceptance.py <工作区>` 查过期，单集问题优先走分集配置。切换引擎或音色属于内容选择，先确认；已有确认不重复索取。
- 素材使用 glm pool，色域使用 glm color。clips 与书封是本集资产；书封末张必须对应本集书目。
- 一集内同一实拍素材只使用一次。开场占用的文件不再排进正文；素材短于分段时长要补料或调整结构。
- 静态图兜底使用 Ken Burns 缓推、交叉溶解和可配置颗粒层；不能静默改变已确认的素材模式。
- 缺素材、英文、字体或音效时先明确缺口。不能以命令退出正常推断成片完整。
- 开场、字幕、封面共用版式和时间轴口径。栏目语、书名开窗等大字窗口仅抑制对应字幕，不能屏蔽整个开场。
- 修改音频后依次重建 subtitle、assemble，并重新 check 与人工验收。输出指纹不符时缓存失效。
- 不手工调整缓存代际来掩盖错误。改变分段实现时同步检查 commands.mjs 中 segKey 的真实依赖。
- 发布封面使用 glm cover；音效试听使用 scripts/sfx_audition.py。成品响度和峰值以成片实测为准。
- 新能力落地标准：口径保持单一真相源，同时接入配置默认、命令入口、成品判据、行为测试和对应参考文档。默认值在 EPISODE_DEFAULTS，模板只说明参数。

## 降级路径

- 无 shell：给出本集需要的命令和验收清单，用户运行后读取实际产物。
- 无本地 TTS：先说明可用替代及听感差异；系统 say 不产出字幕，需要补时间轴。
- 无 vision：完成数量、尺寸、格式检查，图像内容与地域交给用户验收。
- 无登录态浏览器、OCR 或 ASR：请用户提供可用证据，明确证据等级，不能补写假读数。
- 素材源按实际可达性选择：Mixkit 使用 scripts/fetch_mixkit.py；Pexels 需要 PEXELS_API_KEY，Pixabay 需要 PIXABAY_API_KEY。建池与单集取用分开执行。

## 凭据与清理

只检查密钥是否配置，绝不读取明文或让用户贴进会话。环境变量可能仅在交互式 shell 中加载，不能仅凭非交互 shell 的空值判断未配置；必要时用 zsh -ic 只验证存在性。

密钥、cookie 和账号登录态不得进入项目提示词或输出日志。付费 API 和发布动作必须在用户已授权的范围内。

分集产物清理由 scripts/episode_cleanup.py 执行，默认只演练。看过清单并得到删除授权后才能 --apply；保留母片、剧本、音频、字幕、共享资源与来源台账。

## 完成判据

成片通过机器检查和人工验收，项目文件可恢复，交付说明与真实产物一致。分别说明未做、已做待验、已验收；记录真实工时与人工干预，不因一条样片成功声称整条流程稳定。
