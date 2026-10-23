# 阶段流程合同(Guided workflow)

用户交互时只引用当前阶段的小节;完整流程属于 Skill,不属于用户。

每个阶段五个字段:

- **进入条件:** 前置门控。
- **Skill 做:** 无需用户管理的自主工作。
- **交付:** 证明本阶段完成的产物。
- **L1:** 对应的执行命令(`node cli/glm.mjs ...`)。
- **门控:** 需要明确批准才能进下一阶段。全流程共 **6 道硬门控**,分两类:

| 类型 | 数量 | 门控内容 | 机器强制 |
|---|---|---|---|
| **进入门控**(拦阶段推进) | 4 | **选题/时长/书目确认→`SCRIPT`** · 文案定稿→`VOICE` · 画面与字幕样式→`PREVIEW` · 预览验收→`FINAL_RENDER` | ✅ `project_state.py advance` 越权返回退出码 3 |
| **非阶段门控** | 2 | 花钱授权(调付费 API 前)· 发布授权(终态) | 前者由 `glm visual --api` 拒绝(退出码 4);后者不存在发布命令 |

下面各阶段小节里带门控标记的共 5 处 —— 其中 4 处对应上表的进入门控,`FINAL_RENDER` 那处是发布门。其余阶段一律标 `—`,做完直接给用户看,不拦截推进。

## 写作与制作参数

写作统一见 [写手规则](../assets/writer-rules.md) 与 [写稿审稿清单](script-review-checklist.md)：新集默认 `book-emotion`，报名 + 钩子 + 一个书中场景 + 1 句核心原句 + 镜像 + 重新定义/许可；段数按内容决定，不追求 50% 摘抄。时长、音色、画面和字幕沿用本集 `episode.yaml`，不从对标复制固定预算。

## START

**进入条件:** Skill 被调用。

**Skill 做:** 定位或初始化 `PROJECT_STATE.json`;逐项实测宿主能力并写回 `host.capabilities`;区分新项目与恢复项目。

**交付:** 状态摘要、能力清单(可用/缺失)、第一个可执行请求。

**L1:** `node cli/glm.mjs status`

**门控:** —(路径无法自动确定时,才问一次项目文件夹与新/续)

## BRIEF

**进入条件:** START 完成。

**Skill 做:** 把想法变成生产简报:**时长(第一决策,秒)**、选题方向、受众画像、平台画幅、挂靠书目、本条成功标准。参数按上表自动带出。

**交付:** `BRIEF.md`(用 `assets/brief-template.md`)。

**L1:** `node cli/glm.mjs brief`

**门控:** ✅ **选题/时长/书目未经确认,不动笔。** 三段式问最多 3 问;这三项是全流程唯一一次「方向决策」——方向错了,后面每一步都在白干。

## BENCHMARKS

**进入条件:** BRIEF 完成。

**Skill 做:** **优先用 L1 深看工具做逐字稿级拆解**,不要退回人工读数:
- `glm bench <抖音链接|aweme_id>` → 登录态只读抓取 → 视频落地(自动识别 DASH / 渐进式两种流) → 烧录字幕 OCR 成逐字稿 → `BENCHMARKS.md`
- 拆到:**账号数据 / 内容形式 / 逐字稿级结构(开场句式、节拍、落点) / 爆款vs平款 / 学避决策 / 落到生产参数 / 权利边界**
- 该工具对**无烧录字幕**的视频拿不到逐字稿,如实标注,不编造。
- 方法与实测案例见 [benchmark-playbook.md](benchmark-playbook.md)。

**交付:** `BENCHMARKS.md`,每条结论带证据与来源。

**L1:** `node cli/glm.mjs bench <url|aweme_id>`

**门控:** —(对标是写作包的**输入**,不是拦路的门:它的「学/避」经 `glm script --pack-only` 抽进写作包。
不做对标也照样能写稿,只是写得没依据)

## WRITING_PACK

**进入条件:** BENCHMARKS 门控已过。

**Skill 做:** 按 [写作包清单](../assets/writing-pack-manifest.md) 准备本集核心处境、原文选段、出处和必要背景；提供组织参考，不要求固定段数或每槽必填。

**交付:** 写作包与清单,记录包版本与频道画像版本。

**L1:** `node cli/glm.mjs script --pack-only`

**门控:** —(打完包直接开写)

## SCRIPT

**进入条件:** WRITING_PACK 完成。

**Skill 做:** 按 [写作与审稿](writing-and-review.md) 起稿与审核。字数只作参考，检查主线、删除测试、原句语境与来源。修改已确认稿件先回退 SCRIPT，旧音频、字幕和预览保留但不得视为新稿产物。

**交付:** 原稿保留、`review/SCRIPT-REVIEW.md`、`SCRIPT.md`、改动核对简报。

**L1:** `node cli/glm.mjs script`

**门控:** ✅ **文案未定稿,不做正式配音。** 完整但略短可过审;空洞或缺料置 `需要返工` 回 WRITING_PACK。

