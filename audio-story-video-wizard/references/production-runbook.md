# 生产手册

§0 是当前执行入口；参数以本集 episode.yaml 和框架默认值为准。后文用于查结构、判据与排障，不复制旧集配置来初始化新集。执行与恢复边界见 [运行契约](runtime-contract.md)。

## 目标形态

9:16 画布，实拍画面与旁白时间轴配合，中英字幕按本集配置生成。目标时长用于预算，成片长度以音频实测为准。开场统一钩子先行（2026-10-24 定版，与模板无关）：钩子白字 0s 起 → 报名（保留口语报名时）→ 书名 → 9 本书封快闪 → 识别段 → 正文，见 [开场结构](intro-template.md)。

完成前需要文稿门 `glm script --check`、成片门 `glm check`、关键帧检查和完整试听。响度、峰值、静止比例与字幕同步都看成片实测；`glm check` 不替代文稿自检。

## §0 全流程命令串

先在技能目录取得绝对入口，后续切换目录仍使用同一个变量：

~~~bash
GLM_ENTRY="$(pwd)/cli/glm.mjs"
node "$GLM_ENTRY" init <本集目录> --title "<标题>" --duration 65 --host <宿主>
cd <本集目录>
node "$GLM_ENTRY" doctor
node "$GLM_ENTRY" config
node "$GLM_ENTRY" status
~~~

选题、时长和书目已由用户确认后，进入 BRIEF，在同一阶段记录确认。对标证据与写作包完成后进入 SCRIPT：

~~~bash
node "$GLM_ENTRY" advance --to BRIEF
node "$GLM_ENTRY" advance --to BRIEF --closing-status 已确认 --note "<选题依据>"
node "$GLM_ENTRY" advance --to BENCHMARKS
# 完成对标证据、写作包；没有证据的字段保持未知
node "$GLM_ENTRY" script --pack-only
node "$GLM_ENTRY" advance --to SCRIPT
node "$GLM_ENTRY" script
~~~

填写并审阅 SCRIPT.md。机器自检只判结构与约束；旁白定稿仍由用户确认：

~~~bash
node "$GLM_ENTRY" script --check
node "$GLM_ENTRY" advance --to SCRIPT --closing-status 已确认 --note "<文稿验收>"
node "$GLM_ENTRY" advance --to VOICE
node "$GLM_ENTRY" voice
node "$GLM_ENTRY" advance --to VISUAL --closing-status 已确认
node "$GLM_ENTRY" visual
node "$GLM_ENTRY" status
~~~

准备本集书封，确认画面调性与字幕样式后再进入预览流程：

~~~bash
node "$GLM_ENTRY" advance --to VISUAL --closing-status 已确认 --note "<画面与样式验收>"
node "$GLM_ENTRY" advance --to SUBTITLE
node "$GLM_ENTRY" subtitle
# 缺英文时先补齐待译清单，再重跑 subtitle
node "$GLM_ENTRY" advance --to PREVIEW
node "$GLM_ENTRY" assemble
node "$GLM_ENTRY" check
~~~

完整看片与试听，确认预览后出母片：

~~~bash
node "$GLM_ENTRY" advance --to PREVIEW --closing-status 已确认 --note "<预览验收>"
node "$GLM_ENTRY" advance --to FINAL_RENDER
node "$GLM_ENTRY" render
node "$GLM_ENTRY" cover --candidates 0.5,2,5
# 查看候选后分别选定横竖帧；秒数按本集画面确定。
node "$GLM_ENTRY" cover --at-v <竖版秒数> --at-h <横版秒数>
node "$GLM_ENTRY" cover --check
node "$GLM_ENTRY" feedback
~~~

状态不替代产物，退出码也不替代人工验收。上传、发布和删除需要相应授权。

### 一条命令版：glm run

~~~bash
node "$GLM_ENTRY" run --dry-run
node "$GLM_ENTRY" run
node "$GLM_ENTRY" run --to FINAL_RENDER
node "$GLM_ENTRY" run --from VOICE --force
~~~

run 自动执行机器可判的步骤，在尚未人工确认的 SCRIPT、VISUAL 和 PREVIEW 处停止。--force 会传给执行步骤，已有 SCRIPT.md 保留。--gate visual 可要求在画面阶段再次停下。

需要返工时，先 advance --to <最早受影响阶段> --status 需要返工，旧确认及下游确认随即失效。glm run 的起点限于生产阶段，拼写错误直接报错。项目搬家时使用新状态或明确迁移，不能复制旧 PROJECT_STATE.json 冒充新集。

**6 道硬门控**：选题、时长、书目未确认不动笔；文案未定稿不做正式配音；画面与字幕样式未确认不做全量合成；预览未验收不渲染成片；未授权不调用付费 API；未单独授权不上传、不发布。

### 两条流水线能不能同时跑(集间并行,2026-10-09 立)

**能 —— 但按「阶段对」判,不按「单集」判。** 每集是独立工作区(`episodes/epNNN/`,产物全落本目录),
两条线会撞的只有**三处全局唯一资源**:`references/素材台账.md`(全局一份 · 追加写 + 判重)、
配音后端 VoiceStudio.app(单实例)、本机 CPU。**两条线不同时要动同一处 = 可以并。**

