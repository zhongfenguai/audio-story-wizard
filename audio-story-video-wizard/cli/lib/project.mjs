/**
 * 项目定位、episode.yaml 读写、预算推导、以及状态机的唯一入口。
 *
 * 纪律:PROJECT_STATE.json **只由 scripts/project_state.py 写**(它是单一事实源,
 * 也负责强制执行硬门控)。本模块只负责调用它,不自己改 JSON。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml, stringifyYaml } from './yaml.mjs';

export const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STATE_SCRIPT = path.join(SKILL_ROOT, 'scripts', 'project_state.py');
export const PYTHON = process.env.PYTHON || 'python3';

/**
 * edge-tts 的解释器 —— 与 PYTHON 分开,因为两者装的包不同。
 *
 * 踩坑(2026-10-01 实测):PATH 上的 python3 是**基础解释器,没有 edge_tts**,
 * 直接 run('python3', ['-m','edge_tts']) 会报 "No module named edge_tts";
 * 而 edge-tts 实际装在隔离 venv(envs/default)里。
 * 探测顺序:环境变量 TTS_PYTHON → 隔离 venv → 系统 python3 → PATH。
 */
const _ttsPython = new Map();
export function ttsPython(moduleName = '') {
  if (_ttsPython.has(moduleName)) return _ttsPython.get(moduleName);
  const home = process.env.HOME || '';
  const candidates = [
    process.env.TTS_PYTHON,
    home && path.join(home, '.workbuddy/binaries/python/envs/default/bin/python'),
    PYTHON,
    '/usr/bin/python3',
    'python3',
  ].filter(Boolean);
  for (const p of candidates) {
    if (p.includes('/') && !fs.existsSync(p)) continue;
    if (run(p, ['-c', moduleName ? `import ${moduleName}` : 'import sys']).ok) {
      _ttsPython.set(moduleName, p);
      return p;
    }
  }
  throw new Error(
    `找不到可用的 Python${moduleName ? `(需要 ${moduleName})` : ''}。\n` +
    '  用环境变量 TTS_PYTHON 指向满足所选引擎依赖的解释器。'
  );
}

export const EPISODE_FILE = 'episode.yaml';
export const STATE_FILE = 'PROJECT_STATE.json';

/**
 * 🔴 账号级色域基线（2026-10-09 用户拍板「以后账号都按青绿的海做」）。
 *
 * 为什么是常量而不是散文：三条实测教训说明"色域"靠人眼守不住 ——
 *   ep003~ep009 素材色相散到 σ 86°（茶园绿/麦田金/城市夜蓝全混在一起）；
 *   对标账号B读书 33 条全是高原草甸绿（σ 13°），它的号就是被这一个色认出来的。
 * 基线 = **色相窗口 + 明度下限 + 饱和区间**，由 `assets.mjs::auditColorPalette` 在
 * `glm check` 里逐段素材判（ep ≥ epoch_ep 阻塞，老集只提醒 —— 与台账 LEDGER_EPOCH_EP 同一口径）。
 *
 * ⚠️ 三个值都是**实测**定的（benchmarks/sea-look-2026-10-09）：
 *   - hue 150~190°：青绿 = 绿(120)与蓝(240)的交集，海/湖/林/雾共用一个窗口；
 *     纯绿(100~130)海会发绿，纯青蓝(190~230)丢掉治愈的暖。
 *   - min_value 0.30：实测 ep010 成片明度中位 0.196，比对标号②(0.24)还暗 —— 暗到网格里认不出。
 *   - value_floor 0.08：**暗帧必须剔除**，近黑像素的色相是随机数（实测 11722 雨窗夜
 *     不剔除时 hue 在 26°~295° 之间乱跳）。
 *   - grade 只做微调不做转换（见 media.mjs::gradeChain 的 film-faded-teal 注释）：
 *     加法注入在近灰素材上会盖戳 —— **主杠杆是选材，判据拦在素材层，不靠调色硬拗**。
 */
export const COLOR_BASELINE = {
  hue: [150, 190],        // 色相窗口(HSV，°)
  min_value: 0.30,        // 明度下限(0~1) —— 低于此整体发黑
  sat: [0.10, 0.60],      // 饱和区间 —— 下限排除近灰，上限排除荧光
  value_floor: 0.08,      // 参与统计的像素明度下限(暗帧剔除)
  min_sat_for_hue: 0.10,  // 参与色相统计的像素饱和下限(近灰像素色相无意义)
  max_spread: 25,         // 本集各素材色相最大允许跨度(°) —— 超 = 一集里混了两个场
  epoch_ep: 11,           // 基线生效集数：ep ≥ 11 阻塞，ep < 11 是存量(已出片不回改)只提醒
};

