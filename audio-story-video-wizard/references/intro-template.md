# 开场结构与素材交接

开场布局由 `cli/lib/media.mjs::introLayout` 计算，合成、字幕和封面共用；完整执行入口见 [生产手册](production-runbook.md)。

## inkflow v3（2026-11-04 定版，全库唯一开场）

| 时间 | 画面 | 声音 |
|---|---|---|
| 0–1.7s | 品牌固定开场（`assets/brand/opening.json`）+ 钩子字（居中，淡入/常驻） | 念钩子；不给底边字幕 |
| 2.0–3.1s | 品牌固定开场 + 栏目语「今天分享的是」 | 念栏目语；不给底边字幕 |
| 3.1–4.5s | 前 N-1 本**别人的书**封 + 末张**本集书**封全屏硬切（`assets/bookplates/`，0.10–0.20s/刀，无黑场） | 逐刀 tick（11 枪）；无人声 |
| 4.5–5.5s | 墨吞末张 → 正文第一镜浮现（压暗→转亮）+ 书名字逐字透出 | 无落点音效；无人声 |
| ≈5.5s | 3D 胶囊书名卡叠在活场景上淡入（0.4s），常驻 | 书名念白（约 5.9–7.5s）；不给底边字幕 |
| ≈7.5–8.3s | 正文第一镜继续 | 句间留白 |
| ≈8.3s+ | 正文首句起（同一镜继续，正文从第 2 镜起） | 正文首句；底边字幕起 |

- 旁白顺序：**钩子 → 栏目语 → 书名 → 正文**（开场结构见 [选品与连排规则](../assets/writer-rules.md) §四）。对标账号D原片 0–1s 是栏目语，没有钩子；钩子前置是用户 2026-11-04 裁决，不是对标账号D原样。
- 字段：`visual.intro_style: inkflow`；`flash_covers: 11`、`flash_slots` 默认 `INKFLOW_SLOTS`（0.10–0.20s 减速）、`flash_black_s: 0`、`flash_land_s: 1.00`；`flash_slot_s` 仅 classic 用；`hook_hold_s` 缺省 **0**；`intro_card_fade_s` / `flash_hold_s` 不参与。
- 墨层：主题书封→正文 1.0s 叠化；`ink-clouds` 云层（lut floor 40/110、crgb2 brightness -0.10/contrast 1.05、hold 0.55D、cubic 清墨）用 20% 黑衬 + `maskedmerge` 盖住书封，云散正文浮出；书名 0.34H。`ink_transparent`/`ink_blackout_s` 已退役，代码不再读取。
- 钩子字：`hookTextOf` 从 `inkflowHookCue` 取句；钩子在开头（0–1.7s）画在品牌开场/正文第一镜上，Xingkai `0.094H` 居中、逐字 alpha `0.10s/字`。**墨窗文字从 `inkflowBookCue` 取书名**，逐字透出，不是钩子。
- 书名卡：`book3d` 胶囊，`bookplateStart = landingStart + flash_land_s + hook_hold_s`，叠在活场景上常驻；末张=本集书，卡缩略图仍保留。
- 机检：C1 五段（钩子/报名/快闪/墨+书名字/书名卡）、C3 ≤4.5s、C4 5.5–7.0s、C7 墨/书名字/卡结构；C5 首条 inkflow 集建基线，之后逐集锁死。
- 封面：品牌常驻帧标准位 6.5s；快闪（3.1–4.5s）与墨窗（4.5–5.5s）禁止选帧（`glm cover` 会打印可用起点）。
- 音效（2026-11-04 v3）：`cover_mode: per-slot`、`tick: camera-click-1434.mp3`（11 枪，0.13s/枪，vol 0.80）；`card: null`（去掉 5.47s 水滴爆点）；连续马达 `synth-yixi-match` 只作备选，不再进默认。

## 品牌固定开场

- 唯一真源 `assets/brand/opening.json`（`clip` / `in` / `out` / `crop`），由 `cli/lib/brand.mjs` 读取，`glm assemble` 只认它。
- 分集想覆盖必须显式 `visual.brand_override: true`；否则 episode.yaml 里的 `intro_clip` 会被忽略并告警。
- 当前（2026-11-03 用户裁定全面切换）：`jiangnan/opening-1080x1920.mp4`，窗口 0–7.1s，单镜连续整条直用。
- 换素材只改这一个文件 = 改所有集；来源与改造记录见 `assets/pool/jiangnan/POOL.md`。

## 旧范式（只读兼容，不用于新集）

- `intro_style: classic`：12 本含本集书末张 × 0.10s + 0.2s 黑场 + 全屏书封识别段（1.05s 淡入）。ep043 及更早存量集。
- `intro_style: drop`：8 本别人的书减速 + 墨云落版本集书封（2026-11-03 深夜 v2，仅 demo，未进生产）。
- 两者仅作存量兼容；新集一律 inkflow。C5 在范式切换处自动跳过比对并建新基线。

## 快闪时机与素材

- `visual.intro_flash` 只对 classic 生效；inkflow 固定 `flashAt = leadS + sloganS`。
- 快闪书封 = `assets/bookplates/` 公共池前 N-1 张（默认 10）+ 末张本集书（默认 11 本）；前 N-1 本才是别人的书；分集自带 ≥2 张时 classic 仍可覆盖。
- 快闪封面亮度归一：每本按 `coverYAvg` 的 Y 用 `lutyuv` 增益到 90（限幅 0.5–1.8）；避免 65↔170 爆闪，本数/刀距/时长不变。
- 书封全屏出血（`scale` 填满 + 居中裁边）；来源/许可见 `assets/bookplates/` 与 `assets/ink/README.md`。
- 取料与验收：实拍/摄影图优先本地池（`glm pool`），缺口再 `glm visual` 从夸克按需补充；书封保留来源，检查魔数、方向、亮度与书名可读性。
- 合成后读取 `glm check` 的实际时间轴，抽 报名语/快闪刀点/墨窗/钩子字/书名卡/正文首帧；用 `scripts/opening_asr_check.py` 转写自己成片开场，比对 栏目语/钩子/书名 三段时序。
