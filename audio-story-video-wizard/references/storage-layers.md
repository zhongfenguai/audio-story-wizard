# 存储分层契约（2026-11-04 立）

> 本项目是「规则驱动的短视频产线」，不是素材仓库。**文件放在哪一层，只由一条判据决定**：
> **这个文件坏了，能不能从上一层重建？** 能 → 往下一层放；不能 → 往上一层放；规则本身 → L0。

清理、查重、盘点一律按本契约的层次说话，不再按目录名或临时的
「有没有被引用过」现编口径。历史盘点中出现的「沉睡库存 / 从未引用」等说法
一律以本契约为准作废：见下方 L1 的「常驻库」说明。

## 四层

| 层 | 位置 | 职责 | 可否重建 | git |
|---|---|---|---|---|
| **L0 引擎** | `cli/` `scripts/` `references/` `tests/` `SKILL.md` | 规则、代码、契约、测试 | 不可重建，是真相本身 | 全量追踪 |
| **L1 资产库** | `assets/pool/<pack>/` | 母题素材池，供 `glm pool` 选图 | **不可重建**（原件来自外部，重下要走授权/抓取） | 只追踪台账与派生索引，媒体本体按 `.gitignore` 排除 |
| **L2 工程** | `episodes/epNNN/` | 一集一次的工作副本与产物 | 可从 L0+L1 重跑 | 追踪文稿/字幕/配置；媒体走软链或排除 |
| **L3 归档** | `.downloads/` `benchmark/` `douyin-autopublish/out/` `.quality-review/` `.archive/` `audio-story-video-wizard/review/`（媒体） `episodes/**/hyperframes-exp/{media,out}` `~/.Trash/glm-*` | 只读留档、研究数据、一次性实验、可回退的删除 | 不参与生产 | 不追踪 |

### L0 —— 唯一允许人工改规则的地方
`glm check`、`glm pool`、`episode_cleanup.py` 的判据都在这里。
**禁止把媒体文件放进 L0**（`assets/ink`、`assets/sfx` 属 L1 的音频类，见下）。

### L1 —— 母题素材池，常驻库（不回收）
`glm pool --pack <pack> --images` 在**运行时**从 `assets/pool/<pack>/` 取图，
按 `cli/lib/pool.mjs` 的「一条素材间隔 ≥10 集」纪律，要求 **每 pack ≥60 条**。

因此：

- **「入库了还没被用过」是预期状态，不是浪费。** 池子就是给未来十几集备的料，
  靠数量保证不撞图。任何「按引用率/从未引用清理 L1」的做法都会破坏选图纪律，禁止。
- **已用素材不移出池（2026-11-04 决定）**：入池后不因「已被某集用过」而回收；
  同一条素材的复用间隔由 `素材台账.md` 的「入库集」列保证（≥10 集）。
  `scripts/prune_pool.py` 保留为**可选工具，默认不运行**；确需腾空间时须显式授权。
- 质量门槛在**入池时**把关（`example_pack/_meta/筛选报告.csv` 记录糊/过暗/重复/同源淘汰），
  不是事后按分辨率扫一遍删。竖屏成片的原生尺寸是 1080×1440，短边 1080 合格。
- `*_sheet.png` 是**入库的审阅资产**，不是素材：由 `fetch_*.py` 生成、`.gitignore`
  特意反选保留，但 `poolFiles(kind='image')` 用 `/_sheet\.png$/i` 排除，不参与选图、
  不要求 `POOL.md` 台账行。`_meta/preview*.jpg` 同类（本地审阅用，不入 git）。
- `_meta/` 只放派生索引与筛选留档（`manifest.csv` / `筛选报告.csv`），不放素材。

**L1 的单一真相源 = 实际存在的文件 + `POOL.md` 台账行，二者必须一一对应。**
各 pack 的状态（在用 / 备用 / 空 / 特殊资产）与母题定位见 `assets/pool/README.md`
（由 `tests/test_doc_sync.py::TestPoolRegistry` 守完整性，新增 pack 必须登记）。