/**
 * 母题包 —— style-pack **第 2 层**（一集锁一个包、逐集轮换；只管"拍什么"，不管色温）。
 *
 * 为什么要进代码（2026-10-09）：这层原本**只有文档**，代码里对它的引用全是注释。
 * 后果是两个问题机器答不了：① 本集到底按哪个包选的片（FEEDBACK 想按包看效果没数据）；
 * ② 选片口径与账号色域基线冲突时（土黄/青蓝根本进不了 150~190° 窗口）没人在出片前提醒。
 * 现在 `episode.yaml` 写 `visual.motif_pack`，`glm check` 逐条判（口径唯一出处 = 本常量）。
 *
 * 🔴 **2026-10-09 改口径：账号身份是"色域窗口 + 治愈感"，不是"海"这个题材。**
 *   原来以 sea 为唯一基线、其余包分等级，是**把约束的一个实例当成了约束本身**。
 *   现在改成**同级并列**：海/水/雾/竹/草/林/茶 都是"青绿·治愈"的合法母题，
 *   色相窗口由第 1 层 1b（COLOR_BASELINE）统一把守，第 2 层只回答"这一集拍什么"。
 *   **一集锁一个包、逐集轮换** —— 既保住"一集一个视觉主题"，又靠包的数量解决跨集同质化
 *   （单靠 sea 会 2~3 集就撞车：搜索词只回 top 12，重查同一批词必然捞回同一批 id）。
 *   实测出料率见 references/style-pack.md 第 2 层。
 *
 * status 四档（`glm check` ⑤c 只对后两档发声）：
 *   baseline    在账号色域基线上的包（新集默认 sea）
 *   compatible  能进窗口但要看条件（挑逆光/雾/青绿期）
 *   off-baseline 一般进不了窗口，要显式拉明度/收色相才可用
 *   retired     与账号基线冲突，新集别用
 */
export const MOTIF_PACKS = {
  // —— 青绿·治愈包（同级；一集锁一个，逐集轮换）
  sea: { label: '海·水（海面/滩涂/船/灯塔）', status: 'baseline' },
  river: { label: '江·河·溪（江水/竹筏/林间溪口/晨雾山）', status: 'baseline' },
  water: { label: '水·冰（水纹/焦散/瀑溪石/冰）', status: 'baseline' },
  mist: { label: '雾·雨·露（晨雾/雨叶/露珠）', status: 'baseline' },
  bamboo: { label: '竹·叶（竹林/叶脉/苔石）', status: 'baseline' },
  meadow: { label: '草·丘·谷（草甸/丘陵/谷雾）', status: 'baseline' },
  forest: { label: '林·树冠（林间透光/松林雾）', status: 'compatible' },
  tea: { label: '茶园·青苗（茶园丘陵/青苗水田，只取青绿期）', status: 'compatible' },
  // —— 出局（色域基线下）
  urban: { label: '城市·世情（实测青蓝 210~235°，窗口外）', status: 'off-baseline' },
  rural: { label: '乡土·苦难（土黄/灰绿，进不了青绿窗口）', status: 'retired' },
};