| 并行的两件事 | 能不能 | 撞在哪 / 为什么安全 |
|---|---|---|
| **写稿 ∥ 任何阶段** | ✅ 随便并 | 写稿 = **人工编辑本集 `SCRIPT.md`**(§0 第 2 步),不跑命令、零全局写入 |
| **取素材 ∥ 写稿** | ✅ 安全 | `glm pool` 只写本集 `clips/` + 全局台账(追加);写稿两处都不碰 |
| **取素材 ∥ 取素材** | ⚠️ 别扭到同时 | 两集同时 `glm pool` 都在写全局台账:写入已是**原子追加**,但「挑哪几条」是读→判断→写 —— 同一素材可能被两边同时看中 → 各记一行 → 跨集查重废掉。**前后差几秒即可**(本地操作) |
| **建池 ∥ 建池** | ❌ 别并 | 建池的 `fetch` 判重同为读→判断→写(TOCTOU):两池同时下同一素材 → 各记一行 → **跨集查重废掉**(§9 联动表 #23 的入库口径跟着失效) |
| **配音 ∥ 配音** | ❌ 绝对别并 | 后端**单实例串行**(§3),合成时连 `/health` 都不响应 → 排队 + 更易撞执行预算 → job 杀不掉,**必须重启后端** |
| **渲染 ∥ 渲染** | ⚠️ 能但互相拖慢 | 各自 ffmpeg 抢 CPU,不出错,只是两边都变慢 |

**正确姿势 = 错峰流水线**,让两集**始终停在不同阶段**:
`12 写稿 → 11 配音 → 11 配完 12 才取素材 → 11 渲染时 12 配音`。

🔴 **关键路径是配音后端**(串行、单句近 200s),不是带宽也不是 CPU —— 所以
**别为了「让两个 fetch 并行」去动台账**(加锁 / 拆成分集台账):收益为零还添 race。
取料可按需下载；集间使用记录提交与配音后端须错峰，避免重复选用同一来源。

---

## §1 开工前:资产门槛(缺了直接中止,不许静默降级)

`glm status` 底部会打 ✓/✗。三样都是**项目目录级,不跨集共享** —— 新集目录永远是空的。

| 资产 | 门槛 | 缺了会怎样 |
|---|---|---|
| 画面素材 | 由 `visual.mode` 决定；模式、数量和候选隔离统一见 [风格与素材](style-pack.md) | status / run / assemble / check 共用 visualPlan；不足或选择不明确时停止 |
| `assets/covers/*.jpg` 书封 | **≥2 张**,建议 9 张 | <2 张同样中止;1 张 = 快闪"切换"动作消失(变定格) |
| 素材 md5 | **不许有重复** | 正文段数虚高、每段时长被摊薄 |

**素材时长的硬门槛**(ep006 踩过,最容易复发)。**没有固定秒数,是算出来的:**

```
配额 = 正文段长 ÷ 该桶份数          # 平分,跟素材自身长度无关
要求 = 素材时长 − intro 已用 ≥ 配额   # intro 三段会先取走素材头部
```

ep006 实例:正文 2 段(桶 3+2)→ 配额 8.9s / 13.3s;最终素材池 28.6 / 30.2 / 28.1 / 24.4 / **12.8**s。
上一版就是死在这:手头 10.3s / 13.0s,差 0.3~3s 就回绕重播,段尾还黑屏。

**解法是补素材,不是调参数** —— 调大 `body_groups` 只会切更碎,跟"正文少硬切"相悖。
`glm assemble` 会打告警并点名是哪一段;段尾黑屏 ffmpeg **不报错**,只有告警能拦。

---

## §2 文稿(唯一必须人工的一步)

字数预算由本集 duration_s ÷ 60 × wpm 计算；默认 65 秒约 269 字（±10% 约 242–296），偏差仅提醒，不阻塞。

### 开场那一句的写法(决定整条片的节奏)

```
你有没有过这样的饭局,一桌子人都在说话,你却一句都不想接。今天分享的是刘震云的[+1.3]《一句顶一万句》。
```

`[+1.3]` 是配音脚本的语法,**同时干两件事**:

1. **断句** —— 前后成两句(`今天分享的是刘震云的` / `《一句顶一万句》`)
2. **后一句之前静音 1.3s** —— 这个静音窗就是快闪段,**覆盖** `--gap`,不是叠加

**X 必须等于快闪实占秒数**,算法见 §9 联动表第 1 条。

🔴 **X 要「本集实量」,不能照抄上一集** —— 它不只跟 `flash_slot_s` 有关,还跟**钩子段长度**有关:
钩子段一变,栏目语那句的落点与自身时长都会动(时长随**分组**漂移),书名旁白相对快闪的落点就跟着变。
**判据 = `glm check` 的「快闪段与旁白撞车」**(报「快闪段 A~B 与旁白撞车」时,X 就会重新量)。
ep017 实案(2026-10-11):钩子段补一句后 `[+1.7]` 作废,书名 13.34s 落进快闪窗 12.47~13.77s,
`[+2.2]` 后 13.92s ✓。机制与复现见 §9.1 第 37 条。

> 语法只支持**句首**(标记写在句中也行,会被解析成切句点)。标记本身不进 TTS、不进 timing/srt。
> ⚠️ 切句正则必须是 `(?=\x01)` 前瞻,写成 `(?<=\x02)` 后顾会把哨兵留在**前一句末尾**,
> 被 TTS 读出来 —— ep006 实测句 2 凭空多 0.74s 杂音,**且不报错**。

🔴 **注释只能写在第一个 `### 节拍` 之前**(2026-10-10 ep014 实测的单集事故)。

骨架自带的「预算」注释就在 `## 旁白` 之后、第一个 `### 节拍` 之前 —— **自己加的注释只能放这个位置**。
把注释写进节拍段内,会被 `cli/lib/text.mjs::plainText()` 当成旁白:旧实现只剥 markdown 装饰
(`#`/`**`/反引号/列表符),**不剥 `<!-- -->`**。那一轮 **356 字 → 444 字 / 26 句 → 32 句 / 79.6s → 117.8s**,
**全程不报错** —— 注释正文被克隆音色逐字念了出来,白跑 5 分钟配音,而且要等 `glm check` 的语速读数
(265 → 226 字/分)才看得出来。

现已两层兜住:① `plainText()` 开头整块剥离 `<!-- -->`(多行也吃);② `glm script --check` 报 warning「第 N 个节拍段内有 HTML 注释」,提醒把它挪出去 —— **不阻塞**,因为注释已经不进成片了。
判据复现:`tests/test_cli.py::TestScriptCommentsNotNarration`。

**开场实测与参考**

钩子永远在最前（2026-10-24 开场定版）：第一句就是断言钩；口语报名（保留时）写在钩子句之后 0–4s，不抢钩子位。钩子可以由多句构成，不与第一段或第一句等同。句式选择见 `references/opening-hooks.md`。

| 检查 | 作用 |
|---|---|
| 第 2 句起声与5s完播线（classic） | 观察重要信息是否过晚，仅作提醒；首句和转折由本集内容决定 |
| 最强句的位置 | 人工审阅，开场尽快给出牵引力，不强制固定句式 |
| `hook_hold_s` 与钩子实测时长 | 取第一句断言钩的实测时长；变化后重新测量 |
| 钩子占比 | 仅统计，不设置百分比及格区间 |

首句必须试合成实测，不能由字数推算保证秒数。旧模式曾用1.788秒作参考，但当前间隔来自统一计划、pace与显式留白，不是所有分集共用0.212秒。

改第一句断言钩后，重新测量钩子起声与白字时长；改首句、句序或标点后，重新测量钩子段、栏目语与书名留白 `[+X]`，检查快闪段与旁白是否撞车。改正文长度不需要为了钩子占比补句。画面、音色和时长仍沿用本集已确认的配置。

**文案参考：开场具体锚。**

`glm script --check` 对 `classic` 扫**栏目语之前**的所有句，一个数字/时间(「十七年」「四十岁」)或书名都没有就报 warning；`book-label` 只检查**第一句断言钩**长度（≤20 字），不要求数字或书名当锚（高情绪断言即可）。`glm check` 是成片门，不替代文稿自检。

依据是三条外部证据同指的一件事 —— **开场要"具体",不能抽象**:
外部短视频方法不能直接作为本频道实测结论；场景、反常问题和原句都可试用，证据边界与实测方法见 `references/opening-hooks.md`。

⚠️ **只判 warning、不阻塞**:判据只报「整个钩子段一个具体锚都没有」,**不判"第 1 句必须含专名"**
—— 它替人**点出信号**,不替人**决定用哪种句式**。
三条范式(结果前置 / 具体场景复述 / 反常识冲突)、被否的做法,全在 **`references/opening-hooks.md`**
—— **改钩子之前先读它**,别再一次改四轮都是同一句式换词。
(2026-10-09 更正:旧版此处写"用户 10-08 裁决过第 1 句是固定句式、豁免本集专属" —— **那条裁决不存在**,已从全部文档/代码/测试撤除。)

---

## §3 配音

```bash
glm voice
```

音色、模型参数和语速读取本集 `episode.yaml`；默认值只在
`cli/lib/project.mjs::EPISODE_DEFAULTS.voice` 维护。

### 统一朗读计划

VoiceStudio 生产入口使用 `mode: semantic`。旧 `group`、`sentence`
配置自动进入同一流程；`whole` 不用于生产。先生成
`audio/<分集>.speech-plan.json`，再合成音频。

- 逗号、冒号、破折号、句末标点、引文起点和 `[+X]` 定义语义单元，数字中的半角分隔符保持完整。
- 字幕行长不决定合成切点。长单元保持完整，仅在字幕显示层换行。
- 每个单元独立合成，先裁边检查声音形态并验收实际内容，再执行单元内规整和变速。
- 单元处理完成后插入语义间隔，按实际 PCM 样本数记录起止时间、单元 id 和计划指纹。
- 字幕、合成、机检验证同一份计划；文稿或节奏参数变化后不能沿用旧时间轴。

`voice.clause_gap` 控制逗号、冒号等边界；句末间隔取
`max(min_sentence_gap, gap + group_gap_pad)`。`[+X]` 覆盖相应边界，
包括显式零间隔。全局 `pace` 作用于各单元和计划间隔；1 或 0 表示不变速。
语义间隔在后处理之后插入，不能被静音规整压短。

### 缓存与耗时

成品缓存绑定文稿、计划、声音参数、实际合成身份、拒收清单、验收及处理代码和输出指纹。
原声缓存包含模型版本、克隆参考音频和文本指纹；语义单元缓存与组诊断缓存使用不同命名空间。
已有缓存首次复用也要验收内容，验收报告绑定音频指纹和检测策略。迁移身份未核实的旧声不能直接复用。
识别观测绑定模型版本及解码实现，比较规则更新只重判观测；音频或识别实现变化后才重新识别。
改变间隔或变速只重装配；改变一个单元的文字只重录该单元。

首次请求数等于未命中的语义单元数，会多于按组生成。后端请求串行执行，
不要靠并发掩盖固定加载成本。重跑先复用缓存；`--force` 重建成品，
不代表清除原始缓存。成功完成音频、时间轴和媒体探测后才提交成品缓存。
缓存命中时不重复变速或改写内容相同的时间轴。

### 局部句子节奏

`voice.sentence_overrides` 使用完整句子，忽略空白后必须唯一匹配；
未匹配、重复匹配、重复配置和非法参数在合成前报错。

```yaml
voice:
  sentence_overrides: [{ text: "示例第一句。", preserve_pauses: true }, { text: "示例第二句。", pace: 0.9 }]
```

完整句子的所有语义单元继承该规则。`preserve_pauses` 保留各单元的内部停顿；
局部 `pace` 范围为 0.5~2，与全局 `pace` 相乘，不作用于计划间隔。
处理始终从未规整、未变速的单元缓存开始，时间轴取变速后的实际样本数。

### 单元内停顿与听审

`pause_threshold`、`pause_target` 仅控制独立单元内部的长静音。
`regulate_pauses.py` 内部按时长和低电平判定，不看标点；删除区从静音段前部起删，
保留目标长度的后部静音。标点所代表的语义停顿已在朗读计划中单独定义。
内容检查使用本地 faster-whisper 的真实置信度，禁止原稿提示和文字润色。
当前 TTS Python 需要 `scripts/requirements-voice-check.txt` 中的依赖；
识别环境可由 `VOICE_CHECK_PYTHON` 指定，只加载已下载的模型。
短句差异先以真实相邻原声复核；失败候选换 seed，三次不通过则保留证据并停止。
识别进程在重录期间释放，减少统一内存设备上的权重竞争。
内容验收通过仍不能代替声调、专名、语气和混音清晰度的听审。
可通过 `VOICE_SECONDARY_MODEL` 指向本机已安装的 SenseVoice ONNX 模型，独立复核
主识别器的少量音素替换；两者均保留转写证据。多读、漏读和重复仍由主判据拦截，
不能因为第二个模型省略了异常声音而放行。
多音词或生僻字连续未通过时，用 `voice.pronunciation_overrides` 按完整单元配置
`text`、`from`、`to`。同文本的重复单元需要显式 `all: true`；合成侧可用同音字、
分词标点或带声调拼音，字幕保留原文。覆盖的音节必须与原字可用读音一致，规则进入计划指纹，
不能将覆盖当作免验收标记。
短单元反复多读或漏读时，可以用 `voice.unit_overrides: [{ text: "示例完整单元。", duration_s: 1.2 }]`
做局部生成长度对照。它作用于模型生成，实际字幕时间仍从 PCM 样本数计算；时长进入原声缓存键。
仅在内容和截尾检查通过后保留配置，不要全局收紧长度。

识别器词表里没有的音节，音节比对判不了（实测 `póu`：连发音正确的系统 TTS 合成「剖」都被
Whisper 听成「吼」）。换 seed、相邻原声复核、二级识别都救不了时，用
`glm voice-accept --unit <id> --reason "<听审依据>"` 把**人已完整听过的那一条原声**登记放行，
再重跑 `glm voice`。登记绑定单元与音频 SHA256，换音频即失效，不是免验收标记；`glm status`
会列出走人工确认的单元。**登记前的人耳听审必须真的发生**——机器判不了不等于读对了。

相邻原声复核对脚本中段的单元曾经几乎永远不生效：组装 context 时只要某个邻居还没生成就整段作废，
而按顺序合成时后面的邻居当时确实还没生成。现已改为跳过未命中的邻居、保留能用的部分。

改动 `voice_content.py` 等共享判据文件会让**全部分集**的历史验收同时过期。用它之前先跑
`python3 scripts/audit_voice_acceptance.py <工作区>` 看哪些集过期；单集问题优先走分集配置或
`voice-accept`，不要为修一集去改共享判据。

修改文稿或节奏后依次重建 `voice`、`subtitle`、`assemble`，
再执行 `check` 与试听。诊断脚本保留原始组实验模式，其
`split_whole` 字数估算和静音吸附不参与生产。

### 🔴 配音卡住 / 极慢 → 先看**执行预算**,再谈内存(2026-10-09 定案,纠 10-08 那版)

**本节纠 2026-10-08 那版的错。** 旧版写"真根因 = 内存不够装模型,`min_memory_bytes` = 6.0G,
`ram_available` < 6.0G 就装不进去" —— **这条判据**已在源码层查实**不成立**。

#### 纠错一:6.0G 不是加载门槛

| 2026-10-08 写的 | 查实后(2026-10-09) |
|---|---|
| `min_memory_bytes` = 6.0G,不够就装不进去 | ❌ 那个 `min_vram_gb = 6.0`(`engines/omnivoice_subprocess/__init__.py:54`)**只在 `under_provisioned_vram()` 里用**,而该函数对 `mps` 后端**第一件事就是返回 False** —— 源码注释原话:*unified memory is not a comparable pool*。本机是 Apple 芯片(mps),**这条永不触发**;它唯一作用是**拼超时报错的文案** |
| 内存是硬门槛 | ❌ `memory_budget.py` 开宗明义:*"Deliberately **advisory, never blocking** — a hard refuse-to-load would brick machines that would actually cope"*。真正的低内存警戒线是 **2.0 GB**(`_LOW_RAM_HEADROOM_GB`),而且**只警告、不阻止加载** |
| 内存紧 → 直接卡死 | ⚠️ 内存只是**间接**:内存紧 → 系统 swap → 模型加载变慢 → **更容易撞上下面那条执行预算** |

⇒ **判据:别拿 `ram_available` 当"能不能跑"的门槛。** `5.4G` 看着离 6.0 差一点,其实离真红线 2.0G 有两倍余量。

#### 纠错二:真卡点 = 单次任务的**执行预算**(默认 300s,报错写 305s)

- 代码:`backend/services/model_manager.py:403`
  `GPU_JOB_TIMEOUT_S = float(os.environ.get("OMNIVOICE_GENERATE_TIMEOUT_S", "300.0"))`
- 计的是**单次任务的实际计算时间**,超了直接抛 503 —— 报错原话:
  `TTS generate ran for more than 305s of actual compute time and was abandoned — the backend is running, but this job was too heavy for the available compute.`
- **两套时钟别混**:执行预算 300s(超了就上面那句)+ 队列等待 1800s(排队**不占**执行预算,心跳
  `PROGRESS_EXTENSION_BUDGETS` 可延长)。我们的 job 是**静默**撞执行预算 —— 加载阶段没发进度。
- 🔴 **起跑前就能看到它,不用等撞线**:`GET /system/info` 的 `generate_timeout_s`
  (外加 `generate_timeout_shadowed` 告诉你这个值有没有被外部环境变量遮蔽)。
  `scripts/voicestudio_tts.py` 的 `check_budget()` 已在每次配音前打印;低于 600s 会连带给改法。
- 🔴 **改成 1800s —— 走持久化,别再靠 `--env`**(2026-10-09 修正):

  ```bash
  # ① 一次性写入 prefs.json(持久,重启自动恢复)
  curl -s -X POST 127.0.0.1:3900/system/set-env \
       -H 'Content-Type: application/json' \
       -d '{"key":"OMNIVOICE_GENERATE_TIMEOUT_S","value":"1800"}'
  # ② 重启后端让它生效(该值是模块级常量,import 时捕获)
  pkill -f "VoiceStudio.app/Contents/MacOS/VoiceStudio"; sleep 4; open -a VoiceStudio
  # ③ 验证:应回 `1800.0 False`
  curl -s 127.0.0.1:3900/system/info | python3 -c \
    "import sys,json;d=json.load(sys.stdin);print(d['generate_timeout_s'],d['generate_timeout_shadowed'])"
  ```

  ⚠️ **别再走 `open --env OMNIVOICE_GENERATE_TIMEOUT_S=1800 -a VoiceStudio`** —— 那个**进程一换就没了**
  (2026-10-09 实测:早上用 `--env` 起的实例,当天再看 `/system/info` 已退回 `300.0`)。
  持久化机制 = `core/prefs.py` 的 `restore_env()`:启动时把所有 `prefs.json` 的 `env.*` 键
  用 `os.environ.setdefault` 注入。**已实测**:不带任何 `--env` 重启后 `generate_timeout_s = 1800.0`。
  上限 21600s;`set-env` 只收白名单键(`PERSISTENT_KEYS`,含这两个 timeout)。
- ✅ **实测(2026-10-09 ep010)**:1800s + 禁 torch.compile → **8m44s 跑完**(86.9s / 23 句 / 257 字/分,
  计划 87s)。对照:300s 预算下 **7m24s 就抛 503**。⇒ 比本节旧版记的"27 分钟"**快三倍**。

#### 纠错三:被放弃的 job **杀不掉** —— 这才是"卡 1 小时"的真相

抛 503 的 job **不会被中断**,会继续占着设备直到自己跑完(报错原话:*"The abandoned job cannot be killed:
it keeps running and keeps holding the device"*)。⇒ **失败后必须先重启后端**,否则新请求全排在它后面,
在外部看起来就是"整个后端卡死一小时"。

#### 每请求重加载 ≈190s 的真因:crash isolation(设计如此,别关)

模型不常驻、每个请求重加载 ≈190s —— 但**不是内存不够**,是 omnivoice 在 Apple 芯片上
**故意**把模型放隔离子进程加载(启动日志:`Native TTS preload skipped: OmniVoice uses crash isolation`),
理由写明是防止 MPS 分配器崩溃污染主进程。⇒ **不该关它**,关了等于把崩溃风险带回主进程。

#### 症状(仍有效,别再调参)

① **2 字短句也能 200s 无响应**(与句长无关 —— 固定成本就是重加载);
② `sample` 抓栈**零 torch 计算帧**;③ 后端串行 → 连 `/openapi.json` 都不响应。

**解法(按顺序):**

```bash
curl -s 127.0.0.1:3900/health                       # 1. 后端在跑吗(合成中它会不响应,正常)
curl -s 127.0.0.1:3900/system/info | python3 -c \
  "import sys,json;d=json.load(sys.stdin);print('预算',d['generate_timeout_s'])"   # 2. 先看执行预算
# 2b. 不足就先持久化(一次性,写 prefs.json,重启自动恢复)+ 重启后端
curl -s -X POST 127.0.0.1:3900/system/set-env -H 'Content-Type: application/json' \
     -d '{"key":"OMNIVOICE_GENERATE_TIMEOUT_S","value":"1800"}'
pkill -f "VoiceStudio.app/Contents/MacOS/VoiceStudio"; sleep 4; open -a VoiceStudio
curl -s -X PUT 127.0.0.1:3900/api/settings/perf/torch-compile-disabled \
     -H 'Content-Type: application/json' -d '{"enabled":true}'   # 3. 禁 torch.compile:264s → 190s(对执行预算仍是余量)
node ../../audio-story-video-wizard/cli/glm.mjs voice            # 4. 再跑
```

⚠️ **别连续重试**(每次白等 7.5 分钟),**别急着重启机器**;**`open -a` 对已运行的 App 只激活不重启**
(所以重启要用 `pkill` + `open -a`,不要指望 `open -a` 单独生效)。

**诊断端点**(按顺序打):`/model/status` · `/model/loaded` · `/system/diagnose` · `/system/last-run-crash` · `/workers/runtime` · `/api/settings/compute-device`

🔴 **`flush-memory` 返回的 `ram_after` 是瞬间读数,别当绿灯用(2026-10-08 19:26 实测)。**
那一次它返回 `ram_after: 6.42`,可 **7 秒后** `/model/loaded` 只有 `4.36`,此后 6/12/18/24s 稳定在 **4.32~4.39**。
⇒ **要看内存就 flush 后等 ≥10 秒再读 `ram_available`**。但记住(见上「纠错一」):
**`ram_available` 只影响加载快慢,不影响"能不能跑"** —— 别再把它当准入线。
⇒ 真正占着内存的是常驻 App(**实测 IDEA ~2.9G / Qoder ~1.2G / 飞书 ~0.9G / Chrome ~0.7G**,
外加内存压缩器 4.80 GB);`models: []` 时 flush 没东西可放 —— **这种情况只能关 App**
(ep010 那次估时过长就是这么来的,但真凶是上面的**执行预算 + 杀不掉的僵尸 job**,不是"没内存")。

**诊断端点**(按顺序打):`/model/status` · `/model/loaded` · `/system/diagnose` · `/system/last-run-crash` · `/workers/runtime` · `/api/settings/compute-device`

### 🔴 短素材回绕要真的循环 —— 否则**视频流被静默截断**(2026-10-12 立,ep017 实案)

**症状**:成片能播、音频完整,但**画面从某一刻起冻住不动**,而且容器时长还是对的(97.4s)。
用户看到的是"后半段就是一张静止图";`glm check` 报「画面 71% 完全静止」。

**根因(可复现,非偶发)**:正文某一段的素材**比"正文段长"短**(ep017:`mixkit_2889.mp4` 13.0s,
而正文段长 14.45s)。`takeClip` 这时只做**逻辑上的回绕**(把 start 置 0 并打一条 warning),
而段构建用的是 `-ss <start> -i <clip> -t <segDur>` —— **ffmpeg 不会循环**,素材多长就出多长。
后果:那一段只有 13.0s ⇒ 视频链是**等步长 xfade offset**(13.252 / 26.504 / …),
第一段短了 1.48s 之后**每一刀都落空** ⇒ 视频流断在第一个短段处(934 帧 / 31.1s),
而**容器时长来自音频** ⇒ 播放器冻在最后一帧。

**修法(已落)**:
- `takeClip` 把 `wrapped` 带出来;新增 `clipInput(p)` —— wrapped 时给输入加 **`-stream_loop -1`**,
  让它真的循环填满(原来那句"回绕到 0 秒"才成立)。**所有取素材的入口**统一走 `clipInput`。
- 判据:`freezeStats` 增返 `tail_s`(片尾那段没有 duration 的冻帧);`glm check` 在
  **`tail_s > 5s`** 时直接判 **error** 并指名"视频流被截断"(正常尾冻只有 ≈`audio.tail_s` 3.2s)。
  ⚠️ 老的「>70% 静止」那条**也能撞上**,但它的措辞指向 Ken Burns —— 会把人带偏(我第一轮就被带偏了)。

**排查命令(定位"画面从哪一刻没了")**:
```bash
ffmpeg -hide_banner -i renders/preview.mp4 -map 0:v -f null - 2>&1 | grep -oE 'frame= *[0-9]+' | tail -1
# 帧数 ÷ fps ≈ 画面真实长度;和容器时长差一大截 ⇒ 就是被截断
```

**预防**:`glm check`/`glm assemble` 里那条「素材只有 Xs,第 N 段要 Ys → 只能回绕」的 **warning
不是无害提醒** —— 它出现就说明有段会短。补素材(`glm pool`)或把该段时长调小。

### 🔴 开场文字 + 配置单一真源(2026-10-11 立,ep017/018/019 三集实案)

**症状(用户原话)**:「视频一开始到快闪这一阶段 为什么没有字幕」。抽帧实拍:0~8s **一个字都没有**
(无钩子白字、无底边字幕、无大字),而旁白一直在说。两个原因叠加,且**机器一条都不报**:

1. **`visual.hook_text` 不在 `EPISODE_DEFAULTS`** —— `glm init` 写 yaml 的来源是
   `defaultEpisode()` → `EPISODE_DEFAULTS`,而 `assets/episode-template.yaml` **代码从不读**
   (只在 `saveEpisode` 的表头注释里被提到)。键没进 DEFAULTS ⇒ 新集 yaml 写不出 ⇒ 读出来是
   `undefined` ⇒ **白字整段不画**;`glm check` 只校验 `hook_hold_s` 与首句时长的关系,
   从不校验 `hook_text` 在场。实测对照:ep016(手抄过 hook_text)0.8~1.4s 白字正常,ep017/018/019 全空。
2. **底边字幕的屏蔽窗口 = 整个片头**(旧 `subtitleFrom = headS`)—— 设计理由是"大字与字幕撞车",
   但**铺垫段本身不出大字**(只缓推画面),而铺垫段 = 0 → 栏目语那句的起点 = **钩子旁白的全部时长**
   (ep019 实测 8.09s)。于是钩子 2~3 句全程无字幕。

**同一道缝的另外两次(都静默)**:`voice.engine` 不在 DEFAULTS ⇒ ep017/018 走了 edge-tts
(音色与已发布三集完全不同);**`audio` 块整个不在 `defaultEpisode`** ⇒ 新集没有 bgm/sfx/tail
(全片死寂、句间没垫乐)。

**修法(已落)**
- ① **单一真源**:`hook_text` / `hook_hold_s` / `audio.tail_s` / `bgm.tail_devoice*` /
  `script.enforce_budget` 全部补进 `EPISODE_DEFAULTS`;`defaultEpisode()` 补出 `audio` 块。
  ⇒ **所有渲染/音频键必须有框架默认**;只写在模板里 = `glm init` 悄悄丢。新集不必再手抄模板。
- ② **白字兜底**:`visual.hook_text` 留空时 `commands.mjs::hookTextOf` 从**旁白第一句**推导
  (剥引号/句末标点,在最靠中间的逗号处拆两行)—— 画面字永远 = 旁白字;
  `hook_hold_s: null` = 自动取第一句实测时长。**两个键都推荐留默认**,别再手抄。
- ③ **字幕屏蔽收窄**:`subtitleSuppressWindows()` 只屏蔽三段 —— 钩子白字段 / 栏目语大字段 /
  书名开窗段;铺垫段照常出字幕。
- ④ **判据**:`glm check` 新增「开场文字覆盖 最长空档」—— 在 `[0, 片头结束]` 上并起所有"有字"
  区间(白字 + 大字 + **实际会烧**的字幕),空档 > 1.5s 判 **error**。
- ⑤ **护栏**:`tests/test_config_single_source.mjs` —— 用 node 调 `defaultEpisode()` 拿真值,
  断言「**模板里出现的键,`glm init` 都得写出来**」,并钉死上面几个刚修过的值。
- ⑥ **框架漂移探测器**(2026-10-11 补,同一天的**第 4 个实例** —— `visual.intro_word_s` 逼出来的):
  同一份测试里扫各集 yaml —— 某个默认键若**最近 8 集里 ≥5 集显式写了值、且 ≥70% 写的是同一个
  **非默认值**,判红。判词:「集里都在用非默认值、默认值却没跟 ⇒ 下一个 `glm init` 会按默认写错」。
  **它一次性挖出并修掉了 4 处**:
  | 键 | 默认值(旧) | 最近 8 集实践 |
  |---|---|---|
  | `visual.intro_word_s` | 1.6 | **0**(ep005~016 连续 12 集显式关掉,17/18/19 被 init 复活) |
  | `audio.bgm.volume` | 0.7 | **1.0**(ep006 起 14 集里 13 集) |
  | `audio.sfx.cover` | page-turn-single-1104 | **movie-projector-1441**(ep006 起每集) |
  | `voice.engine` / `visual.hook_text` / `audio` 整块 | — | 前三个实例,见上 |

⚠️ 补键只治这一集;**①+⑤+⑥ 才是治本** —— 再往模板里加键而忘了进 DEFAULTS、或者把某集的值改得
   和默认值长期不一致,护栏立刻红。

### 🔴 句级净语速 / 碎停密度判据(2026-10-11 立)

现有停顿判据只盯「**单处**停顿 > 0.5s」(太长),对两类完全盲:

- **单句读得忽快忽慢** —— 句级**净语速**(去掉静音后的字/分)离群 ⇒ 听感"这句赶/飘";
- **短而密的碎停** —— 0.05~0.4s 的静音串起来 ⇒ 听感"磕绊"(全都短于阈值,规整与判据都够不着)。

`glm check` 对**纯配音 mp3** 跑一次静音扫描,逐句报 **1.6× 中位** 的离群(**warning**),
并打印 `句级净语速中位` / `碎停密度中位` 两个基线值。
⚠️ 这是**经验阈值**:作用是"替人点出该复听的位置",不替人判"这集能不能发"。
⚠️ 实测反例(写下来免得下次误信):ep019 的 18s 那句在这两项上都**没有离群**,
所以"听感不对"未必能被这两条抓到 —— 它们只是把明显离群的那类从"靠耳朵"降级成"机器能报"。

---

---

## §4 素材

选材按账号统一观感，不与书目、文稿题材或逐拍场景绑定。模式、数量、画质和色域统一见 [风格与素材](style-pack.md)，夸克操作、预算与恢复见 [夸克摄影素材流程](quark-material-spec.md)。BENCHMARKS 里的视觉母题、素材锚点只作氛围参考，不是选材判据；不得以“匹配度低”拒收、换料或要求补拍。

```bash
node "$GLM_ENTRY" visual --dry-run
node "$GLM_ENTRY" visual
```

VISUAL 先从本地素材池（`glm pool`）补齐视频与摄影图，缺口再从夸克按需补齐，验真并生成 review/materials/contact-sheet.jpg，再等待人工确认。某个目录低清时继续其他目录和分页；预算耗尽时报告未查完的范围与剩余缺口。需要登录时只要求恢复可用会话，不让用户承担搜索和选渠道的工作。

Chrome 会话报 `SESSION`（Apple Events 不可用）时，不改用 GUI 自动化、不读 cookie、不换素材来源；先用本机 `share_url` 建临时 `mode: share` 配置，`GLM_QUARK_CONFIG=... glm visual` 直连分享。分享模式的节点边界、预算定向和下载失败语义见 [夸克摄影素材流程](quark-material-spec.md) 的「会话阻塞：分享直连」节；分享也不可用时报告实测阻塞，等用户决定来源。

来源记录保存在 visual/materials.json；候选与正式选用分开，正式文件进入 visual/clips 和 visual/images。使用记录追加到 references/素材台账.md，重跑只补缺口。同集重复内容不放行，自动取料跳过其他集已用来源。

本地已有缓存可用 `glm pool --pack <分类>` 手动取用，`--n` 表示目标总段数而非新增数量，但不是生产前提。不要求先建大池，也不依据分类推导调色板。`scripts/fetch_mixkit.py`、`fetch_pixabay.py`、`fetch_pexels.py` 仅在明确选择其他来源时使用；当前 Pixabay 脚本只支持视频，不能宣称已有照片接口。素材源按当前实测可达性判断，不沿用其他环境的可达性结论。

画面验收看账号治愈氛围、画质、构图、人物和运动，机器不自动确认。不要再从上一集复制正式素材冒充新取料；本集书封须可追溯且末张对应本集书目。

## §5 字幕

```
glm subtitle
```

出 `subtitles/*.ass`(中文自动重切)+ `*.en.json`(英文对照,缺了会出 `*.en.todo.md` 待译清单)。

### 烧进画面前的标点剥离(`stripCuePunct`,唯一口径)

大字字幕里**句读标点一律是噪音**(2026-10-04 用户要求:一句话一屏时尾随的逗号/句号尤其脏),
但两类标点必须**分别处理**,别混成一件事:

| 标点 | 处理 | 为什么 |
|---|---|---|
| `，。、；：！？` `,;:!?` | → **空格**(不是删掉) | 那是**停顿**,空格保留节奏 |
| `「」『』“”` | **删掉** | 摘抄边界由旁白自己交代(「沈从文自己说」),不靠引号;且分句会把收尾引号甩到下一句开头(ep009 实案) |
| `《》` | **保留** | 书名是语义标识(也是发布标题的搜索入口) |
| 🔴 破折号 `——` / `--`(2026-10-11 立) | 分句层**归一成「，」**、剥离层**→ 空格** | 见下 |

**破折号也一并剥**(2026-10-11 立,用户反馈「字幕有好几个 -- 这个是什么」):
em/en dash 与**连续 ≥2 个**半角连字符 → 空格(与逗号同一处理);
**不吃词内连字符**(`well-known` / `1975-1985`)。
劈成两半的破折号(「可这本书替她回去了—」/「—往后你我翻开它」,分句从中间硬切出来的)
各自的半截被剥掉后就是干净文本,**不需要动分句层**。

> 🔴 **别去改 `splitChineseCue` 把破折号归一成逗号** —— 这条错路走过、已回退,原因值得记牢:
> `subtitles/*.en.json` 是**按索引**对齐中文 cue 的(只校验**条数**相等)。
> 破折号→逗号会改变 ④贪心合并的边界(「而我的周末，」+「一个都没有，」并成一句、「闹钟关了」独立),
> 而**总条数恰好不变** ⇒ 条数校验照样通过,中英文却整体错位
> (英文 "I get zero" 挂到了「闹钟关了」下面)。剥离层不动字符数 ⇒ 分句边界与时间轴一个都不变。

`glm check` 判据 ②b「字幕残留破折号」是 **error**(与残留引号同级):半截破折号是肉眼可见的破绽。

> ⚠️ **写 `*.en.json` 时别依赖标点**:剥完之后英文字幕只剩「字母 + 空格 + 撇号」
> (`,` `;` `:` `!` `?` 全变空格,句尾 `.` 直接删)。用逗号/破折号串起来的长句会读成
> 一串单词(ep017 实案:`I get zero. Alarm off` → `I get zero Alarm off`)。
> **写成短分句、用 `and` / `so` / `for` 这类连接词**,别用标点断意 ——
> ep017/ep018 这次改写了 18 条英文对照(`tests` 无判据,属人写口径)。
>
> ⚠️ **重渲染老集之前先跑一次 `glm subtitle`**:判据 ②b 是 error,ep016 及更早的**英文字幕**里
> 各带 3~7 处破折号(旧版只剥中文侧),不重出字幕会直接卡住 `glm check`。

**书名角标一律走 ASS 层,画面层不许再 `drawtext` 画一遍。**
ep006 踩过:识别段自己用 `drawtext` 烧书名,字号照抄 ASS 的 `0.082×画布高`,
结果「《一句顶一万句》」渲成 1050px 宽 —— **屏宽才 720,左右都被裁出画外**。
根因是 `drawtext` 的 fontsize 和 libass 的字形 advance **不是一个口径**。
现在画面层不画字,角标由 ASS 从识别段起点淡入(400ms),和正文共用同一 Style。

### 🔴 字幕必须与配音**同版** —— 重跑 `voice` 后必须重跑 `subtitle`(2026-10-12 立)

`glm assemble` **不校验这层依赖**,它直接复用已有的 `subtitles/<stem>.ass`。
所以「改了稿子 → 只跑 `voice` + `assemble`」会得到**一份旧字幕配新配音**的成片,
而 `glm check` 过去一条都不报 —— ep020 连踩两次才补上判据。

**ep020 实案**(两次踩坑,同一个根因):

| 改动 | 人声平移 | 漏跑 subtitle 后的字幕偏差 |
|---|---|---|
| 先:书名加 2 字前缀「这本」 | 书名那组整体后移 | 全片字幕比人声 **晚 +1.19s** |
| 后:`[+2.0]` → `[+1.7]`(留白缩短 0.3s) | 该处之后整体提前 **0.353s** | 全片字幕比人声 **晚 1.19s**(仍是旧 ASS 的偏移) |

用户两次都是**听出来的**("跟快闪的节奏没对齐"/"字幕慢了配音")。机器侧当时全绿。

**判据**(`glm check` ②c,已落 `commands.mjs::subtitleSyncErrors`,两条都是 **error**):

1. **mtime** —— `subtitles/<stem>.timing.json` 必须**不早于** `audio/<stem>.timing.json`。
   零假阳,直接命中"重配音忘重建字幕"这个动作。
2. **内容** —— `audio/timing.json` 的每一句起声,都要能在字幕 cue 里找到 **±0.05s 内同刻起步**的那条。
   防的是 `touch` 绕过 mtime(或手改 ASS)。
   🔴 **容差 >3 句**:钩子白字 / 栏目语大字 / 书名开窗三处的底边字幕是**故意让位**的
   (`subtitleSuppressWindows`),那几句本来就没有底部 cue(ep020 实测命中 3 句),按 0 判必误报。

**操作面就一句话**:动了 SCRIPT.md(尤其 `[+X]`)→ `voice` 之后**永远跟着 `subtitle`**,
再 `assemble`。判据只是兜底,别依赖它。

测试:`tests/test_subtitle_sync.mjs`(绿/红/容差三类输入都跑,含"3 句让位不报、4 句让位必报"的边界)。

### 人声对齐

VoiceStudio 的 `audio/*.timing.json` 按处理后的实际 PCM 样本数记录语义单元。
`unit_id`、`sentence_id`、`speech_plan_hash` 与朗读计划一致，
`timing_source` 为 `samples`。字幕直接使用这份时间窗，不按字符比例分配。

首尾裁剪使用 `trim_edges` 并保留弱起余量。ASS 长文本只换行或适配字号，
不得因此拆分或平移朗读时间窗。短单元不与邻句合并为新的时间单位。
其他配音引擎继续使用其现有时间轴契约。

字幕、合成和机检会拦住缺计划、旧估算时间轴、单元顺序或文字不符、
语义间隔不符，以及文稿或节奏配置已经改变的情况。旧音频需要先重跑
`glm voice` 再重建下游；原始组缓存保留供诊断，不能当作语义单元缓存复用。

---

## §6 合成

```
glm assemble
```

### 快闪段的三条音轨(术语:叫"音轨/声部",**不叫"层"**)

> 同一时刻**同时响**的独立声音叫音轨。"层"会被听成"两个版本叠在一起",
> 而事实是多条轨 `amix` 合成**一条**,视频里始终只有一条声音。

| 字段 | 声音设计里的叫法 | 干什么 | ep006 值 |
|---|---|---|---|
| `sfx.cover` | **床(bed)** | 胶卷转动的连续底噪 | `movie-projector-1441`(16.7 下/秒 ≈ 老放映机 16fps),vol **1.3** |
| `sfx.tick` | **点(hit)** | 每切一本的机械咔哒,9 本 9 枪 | `camera-click-1434`,vol 2.0 |
| `sfx.card` | **落点(button)** | 识别段单声收尾"嗒" | `page-turn-single-1104` |

**两条反直觉的硬约束:**

1. **床的音量调高,你要的咔哒反而消失。** 底噪本身也是规律的"嗒嗒嗒"(16.7Hz),
   实测 vol 1.8 时它的调制峰强度 1.00、咔哒只剩 0.26 基本听不见。降到 1.3 + 咔哒提到 2.0,
   两层才都站得住(0.87 / 0.44)。**这一项别顺手调大。**
2. **打点间隔 = `fSlot − xfF`,不是 `slot`。** 交叉溶解吃掉重叠,每本书视觉上只占 `slot − xfade`。
   按 `slot` 递推 → 9 枪铺到 1.87s 而快闪只有 1.30s,**后 3 枪漏进识别段且每枪都错位,日志一声不响**。
   验算:`k × (fSlot−xfF)/fps ≈ 快闪实占`。

### 要换快闪音效 → 先出试听包,别直接改 yaml(2026-10-09)

音效是**人耳判据**,但**听素材原声会骗人**:出厂电平参差极大(放映机 -28.4dB / 快门 -22.2dB,
差 6dB),直接听会按"谁响"来选,而产线里每轨都有各自的 volume,响度本来就能配。
所以先按**角色**把电平对齐再听音色:

```bash
cd audio-story-video-wizard
python3 scripts/sfx_audition.py <spec.json> <输出.mp3>
```

- **三个角色 + 对齐口径**(= ep010 现用素材折算后的电平,改口径要同步改脚本 + 本节):
  | 角色 | 对齐量 | 目标 | 来源 |
  |---|---|---|---|
  | 床 `cover` | RMS | -26.1 dB | 1441 的 -28.4 + 20log10(1.30) |
  | 点 `tick` | PEAK | **-1.0 dBFS** | 现用 1434 按 vol 2.0 折算已到 **+5.5dB(=削顶)**,试听件不许再削一层 |
  | 落点 `card` | PEAK | -7.0 dBFS | 1104 的 -3.9 + 20log10(0.70) |
- 输出带**中文语音编号**(`say -v Tingting`),避免"第三个是哪个"的歧义;spec 里 `sample:false`
  的条目只当折算基准(现用素材)不出试听段。
- **试听件内部再做一次峰归一到 -1.5dBFS**:九枪瞬时峰叠在床底噪上,不归一的话"谁削顶谁听着刺",
  会带偏判断。峰归一只抬上限,**不改三轨相对关系**。
- spec + 产物放 `episodes/<ep>/renders/_sfx-compare/`,候选素材入库到
  `assets/sfx/candidates/mixkit-sfx-<id>.mp3`,**同时**更新 `assets/sfx/LICENSE.md` 候选池表
  (授权靠下载当场记 URL,事后反查不了)。

### 开场 → 正文的过渡(2026-10-09 用户反馈立)

原来是 `concat` **硬切** —— 而正文段之间都是 `dissolve_s` 溶解,**全片唯一一处没有过渡的接缝**。
用户反馈"快闪结束后,切视频太快了"(2026-10-09 又补一句:"**转场画面跳得太快**")指的就是它。

**先把指哪儿量出来,别靠感觉找**:`ffmpeg -vf select='gt(scene,0.08)',metadata=print` 扫全片,
快闪之后**只剩一个** score 0.345 的孤立尖峰 = ep010 的 **14.93s**,一帧切完。
(快闪段内部 12.33~13.33 有 9 个小尖峰,那是每本切换,属正常;13.33→14.93 之间**零跳变** = 识别段是干净的。)

> 这句话有两种读法,**同一个参数同时能解** —— 所以别去猜是哪一种:
> ①"跳" = 硬切太突然(要平滑)→ 溶解解;②"太快" = 书封落地停得太短(要留白)→ 溶解**把识别段的
> 书封又多留了 X 秒**(见文末 ⚠️)也解。要更慢就直接抬 X,不用改结构。

`visual.intro_dissolve_s` > 0 时改成 xfade 溶解:

```
[0:v]fps=30,settb=AVTB,tpad=stop_mode=clone:stop_duration=X+0.5,settb=AVTB[ivpad]
[ivpad][vbody]xfade=transition=fade:duration=X:offset=introActual
```

**三条设计要点,缺一条就崩(2026-10-09 实测顺序踩了两遍):**

1. **末帧多冻 X 秒**,由 xfade 吃掉这段重叠 → **总时长不变**
   (`introActual + X − X`,实测 90.20s 对 90.20s)。所以字幕/音频时间轴**一个数都不用跟着改**。
2. **`settb=AVTB` 两侧都要补**。解出来的 intro 是 time_base `1/15360`,正文链是 `1/30`;
   不一致时 xfade 直接报 `Failed to configure output pad on Parsed_xfade`(加它才过)。
3. **冻帧留 0.5s 余量**(故写成 `X+0.5`):xfade 要求 `len(first) − offset ≥ duration`,
   而 `introActual` 是 pieces 累加的**理论值**,实际渲染有帧取整误差。多冻的部分被 xfade 丢掉,不进成片。

⚠️ 别把它当成"加个转场"就完事 —— 它同时改掉了"快 → 慢"那个停顿的**落点**:识别段的书封会多停 X 秒。

**ep010 定值 `intro_dissolve_s: 1.0`**(2026-10-09)。参考系:正文段之间是 `dissolve_s: 1.2`,
这一处是开场→正文、色差更大,**取比 1.2 略短**。改这一个数不用动别的:
⚠️ 2026-10-09 当天这里曾被改成"正文 0.8"—— **那是误判**:当时用 `grep -E "^\s*dissolve_s:"` 查各集,
而 **BSD grep 不支持 `\s`**,查不出任何结果,于是把"ep005~ep010 都写了 1.2"读成了"都没写"。
实测(用 `[[:space:]]` 重查):**ep001/002 没写、ep003/004 显式 0.8、ep005~ep010 六集全部显式 1.2**。
总长不变(90.20s 对 90.20s)、音频不动、字幕不动。验收方式是**并排 A/B**(`hstack` 旧硬切 / 新溶解),
只看接缝那 4 秒;`scene` 扫描里那个 0.345 尖峰应当被打散成一段缓坡。

🔴 **这个参数是「框架默认」,不是"某一集的开关"(2026-10-09 收口)**:
`EPISODE_DEFAULTS.visual.intro_dissolve_s = 1.0` —— 代码缺省就取它,所以**本集 yaml 不写也是 1.0**;
`assets/episode-template.yaml` 同名项只是**文档镜像**。要硬切必须**显式写 0**。

> 收口前的错法(别再走):这个数当初只写在 ep010 的 `episode.yaml` 里,而代码缺省是 `?? 0`
> —— 结果是"这一集有过渡、下一集忘了写又退回硬切",文档还写着"默认 0.5"。
> **参数没进 `EPISODE_DEFAULTS` 就不算沉淀**,只算给一集打了补丁。同理 `tail_silence_s`
> 也已进 `EPISODE_DEFAULTS.audio`(默认 2.0)。
> `glm check` 现在会在"开场存在且该值为 0"时报一行,把"新集漏写"从人眼降级成机器判。

### BGM:单曲贯穿,不分段

对标《一生》**全片一首**(谱自相似 4s 窗/0.5s hop,相邻窗相似度均值 0.976、最低 0.941 ——
真换曲会掉到 0.6 以下)。用 `piano-reflections-22.mp3` × **0.83** ≈ **-19dB** 垫底。
分段换曲的代码能力保留着(`bgm.segments`),但**默认不用**。

> ⭐ **2026-10-06 用户定稿:默认曲换为 `old-old-love-1038.mp3`(Old Old Love,乡村木吉他)**,
> 已写入 `episode-template.yaml` 与 `LICENSE.md` 曲库表。原曲前 60s RMS -25.8 →
> **文件已预增益 +1.8dB 到 -24.0**;**垫底音量同日经 ep007 两轮听感定为 `volume: 0.7` ≈ -27.1dB**
> (ep006 的 1.0/-24dB 用户判"偏满",两轮降到 0.7 后固化进模板默认值)。
> 重下原曲必须重做预增益。换曲折算仍按 `volume = 10^((-24 - 前60s RMS)/20)` 起步,再按听感调。

> 🔴 **2026-10-06 修正**:垫底目标原写 -27dB,**错了 8dB**,且 RMS 基准取了全片(应取前 60s,再差 2.7dB)。
> 实测:对标 5 条归一到 -14 LUFS 后,句间 p20 = **-19.4dB**、人声 p80 = -15.0(人声只比垫底高 4.4dB);
> 我们 ep006 是 p20 -27.4 / p80 -14.9(**高 12.5dB**)。差异全在句间,不在人声。
> 该结论与 `episodes/ep006/review/对标比对-对标账号E.md` 的「P0 #1:垫底 -34.9,低 12.5dB」
> 是**两个独立口径互证**(那份用 p10 + 电台类对标,建议 -22~-24;p10 比 p20 低约 3~4dB → 结论一致)。

> ⚠️ 频谱类判据**先确认采样率**:曾拿 16kHz 单声道副本测"是否换曲",得出"分阶段换曲"的错误结论;
> 从原 mp4 重提(`-vn -ac 2 -ar 48000`)后结论就翻了。

### 想换 BGM 怎么换(最小步骤)

1. 测**前 60s** RMS(**别测全片、别测旧副本** —— LICENSE.md 的原表就是这么错的,
   `silent-descent-614` 差 7dB;全片口径又会让 piano22 再差 2.7dB):
   ```bash
   ffmpeg -nostats -i bgm.mp3 -t 60 -af "astats=metadata=1:reset=0" -f null - 2>&1 | grep "RMS level dB"
   ffmpeg -nostats -i bgm.mp3 -t 60 -af volumedetect -f null - 2>&1 | grep mean_volume   # 两法应差 ≤0.6dB
   ```
2. 按**垫底目标 -19dB** 折算 `volume = 10^((-19 - 前60s RMS)/20)`。已折算好的:
   `piano-reflections-22` → **0.83**、`the-journey-79` → **0.55**、
   `ode-to-loneliness-520` → **0.87**、`romantic-getaway-88` → **0.64**、`beautiful-dream-493` → **0.64**。
   (`silent-descent-614` 要 2.6 > 上限 1.0,**不能当垫底**)
3. 硬约束:`atrim=0:dur` **永远从曲子开头取**,不够长尾部静音(不循环、不掐高潮)。
4. **选曲结构标准**(别凭曲名):低频厚 + 中频让开给人声 + 高频留一点空气感。
   `piano-reflections-22` 的毛病是 Mixkit 把它归在 **Corporate Music**,质心 844Hz、
   4kHz 以上只剩 0.01%,闷到没空气感。

> 别顺手用 `segments` 分段 —— 对标实测**全片一首**,分段是偏离对标。

### 🔴 垫底乐自带人声哼唱 → 不许换曲,用「留白段去人声」(2026-10-08 ep009 裁决)

**症状**:旁白盖着听不见,**人声一停它就独奏露出来** —— 用户听到的结尾"呵呵"就是它。
成因:默认曲 `old-old-love-1038` **整首都带人声**(全曲 90% 的 2s 窗人声带占比 > 50%)。
**用户裁决:这首曲子要保留**(换曲方案当场被否决),所以只能在混音层解决。

```yaml
bgm:
  track: old-old-love-1038.mp3
  volume: 1.0
  tail_devoice: [300, 3000]   # 旁白落完后切掉人声频段,保留低频厚度 + 高频空气
  tail_devoice_xf: 0.5        # 交叉溶解时长,避免频谱突变
  tail_fade_lead: 0.0         # 淡出起点 = 旁白落完(见下一节:提前退 = 退完仍剩静音)
  tail_fade_dur: 3.0          # 铺满留白 —— 旧值 0.8/1.5 正是"结尾 2s 没声"的成因
```

> 🔴 **去人声与淡出是两件事**,别用一个参数办两件事:
> **去人声** = `tail_devoice` 切频段(绝对电平 < −38dB);
> **收尾** = `tail_fade_*` 铺满留白(见下一节)。旧写法靠"提前淡出"防止哼唱暴露,
> 代价是把留白前段让给静音 —— 那正是用户听见的那 2 秒。

**三条错路实测过,别再走一遍**:

| 试法 | 实测结果 |
|---|---|
| 换曲 | **用户否决** —— 要的就是这首 |
| 挪起点 offset 3.0s,让结尾落进"人声带占比最低"的窗口 | 哼唱只 −28.9 → −29.8dB。占比 54%→34% 是**假象**:那段整体能量也低,**绝对电平没降**,照样听得见 |
| 只切中频 300~3000Hz(不带淡出) | 只削 12dB。这首**全频段**都有 2~6Hz 起伏(连 6–16kHz 都有 −2.5dB),单切压不住 |

> 🔴 **判据必须用「绝对 dBFS」,不用「占比」** —— 占比会被"整体能量也低"骗过去。
> 目标:留白段人声频段(300~3000Hz)**< −38dB**。
> ⚠️ **调制谱分不出人声和器乐**:整首曲子各频段常同步起伏,`old-old-love` 连 6–16kHz
> 都有 −2.5dB 调制。判定"有没有人声"要看**切掉该频段后能量掉多少**,不能只看调制。

**为什么"提前淡出"是错路**:它确实能盖掉哼唱暴露窗口,但代价是**音乐提前退完 → 留白后段变成死寂**
—— 用户听见的"结尾 2s 没声"就是这么来的。
正解 = **两件事各归各**:去人声交给 `tail_devoice`(切频段,判据是绝对电平),淡出交给 `tail_fade_*`(铺满留白)。
旧版的"提前 0.8s + 1.5s 收干净 + 嫌空调到 2.2"**已否决**,别再照抄。收尾口径见下一节。

### 片尾:冻帧 + BGM 铺满(**默认不留静音窗**;原委 2026-10-09 更正)

🔴 **更正本段原标题**:原文写「用户要求「约 2 秒静止无声停顿」」—— **读反了**。
用户当天提的是**四条问题反馈**之一(「③ 片尾约 2s 静止无声」,与 ①②④ 并列),
被误读成"需求"并固化成 `tail_silence_s: 2.0`;用户当场否掉:**「要这个干嘛？肯定不要啊」**。
**默认已回到 0**(`EPISODE_DEFAULTS.audio.tail_silence_s = 0`)。

片尾收法 = **落点说完 → 冻帧 → BGM 淡出收尾**,末尾**不留**一段死寂。落地靠两个数:

```yaml
audio:
  tail_s: 3.2              # 留白总长(旁白落完 → 片尾)
  bgm:
    tail_fade_lead: 0.0    # 淡出起点 = 旁白落完(提前 >0 = 音乐提早退,退完仍剩静音)
    tail_fade_dur: 3.0     # 淡出**铺满**留白(原 1.5 → 末尾 ~2.5s 没声音,就是用户听见的那 2 秒)
```

⚠️ **"结尾 2s 什么都没声"的成因**:不是"没清",是 `fade_lead 0.8 + fade_dur 1.5` 让 BGM
在旁白落完后 1.5s 就收干净,而留白还有 3.2s —— 剩下的时间就是死寂。**要么把淡出铺满,要么缩短留白。**

**可选旋钮**(默认**关**):`audio.tail_silence_s > 0` 时改为**声明式** —— 由它反推淡出收尾点
(`silenceAt = total + tail_s − tail_silence_s`),硬约束 `≤ tail_s − 0.3`(超了自动夹紧 + 告警)。
`glm check` 第 ③b 项**只在 `> 0.3` 时**才验末 N 秒**全频段** mean_volume(`> -50dBFS` 告警;
用全频段而非 300~3000Hz —— 这里要的是"整段没有任何声音")。

---

## §7 机检

```
glm check
```

断言:时长/分辨率/音轨/响度/真峰值/静止段/字幕越界/魔数。ep006 已加的兜底告警:

- 快闪段与旁白撞车(改了快闪参数但没同步改 `[+X]` 会直接报)
- 铺垫段过短(旁白第一句没说完画面就报书,像抢跑)
- 识别段 <1s、结尾留白不足、缺英文对照
- 🔴 **句间垫乐缺失**(2026-10-11 立):句间间隙的**全频段**电平取**中位**,< -45dBFS 判「很可能没配垫底乐」。
  实测分离度 —— 有垫乐 **-22.7~-27.1dB** / 无垫乐 **-91dB**,阈值 −45 两侧余量都 >17dB。
  **取中位、不取"最长间隙"**:开场栏目语→书名那段被书封咔哒音效占着,只看最长间隙会漏判"有音效没垫乐"。
  原委:ep017/ep018 开集时漏抄整个 `audio:` 段 ⇒ 全片只剩人声、句间是死寂,而**旧 check 一条都不报**
  (旧判据全建立在"已经有 BGM"的前提上,③ 那段还因 `devoiced` 缺省而整段跳过,只漏出「结尾留白仅 0.50s」这种下游症状)。

#### ep020 补的三条(2026-10-12 立,都是"过去只有文档、靠人耳发现"的)

| 判据 | 拦什么 | 实测标定 |
|---|---|---|
| **②c 字幕必须与配音同版** | 重跑 `voice` 后忘跑 `subtitle` ⇒ 旧字幕配新配音 | ep020 连踩两次,全片字幕比人声晚 **1.19s**;两级判 mtime + 每句同刻 cue(容差 >3 句) |
| **③ 人声起声对齐** | A 字幕早到人声 / B 幻觉音节 | A:ep011~ep020 **≤0.30s** vs ep007/008/009 **0.60~1.21s**(runbook §5 的 ep010 0.814s 同族);B:书名每字 >中位×1.45 且 >0.26s |
| **④ 素材解码体检** | 建池被中断留下的半截 mp4(有台账、色域也过) | `Invalid NAL unit size`;`glm color` 只读少量帧照样判通过 |

- ③A 🔴 **量"人声晚到"不能用句首静音段全长** —— cue 边界吸在句间静音**中点**,那个全长恒等于句间停顿
  (铁律 13e 同款陷阱),实测 ep020 会有 **16 句误报**。要取的是「`start` → 该静音段结束」。
- ③B **只有含《》的书名句判 error**(ep020 同名 A/B 实测:单独成组 0.301/字 vs 并组 0.176/字);
  非书名句同样虚高只 warning —— 引号收尾句(ep011/016 实测 0.31~0.36/字)可能是正常收尾拖长。
- ④ 台账有账 ≠ 能用。取料后**必须**体检(建池中断、网络截断都会留下半截文件)。

测试:`tests/test_subtitle_sync.mjs`(7 项)、`tests/test_voice_onset.mjs`(9 项,含"该绿时绿"的防误报项)。

#### ep021 补的一条(2026-10-12 立):②d 双语字幕必须真的落地

| 判据 | 拦什么 | 实测标定 |
|---|---|---|
| **②d 双语落地** | `subtitle.bilingual: true` 但成片字幕一句英文没有 / 只并了一半 | **6 集中招 3 集**:ep017(48 条翻译 / EN 轨 0)、ep019(49 / 0)、ep020(没做);ep016/018/021 双语齐全 |

- 🔴 **根因不是"忘了做翻译",是"做了没落地"**:`glm subtitle` 旧写法把 `en.json` 当**按索引对齐的数组**,
  只校验条数相等 —— 字幕轨条数会随配音漂(`splitChineseCue` ≤12 字重切 + 短于 0.35s 碎句合并都改条数),
  一漂就**整份静默丢弃** + 只 warn + **退出码 0**,ASS 退化成纯中文,母片照出照发。
- 🔴 **另一半症状是"错位"**:条数刚好相等但内容对不上时,索引对齐会把英文挂到别的中文句上
  (旧案见联动表 #36:ep017 的 "I get zero" 挂到「闹钟关了」下面)。**错一位比没英文更糟。**
- ✅ **现在的口径(`commands.mjs::alignEnglishByZh`)**:`en.json` 三种写法 ——
  ① `[{"at": 7.885, "en": "…"}]`(推荐,at = 待译清单「起」列换算成秒)
  ② `[{"zh": "中文原文", "en": "…"}]`(标点/大小写不敏感)
  ③ `["…", "…"]`(纯数组,**只在条数完全相等时放行,且带漂移警告**)。
  配不齐 = **`glm subtitle` 直接 error**,并把 `en.todo.md` 刷成当前这版(已配上的标出来,只补差几句)。
  **既不再静默丢英文,也不允许按位置硬凑。**
- 🔴 ②d **以 ASS 为准,不以 `subtitles/<stem>.timing.json` 为准** —— 后者是中间产物,
  一次失败的 `glm subtitle` 会先把它写脏再报错(实测:timing 里有 47 条英文、ASS 仍是纯中文)。
- 关掉双语的正规做法 = `episode.yaml` 写 `subtitle.bilingual: false`,**不是**让翻译烂在半路。

测试:`tests/test_bilingual_subtitle.mjs`(20 项,含"拿 ep016~ep021 真数据跑:该红的三集必须红、
该绿的三集必须绿"—— 判据不跑存量 = 白立)。

写稿审阅统一见 [写手规则](../assets/writer-rules.md) 和 [写作与审稿](writing-and-review.md)。

- 新集默认 `book-label`（语录稿）：断言钩 → 误解三连（可选）→ 原句钉（1–2 句）→ 重新定义（2–3 次）→ 许可/身份收尾。书做封面/tag/原句钉，正文不叙事、不出现作者生平。
- 语录稿不追原文占比；原句钉是必须项（1–2 句可核原句），旧模板 `mainline` 等只读兼容，不再作为新集选项。
- 五功能保留；不要求固定拍数；时长 45–80 秒按内容定。
- 语录稿结尾用许可/身份确认，不派行为指令；不得拼接或改写成伪引文。
- 机器检查原句钉在场、首句/单句长度、引文标记、CTA、重新定义次数和许可收尾特征，不能证明出处真实。事实、语境、说话人和逐句删除测试由人工审核。

选题与选书按 [选题与选书](selection.md)：先定伤口题，再按书型 A/B/C/D 选书选钉；BRIEF 至少 3 个候选，写清书型、情绪断言钩子、核心原句（原句钉）、书名标签测试、备选与失败条件。旧模板只读兼容。

## §8 渲染

```
glm render        # 出母片 + 抽帧 + DELIVERY.md
```

抽帧核验:
```bash
ffmpeg -i renders/xxx.mp4 -vf "fps=1/4,scale=228:-1,tile=5x3" -frames:v 1 renders/抽帧核验.jpg
```

---

## §9 跨文件联动表(改 A 必须同步改 B —— ep006 最痛的地方)

| # | 改了什么 | 必须同步改 | 漏了会怎样 |
|---|---|---|---|
| 1 | `flash_slot_s` / `flash_xfade_s` | **SCRIPT.md 里的 `[+X]`**,X = `slot×9 − xf×8`(帧对齐后的实占秒) | 快闪和旁白撞车,书名在咔哒声中出口 |
| 2 | 栏目语那句旁白 | `intro_slogan_s` 必须保持 **`auto`** | 填死秒数会和句子长度脱节,快闪起点错位 |
| 3 | `body_groups` | 素材时长门槛(配额 = 段长÷份数) | 素材不够长 → 回绕重播 + 段尾黑屏 |
| 4 | `visual.size` / `canvas` | `check` 的分辨率断言 | 成片尺寸对不上,机检报错 |
| 5 | `hook_text`(钩子字) | = SCRIPT.md 第一句断言钩（显式配置优先，所有模板同一口径） | 画面说 A、旁白说 B |
| 6 | 加了/换了 `sfx.tick` 素材 | 确认**衰减 <30ms**(包络峰值掉到 -20dB 的时间) | 相邻两枪重叠,又变成"咔咔咔" |
| 7 | ~~换书目 → 重做尾卡~~ **尾卡已整体取消(2026-10-08 用户裁决,永久)**:`audio.end_card` 不再配置,结尾 = 末帧冻帧 + BGM 淡出,不再出现「大家都在搜索」搜索卡。ep008 是最后一集有尾卡。历史:`assets/search-card.png` 曾按书目重做(ep007 串过集) | ~~成片尾卡给上一本书导流~~(已随尾卡一起消失) |
| 8 | 换了书目 | **重抓读者声库**:`scripts/fetch_reader_comments.py <书名> --min-chars 70`,细筛后出 `epXXX/review/reader-voice/READER_VOICE.md` | 上一集的读者感悟措辞串进这一集(同 #7 尾卡串集教训) |
| 9 | 读者素材进稿 | **不带归属语**。`glm script` 已自动拦「有人读完写道 / 还有人写 / 评论区有人…」并判 **error**;要当讲书人自己的感慨说 | ep009 v2 三处归属语连着出现 = 听感变成念评论区,被当场砍掉 |
| 10 | 稿件字数/时长 | `duration_s` 是**计划值**(下游一律以音频为时间基准),稿子定稿后按实际长度回填;`script.enforce_budget: false` 连参考提示都关掉 | 为了凑时长去删读者素材 —— 用户 2026-10-08:不需要在原有基础上去压字数 |
| 11 | 引了书里的原句 | 必须用**直角引号「」**包起来(讲书人自己的话不要用) | `glm script` 靠「」识别可核原句；语录稿必须有 1–2 句原句钉，逐条核；旧模板只读 |
| 12 | 原文或段落组织改了 | 重跑 `glm script --check`，核对 `review/QUOTE_CHECK.md`；旧模板只读 | 不为配比拆引文或补空槽；文稿改动撤销 SCRIPT 与下游旧确认 |
| 13 | **改了 `cli/` 里的生产逻辑**(分段/分句/混音/字幕) | **四处一起改**:① 代码 ② `tests/` 加不变式 ③ **本 runbook 对应章节** ④ **`assets/episode-template.yaml`**(新集默认) | ep009 连修 4 个 bug 全是"代码改了、框架没跟" —— 模板和 runbook 里 `tail_devoice` 是 0 处,`SKILL.md` 的 `segKey` 还停在 v5(代码已 v7,且文档内一处写 v6 一处写 v5 自相矛盾)。**新集会原样再踩一遍** |
| 14 | 改了**分句**逻辑(`voicestudio_tts.split_sentences`) | 配音缓存 key 的版本串(现 `'split-v2'`) | 同文本命中旧产物 = 白改,重跑也听不出区别 |
| 15 | 改了**画面分段/分桶**逻辑 | `segKey` 输入依赖（模式、分段参数与超采样倍率）及实现版本；同步缓存行为测试 | 命中旧缓存,成片仍是老分段 |
| 16 | 给 BGM 加了新能力(如 `tail_devoice`) | 老集想用要**逐集补配置**,代码不会自动生效 | 默认关闭 = 老集继续有问题(ep006/007/008 待补) |
| 17 | **改了开场钩子句** | ① `visual.hook_text` = 新第一句断言钩 ② `visual.hook_hold_s` = 新第一句实测时长 ③ **先试合成量首句**（`references/opening-hooks.md` 音频与画面联动；旧模式1.788s仅作参考） | ① 只改文稿不改这两处 = 画面白字跟旁白不是一句、字比声音早消失(`glm check` 会报"白字挂 X s、第一句实际说 Y s") ② **按字数估首句时长必错**:同字数差 40%、去标点反而变长、随分组漂移 → 不实测就会写出一条永远过不了「第 2 句起声 ≤2.0s」的第一句(ep014 实测:旧读数 1.792s → 新分组 1.372s) |
| 18 | 改了复盘口径(`cli/lib/metric-profiles.mjs`) | ① `assets/episode-template.yaml` 的 `publish.platform` 注释 ② `references/workflow.md` FEEDBACK 段 ③ `tests/test_cli_production.py` 的 TestFeedback | 复盘表和文档口径分叉 —— 抖音会用小红书的指标指导优化,方向是反的(2026-10-08 实案) |
| 19 | 改 **`cli/lib/text.mjs` 的 `CTA_PATTERNS`**(禁 CTA 判据) | `assets/writer-rules.md`「预算与口播」禁用项 | `tests/test_cli_production.py::test_check_rejects_forward_cta_variants` | **判据窄于规则 = 规则没定**。ep004~007 带病出片,根因是 pattern 只写 `转发给`、实际措辞是「转给她」;改词表必须把**真实句式**写进测试,别只测教科书写法 |
| 20 | 改 **`cmdFeedback` 的落盘 / `GENERATED_MARK`** | 本文 §14 纪律 4;`episodes/*/review/FEEDBACK.md`(手写 DOU+ 诊断) | `TestFeedback` 的 `test_handwritten_feedback_is_not_overwritten` | **要挡的是所有会写 `FEEDBACK.md` 的路径**(含无平台数据那次)。命令的输出全是局部 `lines.push`,新分支很容易落在提前 `return` 之后 —— 改完逐个分支确认都过那道标记检查 |
| 21 | **查明一条运维/环境结论**(后端卡死、性能异常、宿主能力) | ① **本 runbook 对应章节**(如 §3 配音)② `SKILL.md` 同主题节 ③ `tests/test_doc_sync.py` 加关键词护栏 | 结论只活在 Agent 记忆里 —— 下一集照 runbook 排查会重新踩一遍。**ep009 配音卡死就是这么漏的**:`flush-memory` / `ram_available` 在 runbook 里 **0 处**,护栏也只盯代码字段、盯不到运维知识 |
| 22 | 改**后期皮肤**(grade/grain/vignette/particles/dissolve/zoom/motion 任一项) | `cli/lib/project.mjs` 的 `SKIN_PRESETS`(**一处改,新集全生效**)+ `references/style-pack.md` 那张表 + `assets/episode-template.yaml` 的 `skin` 注释 | 逐集手抄 = ep003~ep009 那种"每集一套皮肤",想统一得回头改七个文件、每集重跑一次渲染 |
| 23 | 改素材准入或台账格式 | 模式与数量统一改assets.mjs的visualPlan；全视频下限取MIN_CLIP_COUNT，本集可覆盖。高度同步抓取端MIN_HEIGHT_DEFAULT与体检端MIN_CLIP_HEIGHT；台账格式同步asset_ledger.HEADER与parseLedger | status / run / assemble / check直接消费相同规则，回归覆盖模式选择与数量边界 |

| 24 | 改 **`cli/lib/text.mjs` 的 `OPENING_ANCHOR_PATTERNS`**（开场具体锚判据，2026-10-09 外部调研立） | ① `references/opening-hooks.md`（证据与三条范式的取值处）② `assets/writer-rules.md` 开场节的引用段 ③ `assets/episode-template.yaml` 的 `hook_text` 注释 ④ `tests/test_doc_sync.py::TestOpeningHookEvidenceDocumented` | 判据与证据各说各话 —— 下一集改钩子还是靠拍脑袋（这次连改四轮都是同一句式换词，根因就是没有取值处）。**这条判据刻意只判 warning**：它替人**点出信号**、不替人**决定句式**（2026-10-09 更正：旧版此处引的"用户裁决第 1 句固定句式豁免"**不存在**）|

---

## §9.1 联动表新增行(2026-10-09)

| # | 改了什么 | 必须同步改 | 漏了会怎样 |
|---|---|---|---|
| 25 | 改 **`visual.intro_dissolve_s`**(开场→正文的过渡,用户反馈"快闪结束后切视频太快"立) | `assets/episode-template.yaml` 同名注释;本文 §6「开场→正文的过渡」段 | 全片唯一一处硬切回来了(其余接缝都是 `dissolve_s` 溶解)。⚠️ 这个 xfade 有两条**必需前提**,改滤镜图时必须保住:① 两输入 `settb=AVTB` 对齐时基 ② 冻帧留 0.5s 余量 —— 缺一个就 `Failed to configure output pad on Parsed_xfade` |
| 26 | 改 **`audio.tail_silence_s` / `audio.tail_s` / `bgm.tail_fade_*`**(片尾收尾) | 本文 §6「片尾:冻帧 + BGM 铺满」段;`assets/episode-template.yaml` 片尾与 bgm 两处注释;`glm check` 的「片尾纯静音」判据(**仅 `>0.3` 时**才跑) | 声明与实测分叉:写了 2s 静音但淡出没收干净 = 片尾还带响。**判据用全频段 dBFS(阈值 -50),不用占比**(占比会被"那段整体能量也低"骗过去)。夹紧规则 `tail_silence_s ≤ tail_s − 0.3` |
| 27 | 修改原始音频裁剪或语义单元合成 | 原始单元缓存命名空间、成品处理代码指纹、样本级时间轴、§5 人声对齐及回归测试 | 裁剪语义改变后不能沿用处理方式不同的原始缓存；组诊断切句不参与生产 |
| 28 | 改 **`scripts/sfx_audition.py` 的三个角色电平口径**(床 RMS / 点 PEAK / 落点 PEAK 的目标值) | 本文 §6「要换快闪音效」表的三个数;`assets/sfx/LICENSE.md` 候选池 | 试听件与产线电平分叉 → 按试听选的方案上机后响度不对,"听着挺好一上机就打架"。口径来源 = **ep010 现用素材折算后的电平**,现用素材换掉时必须重算 |
| 29 | 往 `assets/sfx/` 或 `candidates/` **加音效素材** | `assets/sfx/LICENSE.md` 的入库表 / 候选池表(**下载当场记 URL**) | 素材站抹 metadata,**事后反查不了**。授权链断了 = 这条片子不能商用,而且查不回来 |
| 30 | 立一条**集间并行**结论(两集能不能同时跑) | 本文 §0「两条流水线能不能同时跑」;`SKILL.md` 的「阶段顺序」节;`tests/test_doc_sync.py::TestEpisodeParallelismDocumented` | 结论只活在 Agent 记忆里 —— 下一集又会把「写稿 ∥ 下素材」误判成不能并(2026-10-09 当场发生过),或反向去给台账加锁(收益为零还添 race) |
| 31 | **改素材入口** | materials.mjs、commands.mjs 的 visual/quark、pipeline.mjs、assets.mjs、夸克参考与素材行为测试 | 默认夸克按需取料，先准备再验收；来源、内容指纹和正式使用分别记录，候选不直接进入合成 |
| 32 | 修改 `voice.pause_threshold` / `voice.pause_target` | 单元内 `regulate_pauses.py`、计划间隔保护、成品缓存键、停顿机检及模板 | 只规整独立单元内部静音；计划间隔在规整和变速后插入 |
| 33 | 修改 `voice.pace` 或局部句子节奏 | 朗读计划、单元 PCM 变速、实测时间轴、成品缓存、字幕与回归测试 | 全局与局部比例作用于单元；局部比例不改变计划间隔；缓存命中不重复变速 |
| 34 | 修改 `voice.clause_gap` / `voice.group_gap_pad` / `voice.min_sentence_gap` | 统一朗读计划、框架默认、样本级装配、下游计划校验及模板 | 逗号间隔与句末间隔分别定义；显式 `[+X]` 覆盖默认；只重装配已缓存单元 |

| 35 | 新集初始化 | 使用 glm init 创建配置；默认值来自 EPISODE_DEFAULTS，本集明确覆盖优先 | 核对 voice、audio、visual、subtitle、publish；不复制旧集状态或整份配置，避免错误继承素材模式与时长 |

| 36 | 改 **`stripCuePunct` 的标点口径**（烧字幕前剥哪些标点） | ① `commands.mjs::stripCuePunct`（**唯一改动点**）② `glm check` 判据 ②b「字幕残留破折号」（error）③ `tests/test_subtitle_punct.py` ④ 本文 §5「烧进画面前的标点剥离」表 | 标点漏剥 = 大字字幕挂半个符号（2026-10-11 用户报「字幕有好几个 -- 」）。🔴 **不要顺手改 `splitChineseCue`**：改分句会同时改字幕轨的**条数**和**每条的文本**，中英对照跟着错位（ep017 实案：破折号→逗号后条数仍是 48，旧的条数校验放行了，但英文 "I get zero" 挂到了「闹钟关了」下面 —— 已回退）。2026-10-12 起 `en.json` 改按 **at/zh 锚**对齐、配不齐直接 error（见 §5「②d 双语字幕必须真的落地」），**但错位风险没消失，只是从「静默」变成「报错」** —— 改分句后仍要重出 `en.todo.md` 重对。剥离层不动字符数 ⇒ 边界与时间轴零影响。⚠️ 别把单个半角 `-` 也剥掉（`well-known` / `1975-1985`） |

| 37 | 改**钩子段长度**（钩子句加/减、换序 —— 用户报「字幕有好几个 -- 」那次收尾时立，2026-10-11 ep017/ep018 实案） | ① SCRIPT.md 里的 `[+X]`（**必须重新量**，不是照抄上一集）② `visual.hook_hold_s`（= 新第一句实测时长）③ 判据全在 `glm check` ④ ⑥：钩子占比 / 5s 线 / **「快闪段与旁白撞车」** ⑤ `references/opening-hooks.md` 的音频与画面联动「联动」 | 🔴 **钩子段一变，栏目语那句的落点与时长都会动，`[+X]` 就作废**。机制有两层：① 钩子段加长 ⇒ 栏目语整体后移（`leadS` 变）⇒ 快闪起点 `flashStart = leadS + sloganS + wordS` 同步后移，这层**自己会抵消**；② **栏目语那句自身时长随分组漂移**（`max_per_group: 3`，它从「与钩子同组」变成「单独成组」时 ep017 实测 **2.12s → 1.47s**）⇒ 书名旁白落点相对快闪**提前 0.65s** ⇒ 撞车。ep017 实案：只补了钩子占比，书名起声 13.34s 落在快闪窗 12.47~13.77s 内，`glm check` 报「快闪段与旁白撞车」；`[+1.7]` → `[+2.2]` 后书名 13.92s ✓、快闪落回留白。**别用「上一集留白能用」当依据** —— 留白只跟本集实测的两句时长有关 |

| 38 | 写作策略变更 | 同步 writer-rules、BRIEF、写作包、模板、机检、审稿说明和行为测试；检查新集入口及在制分集 | 规则单一来源，段数、占比与收尾偏好不得伪装成硬门槛；事实与引用核验仍保留 |
| 39 | 改**画面运镜平滑度 / 字幕逐字节奏**（2026-10-17 立；用户反馈原话「图片还是一抖一抖的，**机器感**很重」，对标「对标账号A」逐帧实测） | ① `EPISODE_DEFAULTS.visual.zoom_supersample`（框架默认 **3**）② `EPISODE_DEFAULTS.subtitle.progressive_char_s`（**0.09**，对标 0.08）+ `progressive_fade_ms`（**90**，≈3 帧）③ `commands.mjs::supersampled()` / `fpsNormalize()` ④ `glm check` 第 ⑤⑥ 条判据 ⑤ `tests/test_motion_smoothness.mjs` | 🔴 **画面抖、节奏不匀、逐字过慢，机器一条都不报** —— 成片照出、`check` 照过，只有人眼能发现，所以必须钉成判据。两条根因：A `zoompan` 把裁剪窗口**取整到整像素**（缓推每帧只挪 0.33px ⇒ 几帧不动后"咯噔"跳 1px）；B 低帧率素材（24fps）直接 `fps=30` 是**复制帧**，源帧 3:2 抽拉。ep027 实测：开场 7.9s 内 ≥0.5px 跳帧 **16 → 1 次**（剩下的 1 次是书封转场本身）；帧差变异系数 **0.664 → 0.450**，周期性 1.2~1.45 尖峰整段消失；渲染只慢 32%（1.6s→2.1s / 5s 素材），补帧反而更快（帧间差异小、编码更省）。⚠️ **新加 zoompan 必须走 `supersampled()`** —— 直接写 `scale=${cw}:${ch}` 就是退回抖；⚠️ `zoom_supersample: 1` = 显式退回旧行为，`check` 会 warn |

| 40 | 夸克 `SESSION` / Apple Events 不可用（2026-10-20 立） | ① `references/quark-material-spec.md` 的「会话阻塞：分享直连」节 ② 本文 §4 ③ `SKILL.md` 的「降级路径」 ④ `tests/test_doc_sync.py::TestMaterialProductionContract` ⑤ `tests/test_quark.py` 的 share 路径行为测试 | 下一集又把“会话不可用”当成素材源不可用，去点 GUI、读 cookie 或换图库，或者把可用的分享链接浪费掉。分享模式不适用个人网盘节点与目录别名；全量索引预算耗尽只表示未查完 |
| 41 | 改**成片视觉包装规格**（字幕字号/描边、品牌水印、顶栏胶囊；2026-10-24 竞品复测立） | ① `cli/lib/media.mjs` 的 `TITLE_STYLE` / `WATERMARK_STYLE` / `buildAss` 的 Style 行（动态字幕 78 号 + Outline 4 无阴影、水印 64/36 号带描边——**唯一口径**，封面 `cover.mjs::buildCoverAss` 的字号/MarginV 从 TITLE_STYLE 取）② `scripts/render_bookplate.py`（胶囊几何 944/1080 × 386/1920 @y292、遮罩 `RGBA(18,22,28,124)`、1.5px 高光描边、书名 50/作者 35 @720 基准、长书名收缩保护；**黑胶转盘动效不动**）③ `commands.mjs::cmdAssemble` 的 bookplate overlay（**直接 alpha 叠，无模糊层**）+ 钩子/栏目语 drawtext `borderw=4` ④ `references/benchmark-notes.md` §三 ⑤ `review/bookplate-align-preview.png` 新旧对照 | 旧值（字幕 66 号细边、水印 34 号、胶囊 33% + gblur 毛玻璃）实为「示例账号」轻版口径；33% 深色在近白天空 ΔL<50、卡片"隐身"，毛玻璃模糊与对标账号A实片不符（实片是深色透底、无模糊）。改任何字号/透明度后必须：重跑 `assemble`（书名卡缓存按脚本内容哈希自动失效）+ **人眼看亮景与暗景各一段**（见 §10） |

---

## §10 机器拦不住的(必须人眼 / 人耳)

1. **素材贴不贴题** —— 机器认不出"欧洲牧场放不进中国乡土"。见 §4。
2. **咔哒听不听得见** —— 用**调制谱**验证,别用瞬态密度。混音里各层瞬态互相淹没
   (我们的床本身 18.5/s),密度只在同床下可比,跨片对齐数字必然失真。
   看调制频率峰:**4.3Hz = 每刀咔哒、16.7Hz = 放映机转动、1.5~2.3Hz = 人声辅音**。
   ep006 修对后出现 **7.7 / 15.4 / 23.1Hz 的 1:2:3 谐波序列** —— 这是规律脉冲串的签名。
3. **书名角标有没有溢出** —— 虽然已统一走 ASS,长书名仍要抽帧看一眼。
4. **整体节奏** —— "停顿"不是留白也不是静音,是**节奏落差**:前面狂切,到这里突然停住。
   对标全片 `silencedetect -38dB` **零静默段**(垫乐全程铺着),别去找"该在哪里留白"。
5. **胶囊卡在亮景下还显不显眼** —— 机器不判"卡片存在感"(2026-10-24 ep033 樱花亮景实案:
   33% 遮罩在近白天空上 ΔL≈45,机检全绿但卡片隐身)。定稿前抽**最亮的一帧**看胶囊边界,
   校准口径见 §9 表第 41 条。

---

## §11 参数来源

新集从§0的glm init建立，默认值仅由EPISODE_DEFAULTS提供。本集已确认的覆盖写入episode.yaml；恢复时读取本集状态与真实产物，不复制其他集的配置或确认记录。字段说明见 [配置模板](../assets/episode-template.yaml)，素材模式见 [风格与素材](style-pack.md)。

---

## §12 还没自动化、每次要人工做的

| 环节 | 现状 | 说明 |
|---|---|---|
| 写文稿 | 人工 | 唯一必须人来的一步 |
| 挑素材 | 人工 + 抽帧 | 机器认不出贴题与否 |
| 抓书封 | `scripts/fetch_covers.py` | 豆瓣直链,必须带 Referer |
| 英文字幕 | 出待译清单后人工填 `*.en.json` | — |
| 发布封面 | `glm cover` | 新集video-frame：从当前构建视频选横竖帧与裁切，不另调色压字；先候选，再选帧，最后检查。规格与旧模式见[发布封面](cover-design.md) |
| 发布 | `douyin-autopublish` 半自动,见 §13 | 需用户单独点头 |
| 分集产物清理 | `scripts/episode_cleanup.py`(默认只演练) | **发布后手工触发**,不挂定时/不自动删 —— 见 §15 |

> 完成的定义:已验收成片 + 可恢复的项目文件都在。**不要因为一条样片渲染成功就宣称流程"已自动化"**
> —— 连续多条稳定产出后,才在 FEEDBACK 记录真实工时与人工干预点。

## §13 抖音发布(douyin-autopublish,ep007 首次全流程实测 2026-10-06)

```bash
# 0. 从当前构建视频选封面；横竖可选不同帧，先看候选再生成正式图片。
cd episodes/epNNN
node ../../audio-story-video-wizard/cli/glm.mjs cover --candidates 0.5,2,5
node ../../audio-story-video-wizard/cli/glm.mjs cover --at-v <竖版秒数> --at-h <横版秒数>
node ../../audio-story-video-wizard/cli/glm.mjs cover --check
# → renders/cover_vertical.jpg (1080×1440) + cover_horizontal.jpg (1440×1080)
# 候选秒数仅为示例；裁切缩放保留视频原画面，不另调色或压字。
# 发布前须通过当前PREVIEW验收；存量book模式需显式选择，详见cover-design.md。

cd douyin-autopublish
node serve.cjs                 # 起持久化 Chrome(CDP :9222,登录态留在 profile/)
node login.cjs 900             # 登录态过期时:二维码持续写入 out/qr.png,扫码即可
node publish.cjs <video> "<描述>" \
  --tags "<用交付说明里的「标签:」行,别手拼>" \
  --collection "示例账号·好书金句" \
  --schedule "2026-10-08 18:00" \
  --cover   episodes/epNNN/renders/cover_vertical.jpg \
  --cover-h episodes/epNNN/renders/cover_horizontal.jpg
node do_publish.cjs            # 点「发布」并回报
```

- 固定发布时间：视频号与抖音统一 `18:00`（`publish.channels_window` / `publish.window`，落在 17:00–20:00 时段内）；`glm init` 新集默认写入。

🔴 **标签三槽框架**(2026-10-10 立,替代「每集手抄整串 tags」——那是 ep010「键只在自己 yaml」同款病灶):
- 槽A `tags_classify` 归类大词(账号固定:好书分享/情感共鸣,不逐集动);
- 槽B `tags_exp` 情绪/圈层实验槽(逐集可换可空,设 `[]` 即关;一次只动一个变量,判读 = 7 天藏/赞比;
  现值 `治愈`,ep012 首试)。⚠️ 只放平台联想能命中的词(发布链路 = 两字前缀→联想点选,三档不中落纯文本 = 白挂);
- 槽C 作者+书名**不落 yaml** —— `buildTags()`(project.mjs)从 `episode.book` 自动带出并去重;
- 单一口径:`glm check` 判据(标签缺《书名》→ error,缺作者 → warning)、SCRIPT.md 模板、交付说明全走 `buildTags`;
- 老格式兼容:yaml 手写整串 `publish.tags` 仍原样尊重(不重排),check 照常判书名 —— 但新集别再手写。
- `glm run` 出的交付说明里「标签:」行 = 最终列表,publish.cjs 的 `--tags` 从那里抄。

🔴 **标题必须含《书名》**(2026-10-10 立):publish.cjs 的第一个文本参数(30 字标题栏)
必须把《书名》写进去 —— 书名是搜索入口,收藏用户回找本集靠搜书名;
只进描述/标签 = 搜索流量断(ep010 教训:标题只有钩子「那句"我不想干了"…」)。
写稿规则见 `assets/writer-rules.md` §五;`glm check` 会读 SCRIPT.md 的「标题:」行,
缺《书名》**报错拦截**。

🔴 **book-label = 新集默认，也是新集唯一模板**(2026-10-23 语录稿定稿):
- 规则全文见 `assets/writer-rules.md` 与 `references/script-review-checklist.md`。默认 `script.template: book-label`（语录稿）：断言钩 → 误解三连（可选）→ 原句钉（1–2 句）→ 重新定义（2–3 次）→ 许可/身份收尾；书做封面/tag/原句钉，正文不叙事。旧模板 `mainline`、`six-beat`、`testimony`、`object-chain` 只读兼容。
- 语录稿必须有 1–2 句可核原句钉，逐字核版本/篇目/页码；流传语不戴「」。旧模板的原文占比建议只适用于旧集回看。
- `glm script --check` 不按拍数或人称密度拦截；机检不能证明原句真实。
- 改稿前回退 SCRIPT 撤销下游旧确认，保留旧产物作对照；新稿人工定稿后再重建配音、字幕和预览。

**发布封面**：新集默认`video-frame`，流程和完整参数见[发布封面](cover-design.md)与[风格与素材](style-pack.md)。

- **坚守 Option B 纯净美学**：对标 56/57 条作品保持画面纯净留白，严禁在封面正中添加粗大钩子大字；封面 100% 留给纯净的高清单反摄影自然/人物意境（深林、晨雾、阳光、素衣背影）。
- **智能横版顶边锚定**：开启顶栏胶囊时，系统底层自动执行横版顶边锚定（$y=240\text{px}$），使横版（1440×1080）与竖版（1080×1440）拥有完全一致的 52px 顶留白，彻底消除腰斩黑胶胶囊的底层隐患。
- 先从当前构建视频生成候选，再分别选择横竖帧和裁切区域。候选只写review，不替换正式封面。物理拦截开场快闪轮播区间（防止张冠李戴）。
- 封面不新增文字或改变调色；主体、字幕是否被裁掉需人工看图。
- `cover-output.mjs`维护发布规格与双图提交，`frame-cover.mjs`维护选帧与版本证据，`cover.mjs`统一分派和检查。
- 文稿、音频、字幕、素材或视频变化会使旧封面失效；只改封面选择不会使视频验收失效。
- 抖音准备和提交两阶段验证同组横竖封面，视频号验证竖版。更换本地同名文件后必须重新准备表单。
- 缺少cover_style的存量集兼容book；book、book-focus、footage可显式调用，选帧失败不自动回落。
- 平台诊断及本地像素检查不能代替实际预览；需要核对平台裁切后的画面。


- **表单自动化已全线实现**(2026-10-07,`lib/tags.cjs` + `lib/publish_extras.cjs`,3 轮草稿实测):
  - **话题**:打全词(如 `#情感共鸣`)联想浮层**确定性不弹**;必须打两字前缀(`#情感`)→
    候选里点全名精确匹配(候选 = 编辑器外可见 `[class*="tag-hash"]`)。编辑器内选中后的
    话题节点 = `div[data-mention="#"]`,校验按它对名字。三档前缀都不中才落纯文本兜底。
  - **合集**:`.semi-select` 里含「请选择合集」的点开 → 选项 contains 匹配(选项带「N个作品」尾巴)。
    合集需先在「内容管理 → 作品合集 → 创建合集」建一次(ep007 建了「示例账号·好书金句」,
    封面 1080×1080 深底金字,PIL 可复刻;合集创建后有审核期,「设为公开」要等审核过)。
  - **定时**:radio 点「定时发布」→ 输入框带只读遮罩,**打字无效**;走日历:点输入框 →
    点日历上的「日」→ 点底部 `.semi-datepicker-switch-time` → 双列裸 `li`(第一列时/第二列分,
    按出现顺序区分,目标值先 scrollIntoView)点选。发布时间支持 2 小时后~14 天内。
  - **封面**:点第一个「选择封面」(竖版在前)→ 弹窗传图 → 确认键按**语义**取
    (`完成`/`保存`/`确定` 都收,见 `lib/publish_extras.cjs::settleCoverModal`),
    **循环点到"页面上再没有可见的封面弹窗"为止**。⚠️ 传**横版**时平台会再叠一层
    「设置封面」确认(键 = `保存`)—— 旧版只认「完成」→ 这层没人点、弹窗残留盖住发布按钮
    (2026-10-09 ep010 实测,当时靠手工点掉)。合集封面弹窗同样是「保存」。
    设置竖封面后平台会自动生成横封面,弹「设置横封面」up-sell 时点「暂不设置」即可。
- **登录坑**:`login.cjs` 旧版只查 cookie 名就报 LOGIN_OK —— profile 残留 cookie 会让它
  没扫码就提前退出(2026-10-07 修复,现以页面真正进入后台为准)。**且等待期间不许导航**:
  旧版每几秒 goto 一次主页,把扫码握手打断,用户确认了也登不上 —— 现在内层循环原地轮询 URL/页面文本。
- 发布成功的判据 = 内容管理页出现该作品且状态「已发布」,不是 do_publish 的退出码。
- **⚠️ 点发布会触发身份验证**(短信验证码,发到**账号绑定手机**)。绑定手机不可用时:
  弹窗里「选择其他验证方式 → **刷脸验证**」—— 弹抖音 App 扫码,App 内刷脸即过。
  验证通过后**之前那次的发布自动续上完成**,页面跳到 content/manage;
  此时 `do_publish.cjs` 会误报 `NOT_ON_EDIT_PAGE` —— **先查内容管理页再下结论,别重复点发布**。
- 验证弹窗在**主文档**(fixed 定位 → `offsetParent` 为 null,元素查找别用 offsetParent 过滤)。
- 发布成功的判据 = 内容管理页出现该作品且状态「已发布」,不是 do_publish 的退出码。

---

## §14 复盘口径(`glm feedback`,2026-10-08 按平台拆开)

判据不在 `commands.mjs` 里写死,统一在 **`cli/lib/metric-profiles.mjs`**,由 `episode.yaml` 的 `publish.platform` 选择。

| 平台 | 核心指标 | 分母 | 达标线 | 权重排序 |
|---|---|---|---|---|
| `douyin` | **收藏率** | /播放 | 2% | 收藏 > 复访 > 铁粉互动 > 5秒完播 > 完播 > 评论 > 点赞 > **转发(最后)** |
| `xiaohongshu` | 藏/赞比 + 破圈比 | /点赞 | 0.25 / 0.384(⚠️ 值来自抖音对标号,未验证) | — |

四条纪律:

1. **两种分母不可混比**。率(/播放)是平台算法看的;结构比(/点赞)是对标拆解得到的互动形态。
2. 转/赞0.384仅描述历史样本互动结构，不要求稿件追加可转发落点或CTA。自有作品分别比较留存、收藏/播放和转发/播放，不跨分母计算差距。
3. **权重排序是调研得到的启发式**,抖音官方从未公布精确权重。达标线只填有依据的项,`null` = 无判据,**不编数**;缺的字段留 ⬜ 并提示去后台哪一页看。
4. **人工写的复盘不会被命令覆盖**。生成的那份首行带 `generated-by: glm feedback` 标记;
   `review/FEEDBACK.md` 没这个标记 → 本次生成落 `review/FEEDBACK.auto.md` 并警告。
   依据:ep007 的 `review/FEEDBACK.md` 是手写的 DOU+ 四项诊断(76/81/80/79)+ 留存曲线判读,
   是后续所有决策的证据,一键 `glm feedback` 顺手清掉过不了。

```bash
glm feedback --hours 2 --interventions 4 \
  --metrics "play=1001,collect=8,digg=17,completion=1.04,bounce_2s=66.3"   # 也可 --metrics-file <json>
glm feedback --platform xiaohongshu        # 临时覆盖 episode.yaml 的 publish.platform
```

抖音考核周期 **7 天**(期内持续收藏/复访会触发二、三次补流),别发完一天就判死刑;
播放 < 500 时上表判定全部降级为「样本不足,先不下结论」。

---

## §15 分集产物清理(`scripts/episode_cleanup.py`,2026-10-09 立)

片子定版并发布后,`episodes/epNNN/` 里会留下三类**过程垃圾**。实测(八集 1.8G):

| 块 | 体积 | 性质 |
|---|---|---|
| `renders/preview.mp4` | ~192M | 与母片 `renders/<集>.mp4` **逐字节相同** —— `glm render` 里就是 `copyFileSync`,七集各存两份 |
| 进片素材 `visual/clips/` | ~730M | 片子定版后,只有**重剪**才用得到 |
| 渲染缓存 `.cache/assemble/` | ~155M | 可重建,代价是重跑编码 |

> ⚠️ 别按目录名想当然:"下载后没选上"的候选池(`_sea_candidates*`)**只有 ep010 一集**(303M),
> 老流程根本没有候选池这一层。目录名的大小会骗人,先跑脚本实测再下结论。

### 调用(纯手工,不挂定时)

```bash
# 在本机任意位置跑;第一条是"看一眼"(只读,不动任何文件)
python3 \
  audio-story-video-wizard/scripts/episode_cleanup.py

# 确认清单后再执行(删除进废纸篓 ~/.Trash/glm-clean-<时间戳>/,相对路径保留,可整体捞回)
... episode_cleanup.py --apply                 # 清 T1 + T2
... episode_cleanup.py --apply --relink        # preview 改成指向母片的软链(省 192M,两条路径都还在)
... episode_cleanup.py --apply --clips         # 连 T3(进片素材等)一起 —— 等于确认这些集不再重剪
... episode_cleanup.py --only ep003,ep004      # 只处理点名的集(缺省=全部);配合 --clips 精确清某几集
... episode_cleanup.py --json                  # 机器可读
```

> ⚠️ **删到废纸篓 ≠ 磁盘已回收**:`~/.Trash` 与项目在同一块盘,体积只是"搬了个地方"。
> 要真正腾出空间得**清空废纸篓**;在那之前随时能把这一批整体移回原位。

**脚本无第三方依赖(纯标准库)**,任何 `python3` 都能跑。跑一集收尾时**只跑第一条(演练)**,
把清单给用户看;要不要 `--apply`、要不要 `--clips` 由用户点头 —— **不许 Agent 自己删**。

### 分档(按"删错的代价"分,不按目录名)

| 档 | 内容 | 默认 |
|---|---|---|
| T1 过程垃圾 | 候选池 `_*`、`clips_unused`/`_unused`、`renders/_diag`·`_sfx-compare`·`frames`、`filtergraph.txt`、`AB-*.mp4` | 删(无损) |
| T2 重复副本 | `preview.mp4`(与母片 md5 相同) | 删(`--relink` 改软链) |
| T3 需点头 | 进片素材 `clips/`、老集 `ai/`·`images/`·`prompts.*`·`template.md`、`.cache/assemble` | 加 `--clips` 才动 |
| T4 只报告 | `benchmarks`、`voice-auditions`、`douyin-autopublish/out/{deep,bench,bench2,backup}` | 从不删 |

### 三条纪律(写在脚本里,参数绕不过)

1. **只清已定版的集** —— 判据 = `renders/<集>.mp4` 存在(跑过 `glm render`)。未定版的集
   (有 `preview` 没母片)整集跳过,只进"未定版集·只预估"栏:它的候选池可能还在挑。
2. **默认 dry-run;真删加 `--apply`,且走废纸篓** —— `~/.Trash/glm-clean-<时间戳>/` 保留相对路径。
3. **白名单写死在前缀匹配** —— 参数怎么传都不动。

### 永不触碰(白名单 = 硬编码,见脚本 `WHITELIST_PREFIXES` / `KEEP_TOP`)

- `assets/voice-cache`(**跨集复用**,130 条配音)、`assets/sfx`
- `references/素材台账.md`(**跨集查重的唯一真相源**)
- `cli/` · `tests/` · `references/`
- `douyin-autopublish/profile`(**Chrome 登录态**,997M,删了要重新扫码)
- 每集的 `audio/` · `subtitles/` · `review/` · `writing-pack/` · `episode.yaml` · `SCRIPT.md` · 母片 · 封面

### 两个联动点

- **老集(ep < 10)的上限只到 T2**:它们入库时改了中文名、没记来源 id,`clips_unused` 删掉就真没了 ——
  所以老集的 `clips_unused` 归 **T3** 由人点头(判据是 `LEDGER_EPOCH_EP = 10`,与 `cli/lib/assets.mjs` 同一个数,
  `test_doc_sync.py` 钉住两处不许漂)。
- **删 `preview.mp4` 的副作用**:`glm check` 默认找它,找不到会报"没有待检文件" ——
  所以建议用 `--relink`(建软链而非删除),两条路径都还在,**零副作用省 192M**。

### 落地位置(五同步)

脚本 `scripts/episode_cleanup.py` · 本节(§15) · `SKILL.md`(项目产物节) ·
`tests/test_doc_sync.py::TestEpisodeCleanupDocumented`(三条纪律 + 白名单 + 常量一致性)。
**不写进 `episode-template.yaml`** —— 清理是**发布后的运维动作**,不是每集可声明的配置项。