| 文件 | 角色 | 是否真相源 |
|---|---|---|
| `POOL.md` | 池内清单，`listPool()` 取用时整行抄进全局台账 | ✅ 是（账本） |
| `COLOR.json` | 色域缓存（`measureColor` 派生） | ❌ 可重建 |
| `PEOPLE.json` | 人物标注 | ❌ 可重建（人工标注值需保留） |
| `_meta/manifest.csv` | 抓取批次元数据 | ❌ 由 POOL.md + 抓取记录派生 |
| `_meta/筛选报告.csv` | 入池质量淘汰记录 | 归档，不参与取用 |

派生索引一律由 `scripts/rebuild_pool_index.py` 从「实际文件 + POOL.md」重建，
不再手工编辑。不变式：`COLOR.json` / `PEOPLE.json` 必须与账本同集合；
`manifest.csv` 是抓取批次记录，**允许只覆盖部分文件**（当前 example_pack 覆盖 278/301，
缺的 23 个 quark 批次不在该表里），只要求无幽灵行。由 `test_doc_sync.py`
的一致性测试钉住。

### L2 —— 分集工程
- `visual/images/` **只持有引用**：当前进片图软链指向 L1，不复制原件
  （`episode_cleanup.py --apply --link`，2026-11-04 已对 30 个文件生效）。
- `visual/materials.json` 记「本集选了谁」（`status: selected`），是 L2 的选图真相。
- `renders/<集>.mp4` 是母片；`renders/preview.mp4` 是指向母片的软链
  （`--relink`，零副作用，`glm check` 与封面绑定都不失效）。
- `review/`、`.cache/assemble/` 是过程产物，按 `production-runbook.md §15` 的
  T1/T2/T2.5/T3 分档处置；`review/replaced-redo-*` 的历史副本已迁 `.archive/`
  （2026-11-04，ep044/ep045 共 102M，原位置与取回方式见 `.archive/README.md`）。

### L3 —— 归档与研究
只读，不参与生产，不进 git。清理由人按时间整体决定，脚本的 T4「只报告，从不删」。

2026-11-04 的归档处置（详见 `.archive/README.md`）：
- `audio-story-video-wizard/review/` 的实验媒体 538M、`episodes/ep041/hyperframes-exp/{media,out}` 325M、
  `episodes/ep044|045/review/replaced-redo-*` 的 102M 重复副本 —— **已清空**（C 方案）。
  可在需要时重建：实验源候选按 LEDGER 的源 ID 重下、alpha/抽帧按 README 重算、
  hyperframes 成片与字体在 git 历史、替换图在 `assets/pool` 有原件。
- 仅保留 `ep044|045` 的 **16 张唯一替换图 4.7M**（`.archive/replaced-redo-unique-20261104/`）
  与 10-26 的旧项；`.archive/` 现约 5M。

## 两个全局台账不要混

| 文件 | 层 | 职责 | 写入方式 |
|---|---|---|---|
| `assets/pool/<pack>/POOL.md` | L1 | 池内清单，`glm pool` 选图 | 入池/重建时整表维护 |
| `references/素材台账.md` | L0→L2 交界 | **跨集查重**的唯一真相源，记录「哪条素材给过哪集」 | `open(path,"a")` 追加，**表格必须在文件末尾** |

`glm pool` 取用一条池内素材时，把 `POOL.md` 的整行抄进 `素材台账.md`。
**`素材台账.md` 不因文件被删而删行** —— 它是历史归档，幽灵行比丢失记录好。

## 处置流程（以后照这个走）

1. 盘点先问「这是哪一层」，不要先问「占多少 MB」。
2. L1 只做：入池质量门槛、账实对齐（重建派生索引）。**不做**按引用率删备料，
   **不做**已用回收（`prune_pool.py` 默认不运行）。
3. L2 只做：软链化、过程垃圾分档清理、历史副本迁 L3。
4. L3 只做：整体归档/整体清空，不逐文件挑。
5. 任何删除走 `~/.Trash/glm-*` 废纸篓并保留相对路径（与 `episode_cleanup.py` 同纪律）。

## 落地位置（五同步）

- 本文件 `references/storage-layers.md`
- 重建脚本 `scripts/rebuild_pool_index.py`
- 一致性测试 `tests/test_doc_sync.py::TestPoolIndexContract`
- `SKILL.md`（项目产物节）与 `references/production-runbook.md §15` 互相引用
- `episode_cleanup.py` 的 `link_candidates` / `prune_pool.py` 保持不变，作为本契约的执行端
