# 配音选型与运行

本项目支持 VoiceStudio、火山 TTS 和 edge-tts。当前框架默认引擎是 VoiceStudio；本集 episode.yaml 的 voice 块优先，已经确认的音色不逐集重选。新设备上的 profile 需要实际存在，不能把另一台设备的档案 ID 当作可迁移音色。

## 引擎边界

| 引擎 | 执行入口 | 前置条件 | 时间轴 |
|---|---|---|---|
| voicestudio | scripts/voicestudio_tts.py | 本地服务可用，模型和本集 profile 已就绪 | 合成后切句，输出 SRT 和 timing |
| volc | scripts/volc_tts.py | 本地凭据与相应资源授权，用户允许付费调用 | 逐句合成并生成 SRT 和 timing |
| edge | 对应 Python 环境中的 edge_tts | edge-tts 已安装，需联网 | 分句级 SentenceBoundary，不保证词级时间戳 |

doctor 检查本集选定的引擎。服务健康检查通过仅证明可达；首次配音前仍需确认模型及 profile。Python 解释器按实际模块需求选择，本地引擎不依赖 edge-tts。

离线且没有可用本地服务时，可以经用户确认采用系统 say。say 不产出字幕，必须补齐时间轴才能继续，不能把它作为无感替代。

## VoiceStudio

先检查服务与档案，再执行本集配音：

~~~bash
python3 <技能目录>/scripts/voicestudio_tts.py --list-profiles
node <技能目录>/cli/glm.mjs voice
~~~

profile_id 写在本集配置中；speed、guidance、seed、num_step 使用本集已确认值。

合成（GPU）与内容验收识别（CPU）严格交替、中间没有空档，整集会持续发热。`glm voice` 默认在两次新合成之间歇 15 秒（`--cooldown N` 或 `GLM_VOICE_COOLDOWN`，0 关闭）。冷却由 scripts/voice_cooldown.py 包在 voicestudio_tts.py 之外，不改请求与音频，也不进配音指纹，历史缓存和验收保持有效；代价是新合成较多的集耗时约增加三成。

支持三种合成模式：

- group：按分组请求，减少每次生成的固定开销，同时保持较短文本的时间轴精度。
- sentence：逐句请求，定位返工直接，但请求较多。
- whole：整段请求，切句依赖估计与静音吸附；适合试听，成片前重点核对时间轴。

group 的 max_per_group 限制组大小；isolate_quotes 可以让含摘抄的句子独立成组。显式留白标记也会影响分组，不假定所有改稿都只重跑一句。

后端超时、模型加载和组缓存的排障见生产手册 §3。判断请求是否太重时读取真实的 generate_timeout_s，不根据空闲内存臆测超时原因。任何后端环境变更都保持在用户当前授权范围内。

## 语速与停顿

目标字数由 duration_s ÷ 60 × wpm 推导。TTS 的速度参数与成片语速不是同一个数，先测时长与听感再调。

pace 使用 atempo 做变速不变调，并同步缩放 SRT 和 timing。只对新生成的音频应用一次；命中缓存时跳过。0 或 1 表示关闭后处理。

停顿由几层共同构成：

- 模型自带的自然呼吸。
- gap 插入的句间空白。
- group_gap_pad 对组间接缝的补量。
- min_sentence_gap 对组内可听停顿的下限。
- 文稿中的显式留白。
- pause_threshold 和 pause_target 对过长句内静音的规整（阈值以成片可听秒为准，规整在变速之后执行）。

测“可听停顿”使用跨边界的实际静音段，不只计算 cue.start 与上一条 cue.end 的差。后者可能只反映插入的 gap，不能反映模型呼吸。

调整停顿后检查起声、书名句、摘抄句和结尾；音质是否顺畅仍需要完整试听。具体测量与回滚方法见生产手册。

## 火山 TTS

凭据使用 VOLC_TTS_API_KEY 或本地 .volc_tts_key，不要求用户提供明文。模型、speaker 和资源授权必须与脚本实际调用的接口一致；不能把同名音色在不同资源库中的可见性当作调用权限。

实际 payload 由 scripts/volc_tts.py 构造。指令、情绪和速度是否生效需要试听确认，不能仅凭参数被接口接受就声称生效。价格与额度以账户当次返回或服务商官方信息为准，不沿用历史调研数字。

## 剪映导入

已确认的剪映配音可以通过 scripts/jianying_grab.py 获取实际音频，再补本集时间轴。导入时核对文件来源、文稿版本、时长与开头起声，避免拿到上次预览或旧稿。

不通过声学距离声称已识别某个商业音色。基频、谱心与 LTAS 用于对比听感和稳定性，需要同条件样本与重复测量；最终音色选择以人耳验收为准。

## 缓存与返工

glm voice 的缓存包含文本、引擎和影响音频或时间轴的参数，并验证产物指纹。后端句级或组级缓存可以复用生成结果；改变组文本或切句规则会改变复用边界。

改配音后依次执行 subtitle、assemble、check，再验收预览。不能只替换 MP3 而继续使用旧字幕。详见 [运行契约](runtime-contract.md)。



