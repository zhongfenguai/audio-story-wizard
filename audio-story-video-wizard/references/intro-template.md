# 开场结构与素材交接

开场布局由 `cli/lib/media.mjs::introLayout` 计算，合成、字幕和封面共用；完整执行入口见 [生产手册](production-runbook.md)。

**开场只此一套（2026-10-26 ep033/ep034 终版，逐帧 + ASR 词级双重实测对标账号A，见《对标账号A对照复核与改动方案》§9.1/§9.7）：报名段在旁白流内，画面负责仪式，声音照念但不给字幕。**

| 时间 | 画面 | 声音 |
|---|---|---|
| 0–1.4s | 双语栏目卡「今天分享的是 / Today's share is」 | **念「今天分享的是」**（实测对标账号A 0–1.1s） |
| 1.4–2.9s | 书封快闪（全屏出血、硬切 **0.10s/刀、12 本**、连续棘轮「慢90」） | 只有 BGM + 棘轮音效 |
| 2.9–4.7s | 本集书封全屏停住（黑场 0.2s 后**从黑水墨淡入 1.05s**）+ 书名卡 + 水印 | **念书名**（实测对标账号A 2.9–4.4s，**不念作者**），BGM 保持平底（2026-10-26 起 `ritual_swell_db` 默认 0；旧集非零值按本集配置） |
| ≈4.7s | 溶接正文 | 钩子起、底部字幕起（**报名段不给字幕**） |

- 报名段 = 节拍 1「今天分享的是。[+1.9]书名。[+0.5]」（ep033/ep034 实值）。`[+1.9]` 是试合成后的本集留白，覆盖快闪+黑场+栏目卡停留；不能照抄上一集。机检判据：书名 cue 偏移出识别段即 warning。
- 报名段由旁白锚定（`leadS = 栏目语 cue`），不整体平移；`intro_lead_s` 仅在旁白**无报名段**的裸开场形态下当无声栏目卡时长（当前脚本不触发）。
- **固定开场 = 品牌资产，不在分集配置里**：唯一真源是 `assets/brand/opening.json`（`clip` / `in` / `out` / `crop`），由 `cli/lib/brand.mjs` 读取，`glm assemble` 只认它。改这一个文件 = 改所有集。
- 分集想覆盖品牌开场，必须显式写 `visual.brand_override: true`；否则 episode.yaml 里的 `intro_clip` 会被**忽略并告警**（`本集写了 intro_clip=…，但品牌开场由 … 统一规定 —— 已忽略`）。
- 当前品牌开场（2026-11-03 用户裁定全面切换）：`jiangnan/opening-1080x1920.mp4`，窗口 0–7.1s。
  来源 douyin:<video_id> 登录态 1080 档，**单镜连续整条直用**（无循环、无叠化），画面为屋内茶席望雨中庭院+油纸伞。品牌素材在成片里实取约 4.8s（铺垫+栏目语+停留，由旁白 cue 锚定），余量约 2.3s。旧循环版（源片第 4 镜 3 段+0.8s 叠化）已退役，改造方法留档在 POOL.md。
- 素材来源与改造命令记录在该包台账 [pool/jiangnan/POOL.md](../assets/pool/jiangnan/POOL.md)；换素材只改 `assets/brand/opening.json`，不改任何分集。
- `montage_s: auto`；设 0 关闭开场。
- 底部字幕抑制窗 = 栏目语 cue 起点 → 书名 cue 结束 +0.3s（`subtitleSuppressWindows`）；机检校验书名 cue 落在识别段窗口内。
- **顶栏书名卡版式（2026-10-29 起）**：`visual.bookplate_mode` 默认 `book3d`（3D 书封 + 书名 + 作者，按参考图对齐：卡片 93.1%×32.7%W、书名字高 77–99px、作者随书名 0.58、文字在书封右侧居中）。`vinyl` 黑胶卡保留为可选。**声明 book3d 但 `assets/covers` 没有本集书封时会回退 vinyl 并告警**，不静默降级。
- 快闪书封 = **公共池 `assets/bookplates/`（全作品共用，N-1 张）+ 本集 `assets/covers/` 里的本集书封（最后一张）**；分集自带 ≥2 张时改用它自己那套（存量兼容）。共 **12 张**（`visual.flash_covers`，对齐对标账号A实测的 12–16 切点；原 9 张/0.22s 是 ep005 时代口径），末张必须是本集书目；**书封全屏出血**（scale 填满 + 居中裁边）——旧「居中卡片+虚化底」为对标账号E形态，已废弃。
- 每刀 **0.10 秒硬切**（30fps = 3 帧整）、`flash_xfade_s: 0`、`flash_black_s: 0.2`；识别段 `flash_hold_s: 1.8`，其中 `intro_card_fade_s: 1.05` 从黑缓升。
- **快闪音效 = 连续棘轮「慢90」**（`candidates/mixkit-1434-ratchet90.wav`，90ms 网格 ≈11 次/秒，`cover_volume 0.6`）。对标账号A原片是 ~1.6s 的「起转→减速→刹停」连拍；用户人耳终选匀速慢网格（有意偏离，记录在 `assets/sfx/LICENSE.md`）。逐刀 tick / 落地 card 随旧三声部范式退役；书名落点不再靠 BGM 顶起（2026-10-26 起默认 0）。
- **BGM 从 0s 铺满仪式段**：混音链对每条 BGM 段先做头部静音切除（曲库轨可能自带 2~3s 静音头），快闪/识别段的 ritual 提升默认关闭（2026-10-26 用户裁决：BGM 全程平稳）；旧集显式非零时才生成包络。