/** 本范式的默认生产参数。所有字段都能在 episode.yaml 里覆盖。 */
export const EPISODE_DEFAULTS = {
  format: 'tuodu',
  duration_s: 54,
  // 🔴 2026-10-08 校准:旧值 300 是**对标**的语速,不是我们的 —— 拿它当默认会让字数预算虚高 20%
  //    (54s × 300/60 = 270 字,而实际只能念 223 字),稿子写完必然超长。
  //    我们实测:ep007 254 / ep008 241 / ep009 297(中位 254)→ 默认取 248。
  //    对标实测 305~369(中位 336)—— 差距是真的,由 text.mjs 的 BENCHMARK_WPM 提示,不在这里拦。
  wpm: 248,
  beats: 6,
  // 🔴 稿子 2.0 = 产线默认(2026-10-11 用户拍板「后续所有的稿子都走这个」)。
  //    规则全文见 assets/writer-rules.md §〇:三段骨架 + 槽位装配(认知槽 ≥1 = error),
  //    判据在 cli/lib/text.mjs(认知槽 error / 落点型声明·唯一·三集轮换 / 槽数 4~7)。
  //    template 只决定 `glm script` 出哪个槽位骨架:six-beat 叙事小说 / testimony 证词型 /
  //    object-chain 物串型(散文集)。判据与 template 无关,framework 一到 2 就全开。
  //    老六拍集回退:本集 yaml 显式写 `script: { framework: 1 }` —— 2.0 判据零介入。
  //    enforce_budget 曾经只在模板里有 —— 进 DEFAULTS 的理由同 visual.hook_text(见下)。
  script: { framework: 2, template: 'six-beat', enforce_budget: true },
  voice: {
    name: 'zh-CN-XiaoxiaoNeural', rate: '+4%',
    engine: 'voicestudio',
    profile_id: 'a7d55d25',
    // 生产入口统一语义单元，旧 group、sentence 配置也进入同一计划。
    mode: 'semantic',
    clause_gap: 0.30,
    speed: 0.9,
    guidance: 2.0,
    seed: 3,
    num_step: 32,
    gap: 0.18,
    tone: 'radio',
    // 只规整单元内部停顿；语义间隔在规整和变速完成后插入。
    pause_threshold: 0.5,
    pause_target: 0.30,
    pace: 0.85,
    sentence_overrides: [],
    pronunciation_overrides: [],
    unit_overrides: [],
    // 句末间隔取 max(min_sentence_gap, gap + group_gap_pad)，显式留白覆盖它。
    group_gap_pad: 0.34,
    min_sentence_gap: 0.45,
    // 原始组诊断参数，不参与生产朗读单元的切分。
    max_per_group: 3,
    isolate_quotes: true,
  },
  visual: {
    // 🔴 账号级色域基线(2026-10-09 用户拍板):新集默认就走青绿。窗口/阈值见 COLOR_BASELINE。
    //    老集(ep001~010)都在自己的 yaml 里显式写了 grade,expandSkin 的合并规则是
    //    「本集显式写 > 预设」,所以改这个默认**不影响任何已出片的集**。
    skin: 'faded-film-teal',      // 全账号统一的"后期皮肤"(见 SKIN_PRESETS 与 references/style-pack.md)
    // 母题包 = style-pack 第 2 层「这一集拍什么」（一集锁一个、逐集轮换）。
    // 新集默认 sea（实测最稳的包）；包之间同级，色相统一由 COLOR_BASELINE 把守。
    motif_pack: 'sea',
    min_clip_duration_s: 0,      // 0 不额外限制；可按正文分段配额筛掉短料。
    size: '864x1152',            // 生成尺寸:直接就是 3:4,与内容区同比,不裁切浪费
    canvas: '720x1280',          // 成片画布:9:16
    content_ratio: '3:4',        // 画面内容比例 —— 上下留黑边(对标实测 5/5)
    motion: 'kenburns',
    zoom: [1.05, 1.12],
    // 正文相邻段/相邻图的交叉溶解。**框架默认 = 全账号在用的值 1.2**。
    //    沿革（2026-10-09 实测，别再翻错）：ep001/002 没写（吃代码兜底 0.8）、ep003/004 显式 0.8
    //    → ep005 起**抬到 1.2** 并一路沿用（ep005~ep010 六集全部显式写 1.2）。
    //    抬它的原始理由是"拼段后只剩 1 个边界、给足过渡"，那个前提随 body_groups 变过，
    //    但**用户的固定反馈是"转场跳得太快"** → 默认站慢的一侧（1.2），不往 0.8 退。
    //    ⚠️ 「0.8 才是现役值」是 2026-10-09 我误判过一版的说法（BSD grep 的 `\s` 不生效，把
    //      "写了 1.2"误读成"没写"），当天已更正 —— 详见 references/production-runbook.md §6。
    dissolve_s: 1.2,
    // 🔴 开场→正文的过渡(2026-10-09,用户:"快闪结束后 **转场画面跳得太快**")。
    //    **框架默认 1.0** —— 全片其余接缝都是 dissolve_s 溶解,只有这一处原来是 concat 硬切。
    //    写 0 = 显式退回硬切。实现见 cli/lib/commands.mjs:开场末帧多冻 X+0.5s 由 xfade 吃掉,
    //    **总时长不变**(A/V 不脱钩),所以字幕/音频时间轴一个数都不用改。
    //    ⚠️ 这个键**必须有框架默认**:只写在某一集 episode.yaml 里 = 只有那一集有过渡,新集照样硬切。
    //      ep010 正是踩在这里 —— 键从没进过 EPISODE_DEFAULTS,只有它自己 yaml 手写了一份。
    intro_dissolve_s: 1.0,
    // 开场四段(2026-10-04 重构为**旁白驱动**;对标「对标账号D」逐帧)。顺序硬约束:
    //   铺垫(旁白先说话,画面缓推) → 栏目语(大字「今天分享的是」) → 书名开窗 → 书封快闪(末尾含黑场)
    // 全部从正文时长里扣,不增加总片长;老集旁白里没有栏目语时自动退回旧形态。
    montage_s: 'auto',           // 开场总长:'auto' = 由旁白时间轴算(铺垫+栏目语+书名+快闪);也可写死秒数
    intro_hook_s: 1.0,           // 铺垫段兜底时长 —— 只在旁白里找不到栏目语时用
    intro_lead_s: 0,             // 铺垫段时长;0 = 自动锚定旁白里"今天分享的是"那句的起始时刻
    intro_slogan: '今天分享的是', // 栏目固定语(对标 0~1s 的顶部大字),改词组可换栏目名
    intro_slogan_s: 'auto',      // 用旁白实测时长，快闪从栏目语结束后开始。
    // 🔴 **书名大字开窗默认关闭 = 0**(2026-10-11 定案)。它是「纯黑打底 + 素材只叠进书名
    //    笔画里」(commands.mjs 的 [1:v]alphamerge → base 是 color=black),整段 1.6s
    //    平均亮度只有 3~6/255 —— 观感就是"黑屏上一点暗字",而书名前有快闪、后有识别段
    //    角标,已经报过两遍,**重复**。
    //    ⚠️ 这个"关掉"的决定 2026-10-04 就做过了,但**只写在每一集的 yaml 里**(ep005~ep016
    //    连续 12 集 `intro_word_s: 0`,注释写着"与快闪 + 场景卡角标重复说书名"),
    //    **没改进默认值** ⇒ `glm init` 生成 ep017/018/019 时按这份默认把 1.6 写了回去
    //    ⇒ 三集静默复活了这段黑屏。**同 engine / hook_text / audio 整块一个病**。
    //    ⇒ 教训:集级的"关掉"必须**同时**改进默认值,否则下一个 init 就把它复活。
    //    想要这一段:本集显式写 `intro_word_s: 1.6`(并挑一张**亮**的打底素材 —— 深色素材
    //    字内画面发黑,"字内透画面"会看不见,见 commands.mjs 里 intro_img 的注释)。
    intro_word_s: 0,
    // 🔴🔴 **渲染关键键必须住在 Default 里**(2026-10-11 补,ep017/018/019 三集踩坑)。
    //    `commands.mjs` 画铺垫段白字读的就是 `visual.hook_text`;这个键此前**只写在
    //    assets/episode-template.yaml** —— 而那份文件**代码从不读**(只在 saveEpisode 的表头注释里被提到)。
    //    `glm init` 写 yaml 的来源是 `defaultEpisode()` → `EPISODE_DEFAULTS`,这里没有这个键
    //    ⇒ 新集 yaml 里 `hook_text` 缺席 ⇒ 读出来是 undefined ⇒ **白字整段一个都不画**,
    //    且**机器不报错**(glm check 只校验 hook_hold_s 与首句时长的关系,从不校验 hook_text 在场)。
    //    实测:ep016(手抄了 hook_text)开场 0.8~1.4s 白字正常;ep017/018/019 同位置**全空**。
    //    与 `voice.engine` 是同一种病:键不在 DEFAULTS = glm init 悄悄丢 = 功能静默消失。
    //    空数组 = 由 commands.mjs::hookTextOf 从旁白首句自动推导(画面字永远 = 旁白字,不可能说 A 写 B)。
    hook_text: [],
    // 白字限时。null = **自动**(取旁白第一句的实测时长,跑完 glm voice 就有了);写数字才覆盖。
    // 别再写死 2.6 —— 第一句变长/变短后会"字比声音早消失"(glm check 会报)。
    hook_hold_s: null,
    flash_slot_s: 0.22,          // 书封每刀停留 —— 对标原值 0.13s,但 9 本连切实测 8.4~9.8s 内 11 个硬切点
                                  // (用户判"闪屏")。0.22s 配下面 0.11s 溶解,快闪总长仍是 1.18s
    flash_xfade_s: 0.11,         // 快闪相邻两本的交叉溶解 —— 2026-10-04 22:35 新增。
                                  // 原来 9 本是 concat 硬切,底色一白一黑地跳;溶解后跳变被抹平。
                                  // **别低于 0.09s**:20fps 下 0.06s 只 1 帧,等于没加(实测硬切反涨 11→15)
    flash_black_s: 0,            // 快闪末尾黑场。**默认 0** —— 全片 0.05s 扫描:对标快闪段 2.9~4.25s
                                  // 全程无黑场,全片仅 0.10~0.15s / 40.65~40.75s 两处各 1~2 帧。
                                  // 旧值 0.12 实测亮度 0.0(diff 137),是全片最刺眼的一帧
    flash_hold_s: 1.3,           // 末张之后的「本集书场景卡」时长(对标 4.2~5.5s);不是末张书封定格
    // 🔴 与 skin 配套的默认 grade。所有已出片的老集都在自己 yaml 里显式写了 grade,
    //    所以改这个默认只影响"既没写 skin 也没写 grade"的新集 —— 老集 0 风险。
    grade: 'film-faded-teal',    // 褪色胶片 + 青绿微调(色相收敛;黑位/对比/饱和与 film-faded 一致)
    particles: true,
    grain: 3,                    // 颗粒强度(ffmpeg noise alls);对标实测 ~102~114,旧值 6 粗了 30%
    vignette: 'PI/9',            // 暗角角度,false 关掉;对标实测角落≈中心,无重暗角
    intro_cover: true,           // 快闪里插书籍封面板(代码排版,不生图)
  },
  audio: {
    target_lufs: -14,
    // 🔴 片尾**纯静音窗**(**框架默认 0 = 不留**)。原委更正(2026-10-09 当天):
    //    用户提的「③ 片尾约 2s 静止无声」是**问题报告** —— 与 ①②④「切太快/音效/字幕早」
    //    并列的四条反馈,**不是需求**。当时被误读成"用户要求"并固化成 2.0,
    //    用户当场否掉:「要这个干嘛？肯定不要啊」。
    //    所以默认回到 **0**:BGM 淡出**铺满**留白段,末尾不出现"死寂的 2 秒"。
    //    旋钮保留(声明式):>0 时由它反推 BGM 淡出收尾点(硬约束 `≤ tail_s − 0.3`);
    //    `glm check` 也只在 `> 0.3` 时才验末 N 秒全频段电平(>-50dBFS 告警)。
    tail_silence_s: 0,
    // 🔴 片尾留白总长(旁白落完 → 片尾)。**此前只在模板里有**,代码读的是硬编码 `?? 1.5` ——
    //    `glm init` 出来的 yaml 没有这个键 ⇒ 新集只留 1.5s,而模板/现役集都是 3.2s
    //    (收尾淡出铺不满、末尾发紧)。同 hook_text:文档写了、DEFAULTS 没有 = init 悄悄丢。
    tail_s: 3.2,
    sfx: {                       // 开场音效;裸文件名解析到技能 assets/sfx(授权见该目录 LICENSE.md)
      intro: 'cinematic-trailer-riser-790.mp3',
      // ⚠️ 2026-10-11 对齐实践:ep006 起**每一集**都是 movie-projector-1441,
      //    而这里一直写着 page-turn-single-1104 —— init 出来的新集会拿错音效。
      cover: 'movie-projector-1441.mp3',
      // 放映机床、逐本快门、书封落定声必须一起在。缺 cover_volume 时床声按 volume×0.7，
      // 缺 tick/card 时对应声部直接不生成（ep024 快闪因此少了 9 枪和落定声）。
      cover_volume: 1.3,
      tick: 'camera-click-1434.mp3',
      tick_volume: 2.0,
      card: 'page-turn-single-1104.mp3',
      volume: 0.7,
    },
    bgm: {                       // 垫底乐,全程铺 + 尾部淡出
      // 🔴 2026-10-06 修正:垫底目标 -19 dB(对标 5 条句间 p20 实测,归一到 -14 LUFS 后),
      // 旧值 0.23 对应的是错误的 -27 dB 目标,实际低了 8 dB。
      // 折算基准 = 曲子**前 60s** 的 RMS(22 号是 -17.4,全片 -14.7,差 2.7dB —— 别用全片)。
      // ⚠️ 2026-10-11:上面两条是**钢琴曲**(piano-reflections-22)的口径。用户 2026-10-06 已把
      //   默认曲子定稿成乡村木吉他 `old-old-love-1038`(模板里写着"以后默认都用它"),
      //   但这里的 track/volume 一直没跟 —— init 出来的新集会拿错曲子。已对齐。
      track: 'old-old-love-1038.mp3',
      // ⚠️ 2026-10-11 对齐实践:ep006 起 14 集里 **13 集写 1.0**(只有 ep007 那次听感的 0.7),
      //    而这里一直写着 0.7 —— init 出来的新集会比现役集轻 3dB。按"实践在前"改齐 1.0。
      //    验算:换新曲时 volume = 10^((-24 − 前60sRMS)/20);本曲前 60s 已预增益到 -24 ⇒ 1.0,
      //    实测垫底 ≈ -24.5dB(`glm check` 的「句间垫乐体检」会报这个数)。0.7 是更早那支曲子的值。
      volume: 1.0,
      // 结尾留白段「去人声」:该曲整首带人声哼唱,旁白一停就独奏露出来(用户听到的结尾"呵呵")。
      // 三项此前只在模板里 ⇒ init 出来的新集**不会去人声**。原理与三条错路见 runbook §6。
      tail_devoice: [300, 3000],
      tail_devoice_xf: 0.5,
      tail_fade_lead: 0.0,       // 0 = 旁白一落完就退;提前退会"退完仍剩静音"
      tail_fade_dur: 3.0,        // 铺满 tail_s(3.2s) 略留缓冲
    },
  },
  subtitle: { bilingual: true, max_chars: 12, max_lines: 2 },
  publish: {
    // 复盘判据口径由此决定(lib/metric-profiles.mjs)。留空 = 按抖音,但会告警。
    platform: 'douyin',
    // 🔴 标签三槽框架(2026-10-10 立,替代"每集手抄整串"——那是 ep010「键只在自己 yaml 里」同款病灶):
    //   槽A 归类大词  tags_classify —— 账号固定,不逐集动;
    //   槽B 情绪实验  tags_exp      —— 逐集可换可空(设 [] 即关);一次只动一个变量,判读 = 7 天藏/赞比;
    //   槽C 搜索入口(作者+书名)不落在这里 —— buildTags() 从 episode.book **自动带出**,
    //       手抄漏书名 = ep010 的老病(书名只进描述,搜索入口断)。
    //   ⚠️ tags_exp 只放平台联想能命中的词(发布链路 = 两字前缀→联想点选,三档不中落纯文本 = 白挂)。
    //   老格式兼容:yaml 里手写整串 `tags:` 仍原样尊重(buildTags 不重排),`glm check` 会照常判书名。
    tags_classify: ['好书分享', '情感共鸣'],
    tags_exp: ['治愈'],           // 2026-10-10 起的实验值;ep012 首试
    window: '12:00-14:30',
  },
  tools: { bench_root: '' },
};