## VOICE

**进入条件:** SCRIPT 门控已过。

**Skill 做:** 沿用本集 `voice.*`。默认 VoiceStudio 经统一语义朗读计划生成 MP3、内容验收与样本时间轴；改稿或生成参数变化后重建，下游拒绝旧版本。切换引擎或音色需有用户授权。

**交付:** `audio/ep<NN>.mp3` + 分句时间戳 + SRT。

**L1:** `node cli/glm.mjs voice`

**门控:** —(换音色算返工不算门控)

## VISUAL

**进入条件:** 文稿与配音已完成，读取本集episode.yaml和真实时间轴。

**Skill 做:** 运行 glm visual 从夸克按需准备本集素材并生成联系表，候选放review。背景按账号观感选择，不与内容题材绑定。visual.mode决定混合、全视频或显式静图路线；数量、色域与版式参数由统一配置和资产检查给出，不复制其他集。BENCHMARKS 的视觉母题、素材锚点只作氛围参考，不构成选材判据；不得以“匹配度”拒收或换料。

开场与胶囊的时刻从旁白时间轴计算，结构见 [开场交接](intro-template.md)。人工核对素材地域、主体、书封顺序、运镜和字幕样式；机检不代替画面调性验收。

AI生图只用于明确选择的静图方案：CogView-3-Flash免费生成尺寸显式传768x1344，返回JPEG按魔数命名，处理右下角“AI生成”水印；中文文字由排版层生成。

**交付:** visual/images、visual/clips、本集书封与review样张。

**L1:** `node cli/glm.mjs visual`

**门控:** ✅ 画面与字幕样式未经真实确认，不进入全量合成。

## SUBTITLE

**进入条件:** VISUAL 门控已过。

**Skill 做:** 按统一朗读计划保留完整语义单元时间窗，长句在显示层换行；中英双语以本集配置为准。替代引擎的短字幕路径:中文按语义短句重切(**上限 12 字**,对标 p90)、英文对照翻译(宁简练,不硬译)、逐句对轴、必要时用音频静音段校正。**校验项**:最长句字数、最短句时长(防闪烁,<0.35s 自动合并)、中英行宽是否越界、**约 1.6 秒/句**的节奏是否成立。

**交付:** `subtitles/ep<NN>.srt`、`subtitles/timing.json`、越界/闪烁检查结果。

**L1:** `node cli/glm.mjs subtitle`

**门控:** —

## PREVIEW

**进入条件:** SUBTITLE 完成。

**Skill 做:** 合成预览(底图 + Ken Burns/粒子动效与交叉溶解 + 音轨经 `loudnorm` 归一 + 双层字幕)。**时间基准是音频实测时长,不是 `duration_s`。** 跑机检:与音频长度是否一致、字幕越界、响度是否落在 `audio.target_lufs` ±3 LU、**画面是否真的有运动**(防止退化成静图直拼)。**不渲染成片。**

**交付:** 预览文件、代表帧、问题清单。

**L1:** `node cli/glm.mjs assemble && node cli/glm.mjs check`

**门控:** ✅ **预览未经用户验收,不渲染成片。** 告知用户时点明审什么:开场 3 秒、动效是否"看不出在动"、双语字幕是否碰边、落点句、结尾。

## FINAL_RENDER

**进入条件:** PREVIEW 门控已过。

**Skill 做:** 渲染母片;校验容器/音视频属性(分辨率 1080x1920、帧率 30fps、响度 -14 LUFS);从成片抽帧核验;保留可编辑工程。发布前从当前视频生成封面候选（遵循 **Option B 纯净美学**，零居中大字钩子）、确认横竖裁切并检查版本，见[发布封面](cover-design.md)。

**交付:** 母片、工程文件、检查报告、交付说明(含建议发布时间与标题标签)。

**L1:** `node cli/glm.mjs render && node cli/glm.mjs cover --candidates 0.5,2,30 && node cli/glm.mjs cover --at-v <竖版秒数> --at-h <横版秒数> && node cli/glm.mjs cover --check`

**门控:** ✅ **未获单独授权,不发布、不上传、不改频道或合集设置。** 状态保持 `已做待验`,用户验收后置 `已验收`。

## FEEDBACK

**进入条件:** 用户提供真实平台数据。

**Skill 做:** 记录制作工时、人工干预、观察窗口和样本量，分别观察留存、收藏/播放、转发/播放。对标收藏/点赞、转发/点赞只描述互动结构，不与播放分母的率直接比较，不从未知算法权重推导规则。

**交付:** 下一集改动清单、值得固化的项目级默认值。

**L1:** `node cli/glm.mjs feedback --hours <工时> --interventions <次数> --metrics "play=..,collect=..,completion=..,bounce_2s=.."`(口径来自 episode.yaml 的 `publish.platform`)

**门控:** —(无终门;下一集从已确认的默认值出发,不复制未验证的假设)