## drop 范式：8+1 减速 + 水墨落版（2026-11-03 对齐对标账号A）

`visual.intro_style: drop` 是**可选开场范式**；不写 = `classic`，旧集行为不变。

- **8 张别人的书**（`assets/bookplates/`，`flash_covers: 8`）+ **本集书单独落版**；本集书不进轮盘。
- 每张时长走 `visual.flash_slots` 数组，默认 `0.13/0.13/0.13/0.17/0.17/0.16/0.20/0.24`（减速）；`flash_black_s` 固定 0，硬切无黑场。
- 栏目语「今天分享的是」**压在轮盘上**（`flashAt = leadS`，不单独出栏目卡）；`intro_card_linger_s`/`intro_word_s`/`intro_card_fade_s` 在 drop 模式不参与。
- 落版用**两段式毛刷水墨**（2026-11-03 定稿，取代同日早先的单段溅墨与 11-02 的 gl_WaterDrop xfade）：白毛刷先**擦除**旧封面成黑（`flash_land_s`）→ **黑场**（`flash_land_delay`）出书名胶囊 —— 对标账号A"黑底先出书名"→ 同一刀刷子再扫过，本集书封**从墨迹缝隙里浮现**（再一个 `flash_land_s`）。matte 资产与封面无关（`assets/ink/brush-sweep.mp4`，Pixabay 23325 竖切，推导链见该目录 README）。停住音（`sfx.card`）打在浮现完成刻，胶囊淡入打在黑场起点。merge 全程在 gbrp 全范围做，yuv420p limited 白(235) 会留 8% 鬼影。
- 识别段 `flash_hold_s` 要覆盖书名念白；ep043 实测 2.7s（书名 cue 6.6–7.3s、落版起点 4.67s）。`glm check` 的「书名念白没压在识别段」会提示。
- 音效：`sfx.cover: null` + `cover_mode: per-slot` + `sfx.tick: camera-click-1434.mp3`（逐刀咔哒）+ `sfx.card: landing-water.wav`（落版水滴/水花）。
- C5：`classic→drop` 被视为**范式切换**，首条 drop 集自动建立新基线（`packagingDiffWithPrevious` 检测 `intro_style` 变化后跳过比对）；之后 drop 集之间照常锁死。

示例（ep043 测试集实测）：

```yaml
visual:
  intro_style: drop
  flash_covers: 8
  flash_slots: [0.13, 0.13, 0.13, 0.17, 0.17, 0.16, 0.20, 0.24]
  flash_black_s: 0
  intro_card_fade_s: 0
  intro_card_linger_s: 0
  flash_hold_s: 2.7
  flash_land_s: 0.40
  flash_land_delay: 0.12
audio:
  sfx:
    cover: null
    cover_mode: per-slot
    tick: camera-click-1434.mp3
    tick_volume: 0.8
    card: landing-water.wav
    card_volume: 1.0
```

## 灵活快闪时机（`visual.intro_flash`）

默认 `after_hook`，自动落在报名段之后（`flashAt = leadS + sloganS + cardLingerS`）：

- `after_hook`（默认）：报名段结束即闪；
- `start`：开场 0s 即闪（不推荐，栏目卡与快闪叠加）；
- 显式秒数：指定秒数切入；
- `false` / `none`：关闭快闪（此时不要求 assets/covers）。

## 取料与验收

- 实拍与摄影图优先从本地素材池（`glm pool`）准备，缺口再由 glm visual 从夸克按需补充，书封保留来源。检查图片魔数、方向、亮度和书名可读性，不能只看文件名。
- 书封获取可用 `scripts/fetch_covers.py`；跨集书架图可复用，末张仍需对应本集书目。候选放 review。
- 合成后读取 `glm check` 的实际时间轴，抽取栏目卡、快闪刀点、黑场、识别段与正文首帧；**用 faster-whisper（VoiceStudio 运行时 venv）转写自己成片开场**（`scripts/opening_asr_check.py`），比对 栏目语/书名/钩子 三段时序与对标账号A实测（0/2.9/4.9）同构。ep033 实测 0.00/3.36/4.62，ep034 0.00/2.86/4.70。
- 对标账号A对照六条机检（2026-10-26 立，对照方案 §5-C）：C1 开场四段段缺（栏目卡→快闪→识别段→钩子）/ C2 封面重抽与母带一致 ≤8/255 / C3 书名卡 ≤4.5s 进场 / C4 钩子起声 4.5–6.0s / C5 包装参数与前一条对齐集完全一致 / C6 绿系素材 ≥50% + 人物 ≥3 张（人物读池级 `PEOPLE.json`，正脸/姿态纪律仍是人工核对）。C1–C4 与 C2 生效自 ep033，C6 生效于声明 `color_window` 的集。
- 发布封面避开整个快闪区间与书封段；标准品牌帧 6.5s，开场参数变动后以 `glm cover` 打印的可用起点为准，规则见 [发布封面](cover-design.md)。