/**
 * 标签三槽 → 最终发布标签(2026-10-10 框架,槽位说明见 EPISODE_DEFAULTS.publish)。
 * 单一口径:`glm check` 判据、SCRIPT.md 模板、交付说明、发布命令示例全部经此函数,
 * 不许任何一处再手拼标签串。
 * 兼容:yaml 里手写整串 `publish.tags`(老格式/想完全自控)→ 原样返回不重排。
 */
export function buildTags(episode) {
  const p = episode?.publish || {};
  if (Array.isArray(p.tags) && p.tags.length > 0) return [...new Set(p.tags)];
  const classify = p.tags_classify ?? EPISODE_DEFAULTS.publish.tags_classify;
  const exp = p.tags_exp ?? EPISODE_DEFAULTS.publish.tags_exp;
  const book = episode?.book || {};
  return [...new Set(
    [...(classify || []), ...(exp || []), book.author, book.name].filter(Boolean),
  )];
}

/**
 * 文笔目标 —— 来自 5 条对标逐字稿实测(剔除开场快闪段)。
 * 单位是"字幕行"(观众实际看到的一行),不是句子。
 */
export const PROSE_TARGETS = {
  // 相邻行长度接近的比例:节奏整齐度的代理指标。对标中位 60.5%
  balance_rate: [0.45, 0.75],
  // 你 + 我 的人称密度:对标 5 条区间 19.0~96.6、中位 23.6,判据取**区间下限**而不是中位
  //(拿中位当及格线是错的:那样对标自己一半的作品都会不及格)
  person_per_k: [19, 97],   // 下限 19 = 对标区间最小值
  // 数字密度(含中文数字),对标中位 26.6
  digit_per_k: [17, 47],    // 下限 17 = 对标区间最小值
};

