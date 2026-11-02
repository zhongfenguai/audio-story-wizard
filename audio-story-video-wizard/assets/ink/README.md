# 水墨落版资产（2026-11-03）

`intro_style: drop` 的本集书封落版 = **现成毛刷扫屏素材驱动的两段式 maskedmerge**
（擦除 → 黑场出书名胶囊 → 浮现，对齐对标账号A"墨迹/毛刷状蒙板擦除 → 全黑 → 书卡从烟雾/墨迹
蒙板缝隙里透出"的取证结构，见 `references/benchmark-notes.md`）。

## 文件

- `brush-sweep.mp4` —— 1080×1440@30、2.2s、灰度 yuv444p：**白毛刷斜向扫过黑底**，
  覆盖率 24%→92%（干笔飞白留细缝）。落版唯一动效来源，与书封无关，全 drop 集共用。

## 来源与许可

- 源素材：Pixabay 视频 `23325`（2560×1440@30、5.0s，monochrome liquid / brush wipe，
  Pixabay Content License：免费商用、免署名、可修改）。
- 取其 `2.4–4.6s` 段（覆盖率曲线最陡的一段）竖切 `crop=1080:1440:740:0`：
  `ffmpeg -ss 2.4 -t 2.2 -i pixabay_23325.mp4 -vf "crop=1080:1440:740:0,format=gray" brush-sweep.mp4`
- 检索/下载台账见会话临时目录；候选对比（22908 蓝墨 / 27797 烟墨 / 27806 水中翻墨 /
  61190 / 142001 / 21536 彩墨均否决）记录于 2026-11-03 会话，非库内资产。

## 管线侧链路（`cli/lib/commands.mjs` 的 `inkLandingMatte`）

```sh
blend 补帧压速(2.2s → flash_land_s, ~5.5x) → gblur 1.2
→ colorlevels 窄窗硬化(0.42–0.50,近二值留软边)
→ 白尾 tpad → 收尾 3 帧白场 fade 兜底(干笔飞白的细缝不给旧封面留星点)
```

两段式落版（`commands.mjs` 识别段 drop 分支）：

```sh
擦除 flash_land_s   = maskedmerge(旧封面, 黑, matte)   # 毛刷把旧封面刷成黑
黑场 flash_land_delay = 纯黑,书名胶囊此刻淡入(media.mjs bookplateStart = flashEnd + land_s)
浮现 flash_land_s   = maskedmerge(黑, 本集书封, matte)  # 同一刀刷子把新书封扫出来
```

- **为什么 merge 必须在 gbrp 全范围**：yuv420p limited-range 的白是 235，
  maskedmerge 按原始值混合，末帧会留 ~8% 旧封面鬼影（2026-11-03 实测）。
- **为什么不自构造动画**：先试过单枚溅墨 zoompan（`ink-splat-matte.png`,已删）——
  形态对但墨势单薄；现成毛刷素材的笔触纹理与对标账号A取证一致，胜出。
