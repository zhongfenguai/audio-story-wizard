# assets/bgm —— 垫底乐（BGM）曲库

曲库的唯一入口是 `manifest.json`。改 BGM **不要手改 episode.yaml 的 track 字符串**，
用 `glm bgm use <id>` —— 它会把该曲定标过的 `gain_db` 一起写进去。

```bash
glm bgm list                # 全库：时长/重心/BPM/调性/比例(vol)/素材增益(gain dB)/授权
glm bgm list --safe         # 只看能发布进成片的
glm bgm show 05-sacred-play-secret-place
glm bgm use  05-sacred-play-secret-place      # 写 track + volume + gain_db（只改 bgm 块，注释保留）
glm bgm check               # 清单自洽 + 本集引用可解析 + volume/gain 与定标一致
```

## 目录约定

| 路径 | 内容 | 能否发布 |
|---|---|---|
| `manifest.json` | 唯一事实源：曲目、指标、定标、授权 | — |
| `candidates/` | 榜单/对标曲目（酷狗网友上传版） | ✗ 只能内部试听 |
| `../sfx/*.mp3` | Mixkit 免费授权曲目（现役 old-old-love 在此） | ✓ |
| `_metrics.json` / `_calibration.json` / `_ingest.json` | 测量与定标的中间产物，可重算 | — |

查找顺序（唯一实现在 `cli/lib/bgm.mjs` 的 `resolveBgmRef`，`commands.mjs` 的 `resolveBgm` 只是薄封装）：
绝对路径 → 分集目录 → `assets/bgm/` → `assets/bgm/candidates/` → `assets/sfx/` → `assets/sfx/candidates/`。
所以 `track` 可以写 `candidates/04-felicity-pure.mp3`，也可以只写 `04-felicity-pure.mp3`。

## 指标口径（看数之前先读这三条）

1. **频谱 / 调性 / BPM 都测前 120s**。全曲测会被桥段和尾奏拉偏（实测 Sicilian Cafe 全曲重心
   72Hz、前 30s 却是 95Hz，23Hz 就换了判断）。
2. **BPM 有倍频歧义**。取的是起音包络自相关主峰，慢曲容易落在 2 倍速上：`old-old-love`
   测出 93.8，人工标注约 47 —— 两个值都在合法窗口内，算法无法区分。判读「是否贴赛道
   52–67 BPM」时，对慢曲要连 1/2 折算一起看，别只看一个数。
3. **定标绑定一条人声**。`bgm_calibrate.py` 用 `ep032` 男声做锚点（可用 `BGM_VOICE` 环境变量换）。
   换成明显不同音色/语速的配音，比例要重跑定标 —— 「停顿处 − 人声 p95」这个差值是针对它测的。

## volume 和 gain_db 是两件事

产线的响度由 `loudnorm(I=-14:TP=-2:LRA=11)` 在混音之后统一钉死，所以 **`volume` 不是响度旋钮**，
它只决定「BGM 相对人声的比例」：

- `gain_db` —— **素材级预增益**。曲库里电平差最大 18dB（rms120 从 −28.9 到 −10.7），
  而 `volume` 被夹在 `[0.01, 1]` 内，轻的曲子靠它永远垫不住。`gain_db` 把每首拉齐到同一基准，
  由 `_calibration.json` 定标得出，`glm bgm use` 自动带入。
- `volume` —— **创作比例**。1.0 = 与现役 old-old-love 相同的垫底强度；想让 BGM 更退后调 0.7。

定标口径：在**完整链**（tone → amix → loudnorm）之后测「停顿处 p10 − 人声 p95」，
把候选调到与现役同一个比例。基准 = `old-old-love-1038` @ `gain_db=0` / `volume=1.0` → 约 **−12.6 dB**。

> 为什么不能靠听：loudnorm 会把整体响度拉回 −14 LUFS，BGM 比例错了但总响度是"对的"，
> 耳朵只会觉得"有点糊"，说不清是哪儿。所以定标必须实测。

有几首**峰值因子太大**，加增益后 TP 触顶、loudnorm 转动态压限，比例再也上不去 ——
这类会标 `feasible: false`，`glm bgm list` 里显示「✗ 不可用」，具体数值见 `glm bgm show <id>`。

> `glm bgm use` 不支持用 `audio.bgm.segments` 做分段编排的集（分段各自有 track，
> 整体换曲不会生效）—— 遇到会直接拒绝并提示，不会假装写成功。

## 授权红线（硬约束）

- `publish_safe: false` 的曲目全部来自酷狗**网友上传版**（128kbps，无授权）。
  平台（抖音/小红书）做声纹比对，命中的成片会被**静音整条音轨**。
- 它们的用途只有两个：内部试听、对标参考。要正式用，必须换成
  官方曲库授权版 / 商用授权版 / 自己买断的版本，替换后重跑定标。
- 现役 `assets/sfx/` 下的 Mixkit 曲目是免费商用授权（见 `assets/sfx/LICENSE.md`），可以发布。

## 加一首新曲的标准流程

```bash
# 1. 放进 candidates/，命名 <榜单号>-<slug>-<版本>.mp3
# 2. 测指标（前 120s 口径，与对标同一套 STFT）
python3 benchmark/bgm-survey/bgm_measure.py
# 3. 定标（完整链迭代求解 gain_db）
python3 benchmark/bgm-survey/bgm_calibrate.py
# 4. 重新生成 manifest
python3 benchmark/bgm-survey/bgm_build_manifest.py
glm bgm check
```

**必须用前 120s 测**：全曲测会被人声段/桥段/尾奏拉偏
（实测 Sicilian Cafe 全曲重心 72Hz、前 30s 却是 95Hz，差 23Hz 就换了判断）。

BPM 是起始包络自相关**估计**，抒情钢琴偶尔会差一倍（现役 old-old-love 人工听感 47，
算法给 93.8）。它只用于描述快慢档位，不参与定标，别拿它当编排依据。