/** 对标实测得到的已验证区间 —— 超出去要明说代价,不是硬拦。 */
export const MEASURED_BAND = {
  duration_s: [50, 54],       // 对标正文段 50.7~53.9
  // 两个对标、两种语速档,落在任一档即可(见 SKILL.md「两个对标,两种语速档,别混用」)
  wpm_bands: [
    { name: '电台播音档', lo: 240, hi: 285 },   // 「对标账号E」书评 251 · ep003 实测 269
    { name: '解说档', lo: 286, hi: 330 },       // 拓读ToDo 中位 300(293~328)
  ],
  wpm: [240, 330],
  chars: [213, 290],          // 213~247 为电台档反推,254~290 为解说档实测
  beats: [5, 6],
  images: [4, 4],             // 对标正文实测 4 张轮播图(不是一图一拍)
};

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    cwd: options.cwd,
    env: { ...process.env, ...(options.env || {}) },
    timeout: options.timeout,
    stdio: options.liveOutput ? ['ignore', 'inherit', 'pipe'] : undefined,
  });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    error: result.error ? result.error.message : null,
  };
}

/** 从 cwd 向上找带 PROJECT_STATE.json 的目录。 */
export function findProjectRoot(startDir = process.cwd()) {
  let dir = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, STATE_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function statePath(root) {
  return path.join(root, STATE_FILE);
}

export function readState(root) {
  const file = statePath(root);
  if (!fs.existsSync(file)) throw new Error(`找不到 ${STATE_FILE}(在 ${root})`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 每阶段只认最后一次状态；返工后历史确认不再有效。 */
export function confirmedStages(state) {
  const latest = new Map((state.stage_history || []).map((entry) => [entry.stage, entry.status]));
  if (state.stage_status === '需要返工') latest.set(state.current_stage, '需要返工');
  return new Set([...latest].filter(([, status]) => ['已确认', '已跳过'].includes(status)).map(([stage]) => stage));
}

/** 调用状态机脚本。所有写状态的动作都必须走这里。 */
export function stateCommand(args, options = {}) {
  const result = run(PYTHON, [STATE_SCRIPT, ...args], options);
  return result;
}

export function stageTable() {
  const result = stateCommand(['stages']);
  if (!result.ok) throw new Error(`读阶段表失败: ${result.stderr || result.error}`);
  return JSON.parse(result.stdout);
}

export function episodePath(root) {
  return path.join(root, EPISODE_FILE);
}

export function defaultEpisode(name, title) {
  return {
    episode: name,
    title: title || '',
    format: EPISODE_DEFAULTS.format,
    duration_s: EPISODE_DEFAULTS.duration_s,
    wpm: EPISODE_DEFAULTS.wpm,
    beats: EPISODE_DEFAULTS.beats,
    book: { name: '', author: '' },
    script: { ...EPISODE_DEFAULTS.script },
    voice: { ...EPISODE_DEFAULTS.voice, sentence_overrides: [], pronunciation_overrides: [], unit_overrides: [] },
    visual: { skin: EPISODE_DEFAULTS.visual.skin, ...EPISODE_DEFAULTS.visual, zoom: [...EPISODE_DEFAULTS.visual.zoom] },
    // 🔴 `audio` 块此前**整个不在 defaultEpisode 里** —— `glm init` 出来的 yaml 没有 audio:,
    //    ⇒ 垫底乐(audio.bgm)/ 开场音效(audio.sfx)/ 片尾留白(audio.tail_s)全部静默失效
    //    (代码 `episode.audio?.bgm || {}` → 空 → 本片没有垫底乐,且不报错),
    //    只能靠人从 assets/episode-template.yaml 手抄回来 —— 手抄就是漏键的源头
    //    (voice.engine 漏过、visual.hook_text 漏过)。这里一次性补全,消掉"手抄"这道工序。
    audio: JSON.parse(JSON.stringify(EPISODE_DEFAULTS.audio)),
    subtitle: { ...EPISODE_DEFAULTS.subtitle },
    publish: {
      platform: EPISODE_DEFAULTS.publish.platform,
      tags_classify: [...EPISODE_DEFAULTS.publish.tags_classify],
      tags_exp: [...EPISODE_DEFAULTS.publish.tags_exp],
      window: EPISODE_DEFAULTS.publish.window,
    },
    tools: { bench_root: EPISODE_DEFAULTS.tools.bench_root },
  };
}

export function loadEpisode(root) {
  const file = episodePath(root);
  if (!fs.existsSync(file)) return null;
  const ep = parseYaml(fs.readFileSync(file, 'utf8'));
  return expandSkin(ep);
}

/**
 * 全账号统一的"后期皮肤"。素材是各处抓的免费横屏视频，**统一观感靠这层，不靠运气挑素材**
 * (2026-10-08 定的口径，详见 references/style-pack.md)。
 *
 * 合并顺序：预设在下、本集 `visual.*` 在上 —— 本集显式写的值仍然赢，
 * 所以给老集数加 `skin:` 不会悄悄改掉它们已经发布过的画面。
 * 新集只写 `skin: faded-film-teal`（账号基线，`defaultEpisode` 会自动带上）就拿到全套，不用逐集手抄六项。
 *
 * ⚠️ 下面各预设里的 `dissolve_s` **不是权威值** —— 权威是 `EPISODE_DEFAULTS.visual.dissolve_s`（1.2），
 *    预设这一项会被它盖住。列在这里只为"七项齐全"，别拿它当"这套皮肤用几秒溶解"的依据
 *    （2026-10-09 我正是拿预设里的旧值 0.8 当成了"现役值"，判错一次）。
 */
export const SKIN_PRESETS = {
  'faded-film': {
    grade: 'film-faded', particles: true, grain: 3, vignette: 'PI/9',
    dissolve_s: 1.2, zoom: [1.05, 1.12], motion: 'kenburns',
  },
  // 城市/世情题材（《围城》那类雨夜街景）：饱和再压一档、亮部收一点，让字幕成为画面最亮元素
  'faded-film-dark': {
    grade: 'film-faded-dark', particles: true, grain: 3, vignette: 'PI/9',
    dissolve_s: 1.0, zoom: [1.05, 1.10], motion: 'kenburns',
  },
  // 🔴 账号基线皮肤(2026-10-09 用户拍板「以后账号都按青绿的海做」):EPISODE_DEFAULTS.visual.skin 指它。
  //    与 faded-film 的差别**只有色相**(grade 换成 film-faded-teal),质感七项完全一致 ——
  //    这样换皮肤不会顺手动到节奏/运动那些与色无关的参数。
  'faded-film-teal': {
    grade: 'film-faded-teal', particles: true, grain: 3, vignette: 'PI/9',
    dissolve_s: 1.2, zoom: [1.05, 1.12], motion: 'kenburns',
  },
};

export function expandSkin(episode) {
  const name = episode?.visual?.skin;
  if (!name) return episode;
  const preset = SKIN_PRESETS[name];
  if (!preset) {
    throw new Error(`visual.skin="${name}" 没有这个皮肤预设（可选：${Object.keys(SKIN_PRESETS).join(' / ')}）`);
  }
  episode.visual = { ...preset, ...episode.visual };
  return episode;
}

export function saveEpisode(root, episode) {
  const header = [
    '# 本集生产参数 —— glm 的所有命令都从这里读参数,不要散在对话里。',
    '# 完整字段说明见 assets/episode-template.yaml。',
    '',
  ].join('\n');
  fs.writeFileSync(episodePath(root), header + stringifyYaml(episode) + '\n', 'utf8');
}

/** 由 duration_s / wpm / beats 推导字数与节奏预算。 */
export function deriveBudget(episode) {
  const duration = Number(episode?.duration_s ?? EPISODE_DEFAULTS.duration_s);
  const wpm = Number(episode?.wpm ?? EPISODE_DEFAULTS.wpm);
  const beats = Number(episode?.beats ?? EPISODE_DEFAULTS.beats);
  const chars = Math.round((duration / 60) * wpm);
  // 图片张数默认跟节拍走,但允许单独指定 —— 对标正文实测是 4 张,与叙事节拍不是 1:1
  const images = Number(episode?.visual?.images) > 0 ? Number(episode.visual.images) : beats;
  const warnings = [];
  const [dLo, dHi] = MEASURED_BAND.duration_s;
  if (duration < dLo) warnings.push(`时长 ${duration}s 低于已验证下限 ${dLo}s:装不下 5 个节拍,会显得赶`);
  // 🔴 2026-10-08 用户裁决:**没有时长硬限制**。旧文案"超出该赛道已验证的形态"是把 54s 当上限在拦,
  //    与裁决冲突(ep009 v4 就是 85s)。改成只说代价 + 提醒联动项。
  if (duration > dHi) {
    warnings.push(
      `时长 ${duration}s 高于对标实测区间上限 ${dHi}s(对标正文 50.7~53.9s)—— `
      + '用户已裁决**没有时长硬限制**,不拦;但要认完播率代价,'
      + '并同步检查 `visual.body_groups`:段长 = (总长 − 开场) ÷ 段数,'
      + '沿用短片时代的分组数会让正文变成少数几段超长画面(ep009 从 2 段 ×38s 改回不拼 = 5 段 ×16s)。'
    );
  }
  const hit = MEASURED_BAND.wpm_bands.find((b) => wpm >= b.lo && wpm <= b.hi);
  if (!hit) {
    const desc = MEASURED_BAND.wpm_bands.map((b) => `${b.name} ${b.lo}~${b.hi}`).join(' / ');
    warnings.push(`语速 ${wpm} 字/分不在任何已验证档位(${desc})`);
  }
  if (beats < MEASURED_BAND.beats[0] || beats > MEASURED_BAND.beats[1]) {
    warnings.push(`节拍数 ${beats} 不在实测区间 ${MEASURED_BAND.beats.join('~')}`);
  }
  return {
    duration_s: duration,
    wpm,
    beats,
    images,
    char_budget: chars,
    beat_seconds: Number((duration / beats).toFixed(1)),
    image_seconds: Number((duration / images).toFixed(1)),
    subtitle_cues_estimate: Math.round(duration / 2.1),
    warnings,
  };
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 找对标深看工具(bench.cjs)的位置。显式配置优先,其次是常见路径与环境变量。
 * 找不到就返回空串,由调用方给出清晰的补救指引 —— 不猜。
 */
export function detectBenchRoot(explicit) {
  const candidates = [
    explicit,
    process.env.GLM_BENCH_ROOT,
    path.join(SKILL_ROOT, '..', 'douyin-autopublish'),
    path.join(process.env.HOME || '', 'glm', 'douyin-autopublish'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'bench.cjs'))) return candidate;
  }
  return '';
}

export function projectDirs(root, table) {
  return (table?.project_dirs || []).map((rel) => path.join(root, rel));
}

/** 极简 argv 解析:支持 --key value / --key=value / --flag / 位置参数。 */
export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const body = token.slice(2);
      if (body.includes('=')) {
        const [key, value] = body.split(/=(.*)/s);
        flags[key] = value;
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[body] = next;
          i += 1;
        } else {
          flags[body] = true;
        }
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}
