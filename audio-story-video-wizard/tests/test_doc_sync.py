"""防「改了代码没同步框架」的护栏。

2026-10-08 ep009 自查发现:连修 4 个 bug,**代码和测试都改了,但框架一处没跟**:
  * `assets/episode-template.yaml` 里 `tail_devoice` = **0 处** → 新集根本不知道有这个能力;
  * `references/production-runbook.md`(跑一集只读它)= **0 处**;
  * `SKILL.md` 里 `segKey` 一处写 v6、一处写 v5,而**代码已是 v7** → 照文档改会踩坑;
  * `glm check` 对这四类问题**完全没有判据** → 只能靠用户的人耳发现。

这些护栏不测业务逻辑,只测「代码里有的东西,框架里也得有」——
防止同样的教训以另一种形式再发生一次。
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / 'cli' / 'lib' / 'commands.mjs'
PROJECT = ROOT / 'cli' / 'lib' / 'project.mjs'
MEDIA = ROOT / 'cli' / 'lib' / 'media.mjs'
TEMPLATE = ROOT / 'assets' / 'episode-template.yaml'
RULES = ROOT / 'assets' / 'writer-rules.md'
SKILL = ROOT / 'SKILL.md'
RUNBOOK = ROOT / 'references' / 'production-runbook.md'
STYLE_PACK = ROOT / 'references' / 'style-pack.md'
ASSETS = ROOT / 'cli' / 'lib' / 'assets.mjs'
TEXT = ROOT / 'cli' / 'lib' / 'text.mjs'
OPENING_DOC = ROOT / 'references' / 'opening-hooks.md'
SCRIPT = ROOT / 'scripts' / 'voicestudio_tts.py'
GLM_ENTRY = ROOT / 'cli' / 'glm.mjs'


def _read(p):
    text = p.read_text(encoding='utf-8')
    if p == SKILL:
        # 入口按需路由；技术细节可以落在被明确引用的文档中，不要求入口重复全文。
        refs = re.findall(r'\]\(([^)]+\.md)\)', text)
        for relative in dict.fromkeys(refs):
            target = (ROOT / relative).resolve()
            if ROOT.resolve() in target.parents and target.is_file():
                text += '\n' + target.read_text(encoding='utf-8')
    return text


class TestTemplateCoversNewFields(unittest.TestCase):
    """代码里读的新配置项,新集模板里必须有 —— 否则每一集都要靠人记得补。"""

    # (代码里出现的字段名, 必须出现在模板里)
    FIELDS = ['tail_devoice', 'tail_devoice_xf', 'tail_fade_lead', 'tail_fade_dur']

    def test_fields_exist_in_cli(self):
        cli = _read(CLI)
        for f in self.FIELDS:
            self.assertIn(f, cli, f'代码里读不到 {f}(字段名被改过?)')

    def test_fields_exist_in_template(self):
        cli = _read(CLI)
        tpl = _read(TEMPLATE)
        missing = [f for f in self.FIELDS if f in cli and f not in tpl]
        self.assertEqual([], missing,
                         f'新集模板缺这些字段:{missing} —— 新集会原样再踩一遍')


class TestSegKeyVersionNotDrifted(unittest.TestCase):
    """SKILL.md 里写的 segKey 版本号必须等于代码里的 —— 曾漂移两个版本(v5/v6 vs 代码 v7)。"""

    def _code_version(self):
        m = re.search(r"introPickSig,\s*'v(\d+)'", _read(CLI))
        self.assertIsNotNone(m, '代码里找不到 segKey 版本号')
        return m.group(1)

    def test_skill_matches_code(self):
        self._code_version()
        skill = SKILL.read_text(encoding='utf-8')
        self.assertIn('commands.mjs', skill)
        self.assertIn('segKey', skill)
        self.assertFalse(re.findall(r"segKey[^\n]*?'v(\d+)'", skill),
                         '入口应指向源码，不应复制会漂移的缓存代际')

    def test_skill_not_self_contradictory(self):
        """同一份文档里不能同时出现两个版本号(曾一处 v6 一处 v5)。"""
        found = set(re.findall(r"segKey[^\n]*?'v(\d+)'", _read(SKILL)))
        self.assertLessEqual(len(found), 1, f'SKILL.md 里 segKey 版本自相矛盾:{found}')


class TestRunbookMentionsNewCapability(unittest.TestCase):
    """runbook 是跑一集时唯一读的操作手册 —— 新能力不写进去等于没有。"""

    def test_devoice_documented(self):
        rb = _read(RUNBOOK)
        self.assertIn('tail_devoice', rb, 'runbook 没写 tail_devoice')
        self.assertIn('tail_fade_lead', rb, 'runbook 没写 tail_fade_lead')

    def test_wrong_paths_recorded(self):
        """三条错路必须记录在案,否则下一集会再试一遍。"""
        rb = _read(RUNBOOK)
        for kw in ['换曲', '挪起点', '占比']:
            self.assertIn(kw, rb, f'runbook 缺对「{kw}」这条错路的记录')

    def test_absolute_dbfs_criterion_recorded(self):
        """判据必须是绝对 dBFS 而不是占比 —— 占比会骗人。"""
        self.assertIn('绝对', _read(RUNBOOK))


class TestCheckHasGuards(unittest.TestCase):
    """机检必须能自动拦住这三类问题,不能只靠人耳。"""

    def test_empty_cue_guard(self):
        self.assertIn('空句', _read(CLI), 'check 缺空句判据(会导致人声比字幕晚到)')

    def test_subtitle_quote_guard(self):
        self.assertIn('残留引号', _read(CLI), 'check 缺字幕悬挂引号判据')

    def test_tail_bed_guard(self):
        cli = _read(CLI)
        self.assertIn('measureBandLevel', cli, 'check 缺结尾垫底乐独奏判据')
        self.assertIn('measureBandLevel', _read(MEDIA), 'media.mjs 缺 measureBandLevel')


class TestHookTimelineGuards(unittest.TestCase):
    """开场钩子的时间轴判据 —— 2026-10-08 ep009 实测立。

    过去全靠人拿波形量:第 2 句 3.76s 才起声、痛点句 7.5s 才落、白字比声音早消失 1s,
    这三条 `glm check` 一条都没判。现在机器能报了,护栏盯住别被删。
    """

    def test_check_has_hook_guards(self):
        cli = _read(CLI)
        for kw in ['第 2 句', '5 秒完播线', 'hook_hold_s', '钩子占比']:
            self.assertIn(kw, cli, f'check 缺钩子判据「{kw}」')

    def test_template_has_hook_fields(self):
        tpl = _read(TEMPLATE)
        for f in ['hook_text', 'hook_hold_s', 'intro_slogan']:
            self.assertIn(f, tpl, f'新集模板缺 {f} —— 新集不会配钩子白字,且钩子段界定不了')

    def test_hook_hold_is_not_fixed(self):
        """hook_hold_s 必须注明「= 第一句实际时长」,不是照抄 2.6。"""
        tpl = _read(TEMPLATE)
        i = tpl.find('hook_hold_s')
        self.assertGreater(i, 0, '模板里没有 hook_hold_s')
        self.assertIn('第一句', tpl[i:i + 240],
                      'hook_hold_s 的注释没写清「必须 = 第一句实际时长」')

    def test_runbook_documents_hook_criteria(self):
        rb = _read(RUNBOOK)
        for kw in ['最强句', '第 2 句起声', '完播线']:
            self.assertIn(kw, rb, f'runbook 缺钩子判据「{kw}」')

    def test_writing_craft_documents_hook_order(self):
        """「最强句打头」是文案层规则 —— 机器判不出哪句最强,只能写进文档让人判。"""
        self.assertIn('最强句打头', _read(ROOT / 'references' / 'writing-craft.md'))

    def test_first_sentence_must_be_measured(self):
        """首句时长必须实测 —— 2026-10-10 ep014 立(按字数估必错)。

        盯「结论 + 值」而非关键词:opening-hooks.md 必须留下首句硬上限 **1.788s**
        (= 2.0 − 0.212 句间静音)与「试合成」这道工序;runbook 也要有同一个值 ——
        作者跑一集只读 runbook,那里没有 1.788 就永远不知道该压到多少。
        ep014 实测:同字数差 40%、去标点反而变长(1.372→1.915s)、同句随分组漂移(1.792↔1.372s)。
        """
        oh = _read(OPENING_DOC)
        self.assertIn('1.788', oh, 'opening-hooks.md 缺首句硬上限 1.788s(= 2.0 − 0.212)')
        self.assertIn('试合成', oh, 'opening-hooks.md 缺「改首句先试合成量」这道工序')
        self.assertIn('1.788', _read(RUNBOOK),
                      'runbook §2 缺首句硬上限 1.788s —— 作者读 runbook 不知道要压到多少')

    def test_pool_n_is_total_not_delta(self):
        """`glm pool --n` = **目标总段数**,不是「再取 N 条」(2026-10-10 ep014 误判立)。

        语义写不清 → 每次补素材都会算错要取几条(ep014 白跑一次 dry-run 才发现:
        已有 3 条时 `--n 6` 只再取 3 条,不是再取 6 条)。
        """
        self.assertIn('目标总段数', _read(GLM_ENTRY),
                      'glm help 没写清 pool --n 是「目标总段数」(会让人误判成"再取 N 条")')
        self.assertIn('目标总段数', _read(RUNBOOK), 'runbook §4 没写清 pool --n 的语义')


class TestVoiceBackendOpsDocumented(unittest.TestCase):
    """2026-10-08 二次自查 → 2026-10-09 三次修正(**这条护栏自己踩过坑**)。

    10-08:配音卡死的结论**当时只写在 Agent 记忆里**,runbook / SKILL.md 零命中 —— 于是加了这组护栏。
    10-09:**发现它反过来把错结论钉住了** —— `KEYS` 里锁着 `min_memory_bytes`,而那条"6.0G 内存墙"是误诊
    (只在独显路径生效;mps 上 `under_provisioned_vram()` 第一件事就是返回 False)。文档写错、护栏还护着错,
    想改对反而会红 —— **闭环锁死**。

    教训:**护栏要盯"结论 + 适用条件",不能只盯关键词存不存在。**
    一个词在文档里 ≠ 这个结论成立 —— 也可能是结论本身错了,还被抄进三份文件。
    """

    # 旧词保留:flush / 复测口径照样有效。真卡点关键词见下面那条测试。
    KEYS = ['flush-memory', 'ram_available', 'torch-compile', 'OMNIVOICE_GENERATE_TIMEOUT_S']

    def test_ram_after_is_not_a_green_light(self):
        """`flush-memory` 的 `ram_after` 是瞬间读数(报 6.42,7 秒后实测 4.36)。
        只看它就起配音 = 拿假绿灯当准入 —— 判据必须是 flush 后复测的 ram_available。"""
        rb = _read(RUNBOOK)
        for token in ['ram_after', 'ram_available']:
            self.assertIn(token, rb, f'runbook 缺「看完 ram_after 还要复测」的判据({token})')

    def test_runbook_records_backend_memory_gate(self):
        rb = _read(RUNBOOK)
        missing = [k for k in self.KEYS if k not in rb]
        self.assertEqual([], missing,
                         f'runbook 缺配音后端排障关键词:{missing} —— 卡住时会再白等一遍')

    def test_runbook_does_not_leave_fast_run_unexplained(self):
        """ep008「首配 6 分钟」曾被记成"未解异常";根因已查明,不许再挂着。"""
        self.assertNotIn('未解异常', _read(RUNBOOK),
                         'ep008 快的原因已查明,runbook 不该再写「未解异常」')

    def test_skill_mentions_memory_gate(self):
        sk = _read(SKILL)
        for k in ['flush-memory', 'ram_available', 'OMNIVOICE_GENERATE_TIMEOUT_S']:
            self.assertIn(k, sk, f'SKILL.md 配音节没提后端排障关键词({k})')

    def test_real_gate_is_execution_budget_not_memory(self):
        """2026-10-09 源码层定案:真卡点是 `OMNIVOICE_GENERATE_TIMEOUT_S`(默认 300s / 报错写 305s),
        不是内存门槛。两份文档都得写清可调到 1800s —— 否则下一集照旧版排查会重新误诊一遍。"""
        for p in (RUNBOOK, SKILL):
            t = _read(p)
            for token in ('OMNIVOICE_GENERATE_TIMEOUT_S', '1800'):
                self.assertIn(token, t, f'{p.name} 没写「执行预算」这个真卡点({token})')

    def test_no_doc_claims_a_6gb_memory_wall(self):
        """反向护栏(2026-10-09):不许再把「ram_available < 6.0G」当加载门槛 —— 那是 10-08 的误诊。
        那个 `min_vram_gb = 6.0` 只对独显(cuda/rocm/vulkan)生效,mps 上永不触发。

        ⚠️ 实现上**刻意不设禁词**:纠错段必须引用旧结论才讲得清,禁词会把正确的引用一起判红
        —— 本护栏第一版就踩了这一次(自己写的那句"就装不进去"把自己判红)。
        改为**要求纠错证据在场**:真卡点 / 适用设备 / 误诊来源 / 非阻塞语义,缺一个即红。
        有人把纠错段删回旧口径 → 这几个词一起消失 → 护栏照红。"""
        for p in (RUNBOOK, SKILL):
            t = _read(p)
            for token in ('OMNIVOICE_GENERATE_TIMEOUT_S', 'mps',
                          'under_provisioned_vram', 'never blocking'):
                self.assertIn(token, t,
                              f'{p.name} 缺 6.0G 误诊的纠错证据({token}) —— '
                              '退回旧口径会把这一整段删掉,护栏须能抓住')

    def test_budget_change_uses_the_persistent_path(self):
        """2026-10-09:改预算必须写**持久化**通道(`POST /system/set-env` → prefs.json 的 `env.*`
        键,启动时由 `core/prefs.py::restore_env` 注回)。

        反面是 `open --env OMNIVOICE_GENERATE_TIMEOUT_S=1800`,**进程一换就失效**
        (当天实测已退回 300.0)。文档若只教后者,下一集重启后会静默退回默认值、
        再撞一次 503 —— 所以这里要求两份文档都写出 `set-env` 这条通道。"""
        for p in (RUNBOOK, SKILL):
            t = _read(p)
            self.assertIn('set-env', t,
                          f'{p.name} 没写预算的持久化通道 —— 只写 `--env` 会随进程丢失')
            self.assertIn('/system/info', t,
                          f'{p.name} 没写"起跑前读 generate_timeout_s"的确认手段')


class TestMixkit1080Conclusion(unittest.TestCase):
    """2026-10-08 ep010:「Mixkit 拿不出 1080」这句错结论同时写在 style-pack 和
    `asset_ledger.py` 注释里,而 runbook §4 早就是对的 —— 三份文档互相打脸,
    我照错的那两句去要 Pexels key,白绕了一圈。护栏盯的是**口径一致**,不是某句话。
    """

    FILES = [RUNBOOK, ROOT / 'references' / 'style-pack.md', ROOT / 'scripts' / 'asset_ledger.py']

    def test_no_doc_claims_mixkit_has_no_1080(self):
        for p in self.FILES:
            t = _read(p)
            if 'Mixkit' in t and '720' in t:
                self.assertIn('逐条', t,
                              f'{p.name} 提到 Mixkit 的 720/1080 档位却没写「按素材逐条分」'
                              ' —— 会被读成"Mixkit 拿不出 1080",然后绕道去要 API key')

    def test_runbook_has_the_per_asset_lookup_method(self):
        """光说"逐条"没用,得给出查法(分类页 JSON-LD),否则还是只能一条条 HEAD 猜。"""
        rb = _read(RUNBOOK)
        for k in ['contentUrl', 'ld+json', 'Restricted']:
            self.assertIn(k, rb, f'runbook §4 缺 1080 查法关键词 {k}')

    def test_runbook_records_the_slow_download_lesson(self):
        """单连接 ~100KB/s:串行拉 1080 一条 165MB 要 27 分钟。选片该用 360。"""
        rb = _read(RUNBOOK)
        self.assertIn('360', rb, 'runbook 没记「先下 360 选片」—— 会再串行拉 1080 卡半小时')
        self.assertIn('并行', rb, 'runbook 没记 1080 要并行下')

    def test_mixkit_channel_is_scripted_and_documented(self):
        """2026-10-11：Mixkit 从「只能手工下」升级成有 fetch 脚本，且是 Agent 侧唯一通的源。

        代码改了框架没跟 = ep009 那个老毛病，所以钉住四处：脚本在、源开关在、
        两份文档都指向它、id 反查锁了 objectID（索引混装 video/sfx，不锁就误判「没有 1080」）。
        """
        self.assertTrue((ROOT / 'scripts' / 'fetch_mixkit.py').exists(),
                        'fetch_mixkit.py 不见了')
        self.assertIn('SRC=', _read(ROOT / 'scripts' / 'build_pool.sh'),
                      'build_pool.sh 没有素材源开关 SRC')
        for path in (RUNBOOK, SKILL):
            self.assertIn('fetch_mixkit.py', _read(path),
                          f'{path.name} 没指向 fetch_mixkit.py')
        self.assertIn('objectID', _read(ROOT / 'scripts' / 'fetch_mixkit.py'),
                      'fetch_mixkit.py 的按 id 反查没锁 objectID:"video-<id>"')

    def test_skill_records_the_only_working_source(self):
        """SKILL.md 只写「抓素材走 fetch_pexels/fetch_pixabay」是不够的 ——
        那两个脚本要 API key,而 key 本机从没配过。文档必须说出当前能落地的路。"""
        sk = _read(SKILL)
        self.assertIn('PEXELS_API_KEY', sk, 'SKILL.md 没写明 Pexels/Pixabay 要 key(且现在没有)')
        self.assertIn('Mixkit', sk, 'SKILL.md 丢了"存量 40 段全是 Mixkit"这条事实')

    def test_runbook_records_pixabay_key_is_wired(self):
        """key 落地是**运维结论**,不是代码变更 —— 不进 runbook 就只活在 Agent 记忆里
        (联动表 #21/ep009 配音卡死的同款漏法)。"""
        rb = _read(RUNBOOK)
        for token in ('.pixabay_key', 'PIXABAY_API_KEY', 'volc_tts'):
            self.assertIn(token, rb, f'runbook §4 没记 Pixabay key 已配(缺 {token})')

    def test_source_fingerprint_recorded(self):
        """存量 40 段素材查不到来源 id,但查得到**源**(ETI 指纹)。别写成"只能靠猜"。"""
        for p in (RUNBOOK, ROOT / 'references' / 'style-pack.md'):
            self.assertIn('ETI ISO Video Media Handler', _read(p),
                          f'{p.name} 丢了 Mixkit 指纹,下次又要靠猜')


class TestSourceDivisionDocumented(unittest.TestCase):
    """2026-10-08：Pixabay 打通后，两个源同时在手 —— 「谁是主力、谁是备用、混不混用」必须成口径。

    检查发现**代码层对「源」是零表达**：`assets.mjs` / `asset_ledger.py` / `commands.mjs`
    里 0 处源名，所以这条口径只能靠文档 + 台账门兜住；而台账门本身只写在代码里没人会知道。
    """

    def test_source_roles_documented(self):
        for p in (RUNBOOK, STYLE_PACK):
            t = _read(p)
            for token in ('Pixabay', 'Mixkit', 'Pexels'):
                self.assertIn(token, t, f'{p.name} 的源分工少了 {token}')

    def test_ledger_gate_is_documented_and_single_sourced(self):
        """ep010 起「没入账」阻塞 —— 常量名要跟着文走，否则改一处漏一处。"""
        for p in (RUNBOOK, SKILL, STYLE_PACK):
            self.assertIn('LEDGER_EPOCH_EP', _read(p), f'{p.name} 没写台账门的单点常量')
        self.assertIn('LEDGER_EPOCH_EP', _read(ASSETS), '台账门的定义处没了')
        self.assertIn('没入账', _read(RUNBOOK))

    def test_manual_intake_still_requires_ledger_row(self):
        """手工入库仍然要自己补一行；但「Mixkit 没有脚本」这个前提已经作废（2026-10-11）。

        这条原来钉的是「Mixkit 是唯一没有脚本的源（默认直链只有 720p）」。现在
        `fetch_mixkit.py` 已就位、1080 直链可脚本化、入账由 `asset_ledger` 自动做 ——
        前提变了就只留还成立的那一半（手工路径必须补台账，ep008/ep009 的病根），
        同时把过时的那一半钉死，防止有人照旧文档绕回去手工下。
        """
        self.assertIn('手工入库（Mixkit 等）也照同一格式补一行',
                      _read(ROOT / 'scripts' / 'asset_ledger.py'),
                      'asset_ledger 不再教手工入库补行 —— 手工路径的台账门就没了')
        rb = _read(RUNBOOK)
        self.assertIn('fetch_mixkit.py', rb, 'runbook 还当 Mixkit 没有脚本')
        self.assertIn('overviewData.video_1080_url', rb,
                      'runbook 丢了「直链只能取索引原值」—— 按 id 拼路径会 403')


class TestEpisodeParallelismDocumented(unittest.TestCase):
    """2026-10-09 立：两集能不能同时跑 —— 集间并行矩阵。

    病根同 TestArchitectureStandard：结论只活在 Agent 记忆里就会复发。
    当天实案：Agent 把「阶段自身能否与他人并行」误读成「阶段之间能否并行」，
    对用户报出「下素材 ❌ 不能并行」——而实际是「取素材 ∥ 写稿」安全，
    只有「建池 ∥ 建池」（两个 `fetch`）才撞台账。
    反向的坑同样要挡：有人会为了并行去给台账加锁（收益为零，还添 race）。
    """

    KEY = '两条流水线能不能同时跑'

    def test_section_exists_in_runbook_and_skill(self):
        for p in (RUNBOOK, SKILL):
            self.assertIn(self.KEY, _read(p), f'{p.name} 没有「集间并行」这一节')

    def test_runbook_has_the_accessible_pairs(self):
        rb = _read(RUNBOOK)
        self.assertIn('写稿 ∥ 任何阶段', rb, 'runbook 没写「写稿可随便并行」')
        self.assertIn('取素材 ∥ 写稿', rb, 'runbook 没写「取素材 ∥ 写稿 安全」')

    def test_runbook_has_the_conflicting_pairs(self):
        rb = _read(RUNBOOK)
        self.assertIn('建池 ∥ 建池', rb, 'runbook 没写「两个建池（fetch）会撞台账」')
        self.assertIn('取素材 ∥ 取素材', rb, 'runbook 没写「两集同时取素材也会撞台账」')
        self.assertIn('配音 ∥ 配音', rb, 'runbook 没写「两个配音会撞单实例后端」')

    def test_verdict_rests_on_shared_resources_not_on_stages(self):
        """判据必须落在「三处全局资源」上 —— 否则会把「写稿 ∥ 取素材」也误判成冲突。"""
        rb = _read(RUNBOOK)
        self.assertIn('全局唯一', rb, 'runbook 没把判据落在全局共享资源上')
        self.assertIn('素材台账.md', rb, 'runbook 没点出台账是冲突源')

    def test_do_not_lock_the_ledger(self):
        """挡住「为了并行去给台账加锁/拆账」这条错路（收益为零，且要动 §9 #23 口径）。"""
        self.assertIn('别为了', _read(RUNBOOK), 'runbook 没挡住「给台账加锁换并行」')

    def test_key_path_is_the_voice_backend(self):
        self.assertIn('关键路径是配音后端', _read(RUNBOOK), 'runbook 没说清关键路径是配音后端')


class TestMaterialPoolDocumented(unittest.TestCase):
    """2026-10-09 立：素材池（池子预取）+ fetch 的 --max-height。

    病根：ep010 实测素材阶段 77 分钟里，纯网络下载只占约 9 分钟，
    另外 ~68 分钟是「选片→抽帧判色→重下」的试错循环，而且每集重来一遍。
    三条结论必须同时钉住，否则下次又会：① 每集现搜现下 ② 无脑下 4K 白烧带宽
    ③ 用泛题材词搜池子、出料率 0~7% 却以为「包不行」。
    """

    def test_runbook_has_pool_section(self):
        self.assertIn('素材池', _read(RUNBOOK), 'runbook 没有素材池章节')

    def test_pool_does_not_break_single_use_rule(self):
        """池子必须说清「不违反全片只用一次」—— 否则容易被当成「跨集复用」而弃用。"""
        self.assertIn('不违反', _read(RUNBOOK),
                      'runbook 没解释池子为什么不违反「每集素材全片只用一次」')

    def test_max_height_is_wired_and_documented(self):
        src = _read(ROOT / 'scripts' / 'fetch_pixabay.py')
        self.assertIn('--max-height', src, 'fetch_pixabay.py 没加 --max-height')
        self.assertIn('max_height', src, 'pick_file 没接 max_height')
        self.assertIn('--max-height', _read(RUNBOOK), 'runbook 没写 --max-height')

    def test_yield_depends_on_keyword_not_pack(self):
        """实测结论：出料率由**关键词质量**决定 —— 防止下次用泛词搜、误判「这个包不行」。"""
        rb = _read(RUNBOOK)
        self.assertIn('出料率由关键词质量决定', rb, 'runbook 没记「出料率取决于关键词」')
        self.assertIn('turquoise', rb, 'runbook 没给出高产出词示例')

    def test_pool_ledger_is_separate_from_the_global_one(self):
        """池子走自己的 POOL.md，不进全局台账 —— 防止污染跨集查重。"""
        self.assertIn('POOL.md', _read(RUNBOOK), 'runbook 没写池子的独立台账')

    def test_api_quota_is_the_real_bottleneck(self):
        """2026-10-09 实测：建池子的瓶颈是 **API 额度**（100 请求/60s），不是带宽。

        防复发：① 再想给 fetch 加「批量并发查元数据」（必 403）② 把 403 当成封号，
        急着换 key 或停手（其实是限流，1 分钟自愈）。
        """
        rb = _read(RUNBOOK)
        self.assertIn('100 请求/60s', rb, 'runbook 没写 Pixabay 的 API 额度上限')
        self.assertIn('403', rb, 'runbook 没写超限的表现（403，且会自动恢复）')

    def test_fetch_is_idempotent_and_auto_relogs(self):
        """中断重跑必须安全：已下好+已入账 → 跳过且零 API；缺账 → 自动补账。

        防复发：教用户「重跑要加 --force」—— 会白烧掉一整批已下的带宽。
        """
        rb = _read(RUNBOOK)
        self.assertIn('别加 `--force`', rb, 'runbook 没写「中断重跑不要用 --force」')
        self.assertIn('补账', rb, 'runbook 没写「缺账会自动补」')

    def test_pool_has_a_one_command_builder(self):
        """建池子必须有一条命令，否则每次都要人拼三段 shell 且容易漏参数。"""
        self.assertTrue((ROOT / 'scripts' / 'build_pool.sh').exists(),
                        'scripts/build_pool.sh 不见了')
        self.assertIn('build_pool.sh', _read(RUNBOOK), 'runbook 没指向 build_pool.sh')

    def test_api_quota_documented_in_the_download_speed_doc(self):
        """额度约束要落在**调研文档**里（它才是「资源怎么来」的档），不能只活在 runbook 一份。"""
        doc = ROOT / 'references' / '素材源速度调研.md'
        self.assertTrue(doc.exists(), '素材源速度调研.md 不见了')
        text = doc.read_text(encoding='utf-8')
        self.assertIn('API 额度', text, '调研文档没写「API 额度才是真瓶颈」这节')
        self.assertIn('403', text, '调研文档没记 403 这个实测现象')


class TestPoolIntakeDocumented(unittest.TestCase):
    """2026-10-09 立：素材入口收敛为「只从池子取」（`glm pool`）。

    病根：素材以前有**两条入口** —— 每集现搜现下，或从上一集 `cp`（`glm status` 当时就这么教）。
    后者是**跨集复用**的来源（画面撞车，且台账里看不出是谁拷的）。
    五条结论必须同时钉住，否则下次又会：① 每集重新下载 ② 从上一集 cp 素材
    ③ `glm pool` 只复制不记账（撞「没入账」阻塞）④ 台账整文件重写（两集并发静默丢账）
    ⑤ 判据把池子行（入库集 = pool）当成「别的集用过的」而误报。
    """

    def test_pool_command_exists_and_is_registered(self):
        self.assertTrue((ROOT / 'cli' / 'lib' / 'pool.mjs').exists(), 'cli/lib/pool.mjs 不见了')
        self.assertIn('export function cmdPool', _read(CLI), 'commands.mjs 里没有 cmdPool')
        self.assertIn('pool: production(cmdPool)', _read(ROOT / 'cli' / 'glm.mjs'),
                      'glm.mjs 没注册 pool 命令')

    def test_runbook_and_skill_point_to_the_pool_command(self):
        self.assertIn('glm pool', _read(RUNBOOK), 'runbook 没写取素材的 glm pool 命令')
        self.assertIn('glm pool', _read(SKILL), 'SKILL.md 没写 glm pool')

    def test_status_no_longer_tells_you_to_cp_the_prev_episode(self):
        """`glm status` 曾教 `cp <上一集>/*.mp4`（= 跨集复用来源），必须改成 glm pool。"""
        src = _read(ROOT / 'cli' / 'glm.mjs')
        self.assertNotIn("cp ${p || '<上一集>'}/*.mp4", src,
                         'glm status 又回去教「从上一集 cp 素材」了')
        self.assertIn('glm pool --n', src, 'glm status 的抢救提示没指向 glm pool')

    def test_runbook_says_dont_cp_from_prev_episode(self):
        self.assertIn('不要再从上一集', _read(RUNBOOK),
                      'runbook 没明说「不要再从上一集 cp 素材」（书封是唯一例外）')

    def test_runbook_documents_pool_depth_check(self):
        """池深体检：总数达标 ≠ 够用 —— 2026-10-10 ep014 立。

        ep014 撞的缺口：sea 池总数 **59 条 ≈ 达标**（`pool.mjs` 口径 ≥60，保证跨集间隔），
        但 **fresh 且 ≥13s 的只有 4 条**，本集要 6 段正文 → 2 段被迫跨集复用。
        护栏盯「结论 + 值」：runbook 要同时留下 ① 总数口径 **60 条/pack**
        ② 「fresh 且够长」这第二层体检 ③ 其与正文段数的倍数关系。
        """
        rb = _read(RUNBOOK)
        self.assertIn('60 条/pack', rb, 'runbook 缺池深总数口径 60 条/pack')
        self.assertIn('fresh 且', rb, 'runbook 缺「fresh 且够长」这层体检（总数达标 ≠ 够用）')
        self.assertIn('正文段数 × 2', rb, 'runbook 缺有效长料与正文段数的倍数关系')

    def test_pool_row_is_not_counted_as_another_episode(self):
        """池子行（入库集 = pool）不算「别的集用过」—— 否则每条从池子取的都是误报重复。"""
        self.assertIn("!== 'pool'", _read(ASSETS), "assets.mjs 的跨集查重没排除 'pool'")

    def test_pool_intake_writes_the_ledger_atomically(self):
        """取素材必须**追加**写台账，不能整文件重写 —— 读-改-写 = 两集并发静默丢账。"""
        src = _read(CLI)
        body = src[src.index('export function cmdPool'):]
        cut = body.find('\nexport function ')
        if cut > 0:
            body = body[:cut]
        self.assertIn('appendFileSync', body, 'cmdPool 没把台账写成原子追加（防两集并发丢账）')
        self.assertNotIn('writeFileSync(ledgerPath', body, 'cmdPool 又回去整文件重写台账了')

    def test_pool_only_rule_has_a_judge_not_just_a_convention(self):
        """2026-10-10 用户立规「制片只从池子里取」—— 光有 `glm pool` 没有判据 = 拦不住任何东西
        （ep011 就是实例：池子建好了，这集还是逐条直抓，当时没有任何机器会说话）。"""
        assets = _read(ASSETS)
        self.assertIn('export const POOL_EPOCH_EP', assets, 'assets.mjs 里没有 POOL_EPOCH_EP 分界常量')
        self.assertIn('poolNames', assets, 'auditAssets 没接 poolNames 入参（第 6 条判据没落）')
        self.assertIn('export function poolClipNames', _read(ROOT / 'cli' / 'lib' / 'pool.mjs'),
                      'pool.mjs 里没有 poolClipNames 取值端')
        self.assertIn('poolClipNames()', _read(CLI), 'cmdCheck 没接池子溯源判据（⑤d 没跑）')
        self.assertIn('POOL_EPOCH_EP', _read(CLI), 'cmdCheck 的报数没引用分界常量')

    def test_fetch_docstring_no_longer_teaches_direct_download_into_an_episode(self):
        """`fetch_pixabay.py` 的示例曾教 `-o ../episodes/ep007/visual/clips` ——
        那正是「只从池子取」要堵的老路，判据落地后文档还在教 = 下一个 agent 照着做。"""
        src = _read(ROOT / 'scripts' / 'fetch_pixabay.py')
        self.assertNotIn('-o ../episodes/', src,
                         'fetch_pixabay.py 又在教「直抓到某集」—— 每集取素材只走 glm pool')
        self.assertIn('--episode pool', src, '建池示例没带 --episode pool（入库集语义：pool = 还在池中）')

    def test_build_pool_no_longer_tells_you_to_cp_into_the_episode(self):
        """建池脚本的收尾提示曾教「cp 进 episodes/epNNN/visual/clips/」—— 绕过 glm pool。"""
        src = _read(ROOT / 'scripts' / 'build_pool.sh')
        self.assertNotIn('cp 进 episodes/', src, 'build_pool.sh 又在教「手工 cp 素材进集」')
        self.assertIn('glm pool', src, 'build_pool.sh 收尾没指向 glm pool')


class TestPublishTitleCarriesBookName(unittest.TestCase):
    """2026-10-10 立:发布标题必须含《书名》—— 标题是搜索入口,收藏用户回找本集
    靠的就是搜书名;ep010 标题只有钩子,书名掉进 142 字描述里,搜索流量断了。
    (用户裁决:以前发出去的不用改,但从今往后每一集都必须带。)"""

    def test_cmdcheck_has_the_title_judge(self):
        cli_src = _read(CLI)
        self.assertIn('发布标题', cli_src, 'cmdCheck 没有发布标题判据')
        self.assertIn('《${bookName}》', cli_src,
                      'cmdCheck 的标题判据没校验《书名》字面量(书名被改成别的方式拼?)')
        self.assertIn('SCRIPT.md', cli_src, 'cmdCheck 的标题判据没读 SCRIPT.md 落档处')

    def test_writer_rules_require_book_name_in_title(self):
        rules = _read(RULES)
        self.assertIn('标题必须含《书名》', rules,
                      'writer-rules.md §五 没写「标题必须含《书名》」的规则')
        self.assertIn('搜索入口', rules, 'writer-rules.md 没写规则依据(搜索入口)')

    def test_runbook_publish_section_mentions_title_rule(self):
        runbook = _read(RUNBOOK)
        self.assertIn('标题必须含《书名》', runbook,
                      'runbook 发布段没提「标题必须含《书名》」')


class TestOpeningHookEvidenceDocumented(unittest.TestCase):
    """2026-10-09 外部调研的落档 —— 开场钩子范式手册。

    病根与 TestVoiceBackendOpsDocumented 同款：调研结论只活在 Agent 对话里。
    这次是钩子句连改四轮都是"同一句式换词"，被用户点破「不闭门造车了上网去调研」——
    外部证据（A/B 三组、书单四段结构、荐书变量表）必须落在**跑一集只读它**的那份手册里，
    否则下一集改钩子还是靠拍脑袋。
    """

    def test_doc_exists(self):
        self.assertTrue(OPENING_DOC.exists(), '开场钩子范式手册没了（references/opening-hooks.md）')

    def test_code_and_runbook_point_at_the_doc(self):
        """判据的取值处要能从代码/手册反查到证据，否则规则与证据会各说各话。"""
        self.assertIn('opening-hooks.md', _read(TEXT),
                      'text.mjs 的具体锚判据没指回 opening-hooks.md')
        self.assertIn('opening-hooks.md', _read(RUNBOOK),
                      'runbook §2 没指向开场证据手册')

    def test_doc_keeps_the_three_paradigms(self):
        """三条范式是这份文件的骨架,删了就只剩结论没依据。"""
        t = _read(OPENING_DOC)
        for kw in ['结果前置', '具体场景复述', '反常识冲突']:
            self.assertIn(kw, t, f'开场证据手册缺范式「{kw}」')

    def test_doc_records_what_is_rejected(self):
        """被否的做法必须写清,否则下一集再试一遍（"原文直给"就是这一轮被外部证据否掉的）。"""
        t = _read(OPENING_DOC)
        for kw in ['金句开场', '泛化共鸣问句']:
            self.assertIn(kw, t, f'开场证据手册没记被否做法「{kw}」')

    def test_no_invented_ruling_about_a_fixed_opener(self):
        """🔴 防复发（2026-10-09）：曾经有一条**不存在的**「用户裁决」——

        「第 1 句 = 全账号固定的开场句式，一经定稿不随集数漂改」。
        它是把用户 10-08 的一句「ep009 那一集别改了」（单集驳回）升格成账号铁律，
        再署上用户的名；那个环里唯一的"理由"引的还是同文件里我自己写的一条方法论。
        更糟的是本条旧版就是它给自己配的那道锁（「冲突必须显式登记，不许被悄悄抹平」）
        —— 自己给自己上锁，所以它一直"改不动"。2026-10-09 用户当场否掉。

        这里反过来钉住：**不许再长回来。** 判断标准是通用的 ——
        文档里每一处「用户裁决 / 用户拍板」，都必须能指到用户原话；
        指不到的，要么删署名、要么删条文。

        ⚠️ 护栏盯**形态**，不盯**禁词**：撤销说明里必然要引用那几个词，直接 `assertNotIn`
        会把"记录撤除过程"的文字一起判红（本护栏第一版就是这么错的）。所以只查
        "会不会又把它当成规则写"——撤销说明一律在引用块(`> `)、删除线(`~~`)里，
        或带「撤/旧版/初版/不存在/升格」字样，规则句不会长这样。
        """
        rules = _read(RULES)
        self.assertIn('不做账号级固定', rules,
                      'writer-rules 丢了「开场句式不做账号级固定」这条正向口径')
        allowed = ('撤', '旧版', '初版', '不存在', '升格', '~~', '> ')
        for path in (RULES, OPENING_DOC, TEXT):
            for line in _read(path).splitlines():
                if '全账号固定' in line or '固定句式豁免' in line:
                    self.assertTrue(
                        any(k in line for k in allowed),
                        f'{path.name} 又把「全账号固定 / 固定句式豁免」当成规则写了：{line.strip()[:90]}')

    def test_anchor_guard_is_warning_not_error(self):
        """具体锚判据只能是 warning —— 它替人**点出信号**，不替人**决定句式**。
        升成 error 会变成"第 1 句必须含专名"式的硬性规定（待办 #19 踩过的坑）。"""
        txt = _read(TEXT)
        self.assertIn('OPENING_ANCHOR_PATTERNS', txt, '开场具体锚判据没了')
        i = txt.find('开场钩子段一个具体锚都没有')
        self.assertGreater(i, 0, '判据的告警文案没了')
        self.assertIn('warnings.push', txt[max(0, i - 240):i + 120],
                      '具体锚判据必须走 warnings，不能走 errors')


class TestEp010ArchFixesDocumented(unittest.TestCase):
    """2026-10-09 四条框架层优化 —— 代码改完必须同步框架(铁律 5b)。

    ① 开场→正文过渡 `intro_dissolve_s`(用户:"快闪结束后,切视频太快了")
    ② 片尾收尾 `tail_silence_s` + `bgm.tail_fade_*`(用户报的**问题**:"片尾约 2s 静止无声"
       —— 注意是问题不是需求:当时误读成需求、把默认固化成 2.0,被用户当场否掉)
    ③ 句边界口径 `trim_edges` / 缓存代际 `trim2`(用户:"有时候感觉字幕比配音快")
    """

    def test_intro_dissolve_wired_and_documented(self):
        self.assertIn('intro_dissolve_s', _read(CLI), '代码里读不到 visual.intro_dissolve_s')
        self.assertIn('intro_dissolve_s', _read(TEMPLATE), '新集模板缺 intro_dissolve_s')
        self.assertIn('intro_dissolve_s', _read(RUNBOOK), 'runbook 没记「开场→正文过渡」')

    def test_tail_silence_wired_and_documented(self):
        cli = _read(CLI)
        self.assertIn('tail_silence_s', cli, '代码里读不到 audio.tail_silence_s')
        self.assertIn('tail_silence_s', _read(TEMPLATE), '新集模板缺 tail_silence_s')
        self.assertIn('tail_silence_s', _read(RUNBOOK), 'runbook 没记「片尾纯静音」')
        i = cli.find('measureBandLevel(target, from')
        self.assertGreater(i, 0, 'glm check 里没有「片尾纯静音」判据 —— 声明式参数没有机器验就等于没写')
        self.assertIn('20000', cli[i:i + 300],
                      '该判据必须用**全频段**(20~20kHz),不是 ③ 那个 300~3000Hz 人声频段')

    def test_sentence_edge_fix_is_documented(self):
        self.assertIn('def trim_edges', _read(SCRIPT), 'trim_edges 不在了')
        rb = _read(RUNBOOK)
        for token in ('trim_edges', 'trim2'):
            self.assertIn(token, rb, f'runbook 缺句边界口径的修正记录({token})')

    def test_xfade_prerequisites_recorded(self):
        """xfade 那两条必需前提不写下来,下次改滤镜图必崩(本次实测连踩两遍)。"""
        cli = _read(CLI)
        # ⚠️ 定位到**实际使用点**,不是第一次出现 —— 否则别处一提到这个名字(比如注释里
        #    跟 tail_silence_s 并列举例),取文窗口就整体前移、把滤镜图甩出去(2026-10-09 实测踩到)。
        i = cli.find('episode.visual?.intro_dissolve_s ??')
        self.assertGreater(i, 0, '代码里找不到 intro_dissolve_s 的使用点')
        seg = cli[max(0, i - 1600):i + 1600]
        self.assertIn('settb=AVTB', seg, '滤镜图里少了 settb=AVTB(时基不一致 → xfade 直接崩)')
        rb = _read(RUNBOOK)
        self.assertIn('settb=AVTB', rb, 'runbook 没记 xfade 的时基前提')
        self.assertIn('Failed to configure output pad', rb, 'runbook 没记那条报错原文(下次照它搜)')

    def test_dissolve_keeps_total_duration(self):
        """设计要点:末帧多冻同样时长吸收重叠 → **总时长不变**,时间轴一个数都不用改。"""
        rb = _read(RUNBOOK)
        self.assertIn('总时长不变', rb, 'runbook 没写"总时长不变"这条 —— 改了会以为要回调时间轴')

    def test_intro_dissolve_default_lives_in_framework(self):
        """🔴 2026-10-09 收口:`intro_dissolve_s` 的默认值必须进 `EPISODE_DEFAULTS`,不是只写某一集 yaml。

        收口前:数字只写在 ep010 的 `episode.yaml`、代码缺省是 `?? 0` ——
        **这一集有过渡、下一集忘了写又退回硬切**,而文档还写着"默认 0.5"。
        "参数没进 EPISODE_DEFAULTS 就不算沉淀,只算给一集打补丁" —— 这条护栏钉的就是它。
        """
        self.assertIn('intro_dissolve_s: 1.0', _read(PROJECT),
                      'EPISODE_DEFAULTS.visual 里没有 intro_dissolve_s: 1.0 —— 新集漏写就会退回硬切')
        cli = _read(CLI)
        i = cli.find('episode.visual?.intro_dissolve_s ??')
        self.assertGreater(i, 0, 'commands.mjs 读不到 intro_dissolve_s 的缺省表达式')
        self.assertIn('EPISODE_DEFAULTS', cli[i:i + 80],
                      'intro_dissolve_s 的缺省没取 EPISODE_DEFAULTS → 框架默认形同虚设(又回到 ?? 0 的坑)')

    def test_tail_silence_default_lives_in_framework(self):
        """🔴 2026-10-09 校正:`tail_silence_s` 框架默认 = **0**(不留静音窗),且必须进 EPISODE_DEFAULTS。

        原委:该值曾是 2.0,来源是把用户报的**问题**(「片尾约 2s 静止无声」,与"切太快/音效/
        字幕早"并列的四条反馈)读成了**需求**;用户当场否掉「要这个干嘛?肯定不要啊」。
        ⚠️ **本护栏原写 `assertIn('tail_silence_s: 2.0')` —— 把错的结论钉死了一整天**:
        代码改对之后它反而变红,谁都得先改测试才能过。所以这里钉的是
        「结论 + 具体值」,不是"某个数不许出现"(禁词式护栏会把文档里的纠错引用一起判红)。
        """
        self.assertIn('tail_silence_s: 0', _read(PROJECT),
                      'EPISODE_DEFAULTS.audio 里不是 tail_silence_s: 0 —— '
                      '2.0 是把"用户报的问题"读成"需求"来的,别再写回去')
        cli = _read(CLI)
        self.assertGreaterEqual(cli.count('EPISODE_DEFAULTS.audio.tail_silence_s'), 2,
                                'assemble 与 check 两处缺省都要取 EPISODE_DEFAULTS.audio.tail_silence_s'
                                '(只改一处 = 实现与判据口径不一致)')
        tpl = _read(TEMPLATE)
        self.assertIn('tail_silence_s: 0', tpl,
                      '新集模板没跟默认值 —— 模板留着 2.0,新集又会走回"末尾留一段死寂"')
        # 收尾靠"淡出铺满留白",不是靠"提前退"造静音(旧值 lead 0.8 / dur 1.5 已否决)
        self.assertIn('tail_fade_lead: 0.0', tpl, '模板 tail_fade_lead 没归零(提前退 = 退完仍剩静音)')
        self.assertIn('tail_fade_dur: 3.0', tpl, '模板 tail_fade_dur 没铺满留白(旧值 1.5 → 末尾 ~1.7s 死寂)')

    def test_dissolve_default_lives_in_framework(self):
        """同款收口:`dissolve_s` 的缺省必须取 `EPISODE_DEFAULTS`,且**默认值 = 在用的值 1.2**。

        旧写法 `episode.visual?.dissolve_s || 0.8`(4 处)犯了两个错:
        ① 默认值活在代码里、不进 `EPISODE_DEFAULTS` → 改默认等于没改(同 intro_dissolve_s 的坑);
        ② 用 `||` 而非 `??` → 显式写 `dissolve_s: 0`(要硬切)会被吃掉、变回 0.8。

        ⚠️ **值本身也别再改错**:2026-10-09 有半天文档里写成"现役值 0.8",
        起因是 `grep -E "^\\s*dissolve_s:"` —— **BSD grep 不认 `\s`**,查不出就当成"没写"。
        实测沿革:ep001/002 未写、ep003/004 显式 0.8、**ep005~ep010 六集全部显式 1.2**。
        默认值取 1.2 才是"在用的值";用户固定反馈是"转场跳得太快",不往 0.8 退。
        """
        self.assertIn('dissolve_s: 1.2', _read(PROJECT),
                      'EPISODE_DEFAULTS.visual 里不是 dissolve_s: 1.2(0.8 是 ep003/004 的旧值,不是现役值)')
        cli = _read(CLI)
        self.assertGreaterEqual(cli.count('EPISODE_DEFAULTS.visual.dissolve_s'), 3,
                                'dissolve_s 的缺省没全量改走 EPISODE_DEFAULTS(应 ≥3:组装 / 段长 / 输出)')
        # ⚠️ 只在**代码行**里查硬编码(跳过 `//` 注释行):
        #    注释里引用旧写法是**纠错证据**,拿它判红等于"护栏把自己的纠错引用一起判红"
        #    —— 这个坑 2026-10-09 当天踩过两次(另一处是 tail_silence_s 的 `2.0` 禁词)。
        code = '\n'.join(l for l in cli.splitlines() if not l.lstrip().startswith('//'))
        self.assertNotIn('?? 0.8', code, '还有硬编码 `?? 0.8` 的溶解默认值没收回框架')
        self.assertNotIn('|| 0.8', code, '还有 `|| 0.8` —— 会把显式写的 0 吃掉')

    def test_intro_hardcut_is_machine_guarded(self):
        """显式写 0(硬切)时 `glm check` 要报一行 —— 把"新集漏写"从人眼降级成机器判。"""
        cli = _read(CLI)
        i = cli.find('开场→正文是**硬切**')
        self.assertGreater(i, 0, 'glm check 里没有"开场→正文是硬切"这条告警')
        self.assertIn('warnings.push', cli[max(0, i - 120):i + 20],
                      '这条必须是 warning(有意硬切不是缺陷,不阻塞)')
        self.assertIn('intro_dissolve_s', _read(RUNBOOK), 'runbook 没记 intro_dissolve_s')
        for p in (RUNBOOK, SKILL, TEMPLATE):
            t = _read(p)
            self.assertIn('框架默认', t, f'{p.name} 没说清"这是框架默认,不是每集开关"')
            self.assertIn('intro_dissolve_s', t, f'{p.name} 没提 intro_dissolve_s')

    def test_scene_scan_method_recorded(self):
        """"指哪儿"必须可复现:`select='gt(scene,..)'` + `metadata=print` 扫全片找接缝。
        不写下来,下一次又只能靠"看着像"。"""
        rb = _read(RUNBOOK)
        self.assertIn('metadata=print', rb, 'runbook 没记 scene 扫描法')
        self.assertIn('0.345', rb, 'runbook 没记 ep010 实测的那个尖峰分值(验收要拿它对照)')


class TestSfxAuditionToolDocumented(unittest.TestCase):
    """2026-10-09 新增 `scripts/sfx_audition.py`(试听包生成器)。

    为什么它也要进护栏:试听件与产线**必须同一套电平口径**。两边一旦分叉,
    按试听选出来的方案上机后响度就不对 —— 而这一步**没有任何机器会报警**。
    """

    SFX_SCRIPT = ROOT / 'scripts' / 'sfx_audition.py'
    SFX_LICENSE = ROOT / 'assets' / 'sfx' / 'LICENSE.md'

    def test_tool_exists_with_three_role_targets(self):
        self.assertTrue(self.SFX_SCRIPT.exists(), 'scripts/sfx_audition.py 不见了')
        src = _read(self.SFX_SCRIPT)
        for token in ('TARGET', 'bed', 'tick', 'card', 'CEIL_DB'):
            self.assertIn(token, src, f'试听脚本缺角色口径({token})')
        # 三个目标值本身 = 现用素材折算后的电平,换现用素材时必须重算
        for token in ('-26.1', '-1.0', '-7.0'):
            self.assertIn(token, src, f'试听脚本缺角色目标电平({token})')

    def test_runbook_records_the_three_targets(self):
        rb = _read(RUNBOOK)
        self.assertIn('sfx_audition.py', rb, 'runbook 没记试听脚本 —— 换音效还会"听一耳朵就定"')
        for token in ('-26.1', '-1.0 dBFS', '-7.0 dBFS'):
            self.assertIn(token, rb, f'runbook 的三角色电平表缺 {token}')
        self.assertIn('sfx.cover', rb, 'runbook 缺音效字段名与角色的对应')

    def test_skill_points_at_the_tool(self):
        self.assertIn('sfx_audition.py', _read(SKILL),
                      'SKILL.md 没指向试听脚本(选音效=人耳判据,得先出声再选)')

    def test_candidate_pool_is_recorded_in_license(self):
        """素材站抹 metadata → **下载当场记 URL**,事后反查不了(授权链断=片子不能商用)。"""
        lic = self.SFX_LICENSE
        self.assertTrue(lic.exists(), 'assets/sfx/LICENSE.md 不见了')
        t = _read(lic)
        self.assertIn('候选池', t, 'LICENSE.md 没有候选池章节')
        self.assertIn('mixkit-sfx-', t, 'LICENSE.md 没记新入库候选的命名规则')
        self.assertIn('free-sound-effects', t, 'LICENSE.md 没记分类页抓取法(授权回溯靠它)')
        for cid in ('1442', '1096', '1443', '2384', '1088', '3199'):
            self.assertIn(cid, t, f'LICENSE.md 候选池表缺 id {cid}')

    def test_cover_mode_default_is_documented(self):
        """`cover_mode` 默认 continuous 不写下来,下一个人会去写 per-slot 然后连成"咔咔咔"。"""
        t = _read(self.SFX_LICENSE)
        self.assertIn('continuous', t, 'LICENSE.md 没写 cover_mode 的默认值')
        self.assertIn('per-slot', t, 'LICENSE.md 没写 per-slot 是老行为/何时才用')


class TestCoverSingleSource(unittest.TestCase):
    """封面口径的**唯一性** —— 不是「两处相等」，是「只许一处」。

    2026-10-09：发布封面补上时，第一版做成了 `scripts/make_cover.py`，把版式/调色从
    `media.mjs` / `commands.mjs` **各抄一份**当常量。当时的护栏（`TestCoverScriptParity`）
    写的是「求同步」——那是**弱标准**：它允许第二份拷贝存在，只要求两边别漂。
    用户裁决：标准要的是**单一真相源**（`introLayout()` / `buildAss()` 那样：一处定义、多方引用）。

    于是改判据：
      * 旧 Python 脚本必须已删（留着 = 第二个实现）；
      * 版式比例只许在 `media.mjs::TITLE_STYLE` 里定义，cli/ 下任何文件都不许再写 `* 0.082` 这类字面量；
      * 调色串只许在 `media.mjs::gradeChain` 里定义；
      * 封面实现只许在 `cli/lib/cover.mjs`，且必须 **import** 上面两者，不许重写。
    """

    COVER_MJS = ROOT / 'cli' / 'lib' / 'cover.mjs'
    COVER_PY = ROOT / 'scripts' / 'make_cover.py'
    RATIOS = [('0.082', '书名字号'), ('0.040', '作者字号'),
              ('0.163', '书名位置'), ('0.235', '作者位置')]

    def test_legacy_python_script_is_gone(self):
        self.assertFalse(self.COVER_PY.exists(),
                         'scripts/make_cover.py 还在 —— 封面已有唯一实现（cli/lib/cover.mjs）')

    def test_typography_is_defined_once(self):
        """版式比例只在 TITLE_STYLE 里定义，别处不许再出现字面量乘法。"""
        self.assertIn('export const TITLE_STYLE', _read(MEDIA), 'TITLE_STYLE 不见了（版式唯一出处）')
        mjs = list((ROOT / 'cli').rglob('*.mjs'))
        for ratio, name in self.RATIOS:
            offenders = [f.name for f in mjs
                         if f != MEDIA and re.search(r'\*\s*' + re.escape(ratio), _read(f))]
            self.assertEqual([], offenders,
                             f'{name}（{ratio}）被抄到了 {offenders} —— 应引用 TITLE_STYLE，不许再写字面量')

    def test_grade_is_defined_once(self):
        """调色串只在 gradeChain 里定义。"""
        self.assertIn('export function gradeChain', _read(MEDIA), 'gradeChain 不在了')
        mjs = list((ROOT / 'cli').rglob('*.mjs'))
        offenders = [f.name for f in mjs
                     if f != MEDIA and 'lutyuv=y=0.90*val+19' in _read(f)]
        self.assertEqual([], offenders, f'调色串被抄到了 {offenders} —— 应调用 gradeChain')

    def test_cover_imports_instead_of_recopying(self):
        src = _read(self.COVER_MJS)
        self.assertIn("from './media.mjs'", src, 'cover.mjs 没从 media.mjs 取口径')
        for token in ('TITLE_STYLE', 'gradeChain'):
            self.assertIn(token, src, f'cover.mjs 没引用 {token}（说明它在重写常量）')
        # 反向：封面**不许**自己写调色字面量 —— 那是 gradeChain 的事
        for literal in ('lutyuv=y=0.90*val+19', 'saturation=0.68'):
            self.assertNotIn(literal, src, f'cover.mjs 里出现调色字面量 {literal}（应走 gradeChain）')

    def test_command_reads_cover_module(self):
        """`glm cover` 的实现必须走 cover.mjs，不许在 commands.mjs 里另起一套。"""
        cli = _read(CLI)
        self.assertIn("from './cover.mjs'", cli, 'commands.mjs 没 import cover.mjs')
        self.assertIn('renderCovers', cli, 'cmdCover 没用 renderCovers')
        self.assertIn('auditCover', cli, 'check 没复用 cover.mjs 的体检')

    def test_runbook_and_skill_point_at_the_command(self):
        for f, label in ((RUNBOOK, 'production-runbook.md'), (SKILL, 'SKILL.md')):
            self.assertIn('glm cover', _read(f), f'{label} 没指向 glm cover')

    def test_runbook_no_longer_says_cover_is_undone(self):
        """§12 那张表曾长期挂着「发布封面 | 未做」—— 补上后必须改掉，否则下一个人不去做。"""
        self.assertNotIn('| 发布封面 | **未做** |', _read(RUNBOOK),
                         'runbook §12 还写着「发布封面：未做」')

    def test_runbook_drops_the_frame_grab_recipe(self):
        """旧口径「从母片抽帧(t≈9.9s 识别段帧)裁 720x960」已证伪：成片过了 film-faded-dark，
        抽出来近全黑，且 720x960 只有 1080x1440 的 1/2 边长。"""
        self.assertNotIn('从母片抽帧(t≈9.9s 识别段帧)', _read(RUNBOOK),
                         'runbook 还留着"从母片抽帧"的旧口径')


class TestCoverCardSingleSource(unittest.TestCase):
    """书封卡片形态的**唯一性** —— 开场快闪 / 本集书识别段 / 发布封面必须共用 `media.BOOK_CARD`。

    2026-10-10：发布封面默认版式从「素材抽帧」换成「真书封卡片」(用户裁决「以后都按这样」)。
    卡片形态（卡片宽 0.52 屏宽 / `gblur=sigma=24` @720 画布 / 压暗 -0.10 / 降饱和 0.85）原本是
    `commands.mjs` 开场里的**字面量**；封面要用同一套 —— 再抄一份就是第二个口径，
    改了开场封面不跟（频道页和片子两个观感）。所以提到 `media.mjs` 只定义一次、三处 import。

    ⚠️ 比例必须留在 `media`：封面竖版画布 1080、横版 1440，开场 720 —— 写死 24 会让
    大画布上"糊不够"，正是不许抄字面量的真正原因（不是洁癖）。
    """

    COVER = ROOT / 'cli' / 'lib' / 'cover.mjs'
    # 反向判据：这些是**代码里的乘法/滤镜串**，注释里提到不算（用 `*`/`gblur=` 锚定）
    FORBIDDEN = [(r'\*\s*0\.52', '卡片宽 0.52 屏宽'), (r'gblur=sigma=24', '虚化 sigma=24')]

    def test_card_style_is_defined_once(self):
        t = _read(MEDIA)
        self.assertIn('export const BOOK_CARD', t, 'BOOK_CARD 不见了（卡片形态的唯一出处）')
        for key in ('widthRatio', 'blurSigmaRatio', 'dimBrightness', 'dimSaturation'):
            self.assertIn(key, t, f'BOOK_CARD 缺 {key}')

    def test_no_body_recopies_the_card_literals(self):
        mjs = list((ROOT / 'cli').rglob('*.mjs'))
        for pattern, name in self.FORBIDDEN:
            offenders = [f.name for f in mjs
                         if f != MEDIA and re.search(pattern, _read(f))]
            self.assertEqual([], offenders,
                             f'{name}被抄到了 {offenders} —— 应引用 media.BOOK_CARD')

    def test_openings_and_cover_share_it(self):
        """开场（快闪 + 识别段）与发布封面都要 import BOOK_CARD，一处改全动。"""
        for f, label in ((CLI, 'commands.mjs（开场/识别段）'), (self.COVER, 'cover.mjs')):
            self.assertIn('BOOK_CARD', _read(f), f'{label} 没引用 BOOK_CARD')

    def test_default_style_is_book_and_both_kept(self):
        """默认必须是 book（用户裁决）；footage 留着当"这本抓不到书封"的回退，别顺手删。"""
        t = _read(self.COVER)
        m = re.search(r'DEFAULT_COVER_STYLE\s*=\s*[\'"]([a-z]+)[\'"]', t)
        self.assertIsNotNone(m, 'cover.mjs 没有 DEFAULT_COVER_STYLE —— 默认版式没法查')
        self.assertEqual('book', m.group(1), '默认封面版式必须是 book（2026-10-10 用户裁决）')
        styles = re.search(r'COVER_STYLES\s*=\s*\[([^\]]*)\]', t)
        self.assertIsNotNone(styles, 'cover.mjs 没有 COVER_STYLES')
        for s in ('book', 'footage'):
            self.assertIn(s, styles.group(1), f'COVER_STYLES 缺 {s}')

    def test_runbook_records_both_styles(self):
        rb = _read(RUNBOOK)
        for token in ('--style book', '--style footage', 'BOOK_CARD'):
            self.assertIn(token, rb, f'runbook §13 缺 {token}')


class TestArchitectureStandard(unittest.TestCase):
    """「产线能力落地标准」的机器判据 —— 标准本身必须可执行，不能只活在记忆里。

    标准（2026-10-09 立）：产品级能力要落**五处**，缺一即红 ——

      ① 口径函数 `cli/lib/*.mjs`   单一真相源，常量/算法只定义一次（多方 import）
      ② `glm <cmd>` 子命令          注册进 COMMANDS **且** help 里查得到
      ③ `glm check` 判据            成品级断言（不合格 = 非零退出），不靠人耳
      ④ `tests/` 不变式             钉住口径，必含**反向判据**
      ⑤ runbook + episode-template  "跑一集只读它"的手册 + 新集能继承

    ⚠️ 为什么"标准"本身也要护栏：铁律 5b/5c 早写了"四处同步 + check 判据"，
    但那只是**记忆**里的规则 —— ep009 配音卡死就是这么漏的（结论只活在 Agent 记忆里，
    runbook 零命中）。标准若不能被机器查，下次照漏。

    本组只查**结构可查**的部分（命令注册 / 模块挂载 / 文档足迹）；
    能力的业务正确性归各专项护栏（如 `TestCoverSingleSource`）。
    """

    GLM = ROOT / 'cli' / 'glm.mjs'
    LIB = ROOT / 'cli' / 'lib'

    def _commands(self):
        t = _read(self.GLM)
        i = t.index('const COMMANDS = {')
        block = t[i:t.index('\n};', i)]
        return re.findall(r'^\s{2}(\w+):', block, re.M)

    def _help_text(self):
        t = _read(self.GLM)
        i = t.index('function printHelp()')
        return t[i:t.index('return 0;', i)]

    def test_every_command_is_registered_and_documented(self):
        """② 每个子命令都要在 help 里能查到 —— 否则它等于不存在（没人知道有这条命令）。"""
        help_text = self._help_text()
        cmds = self._commands()
        self.assertGreaterEqual(len(cmds), 10, 'COMMANDS 表被改坏了')
        missing = [c for c in cmds if not re.search(rf'^\s+{c}\b', help_text, re.M)]
        self.assertEqual([], missing, f'这些命令注册了但 help 里没有（等于没写）:{missing}')

    def test_no_orphan_lib_modules(self):
        """① 口径模块必须被引用 —— 有孤儿说明能力没接进产线（写了模块没人用）。

        `glm.mjs` 是入口（由 `node` 直接拉起，不靠 import），豁免。
        """
        cli_files = list((ROOT / 'cli').rglob('*.mjs'))
        orphans = []
        for f in cli_files:
            if f == self.GLM:
                continue
            others = '\n'.join(_read(g) for g in cli_files if g != f)
            if f.name not in others:
                orphans.append(f.name)
        self.assertEqual([], orphans,
                         f'cli/ 下有孤儿模块（没有任何文件 import）:{orphans} —— 能力没接进产线')

    def test_publish_cover_reaches_check(self):
        """③ 封面是 2026-10-09 新增能力 —— check 里必须有它的判据（否则又是"靠记得做"）。"""
        cli = _read(CLI)
        self.assertIn('coverPaths', cli, 'check 没接封面的产出路径口径')
        self.assertIn('auditCover', cli, 'check 没接封面的体检')

    def test_standard_is_written_into_skill(self):
        """⑤ 标准要写进 SKILL.md（设计依据）—— 不然下一个人还是照记忆走。"""
        sk = _read(SKILL)
        for kw in ('单一真相源', '落地标准'):
            self.assertIn(kw, sk, f'SKILL.md 没写「产线能力落地标准」（缺「{kw}」）')

    def test_cover_is_in_the_new_episode_template(self):
        """⑤ 新集模板要能继承封面配置 —— 否则每集都要靠人记得封面走哪条链路。

        ⚠️ 只查 `cover` 子串会被 `intro_cover`（开场书封面板）蒙过去，必须锚到 `cover:` 段 + 命令名。
        """
        t = _read(TEMPLATE)
        self.assertIn('cover:', t, 'episode-template.yaml 没有发布封面配置段')
        self.assertIn('glm cover', t, '模板没写发布封面走 glm cover')


class TestAccountColorBaseline(unittest.TestCase):
    """账号级色域基线的五处同步 —— 2026-10-09 用户拍板「以后账号都按青绿的海做」。

    能力按产线落地标准(五同步)落:
      ① 口径:窗口/阈值常量只在 `project.mjs::COLOR_BASELINE`;青绿 grade 只在 `gradeChain`;
      ② 无新子命令(判据挂在既有 `glm check` 里);
      ③ `glm check` 逐段素材实测色相/明度/跨度(`assets.mjs::measureColor + auditColorPalette`);
      ④ 本组不变式,含**反向判据**(封面不许再写死 grade 名 / 色相串不许外抄);
      ⑤ runbook §4 + episode-template + style-pack 都要写。

    为什么必须护栏:色域此前"只活在文档里靠人眼守",ep003~ep009 色相散 σ86° 就是漏在这 ——
    架构上这不是"再加一个题材包"能解的(每集换包 = 色跟着换),是必须新增一层。
    """

    def test_baseline_constants_are_single_sourced(self):
        """① 窗口/阈值只在 COLOR_BASELINE;判据模块必须 import 它,不许自己抄一份。"""
        p = _read(PROJECT)
        self.assertIn('export const COLOR_BASELINE', p, 'COLOR_BASELINE 不在了(色域口径唯一出处)')
        for token in ('150, 190', 'min_value: 0.30', 'max_spread: 25', 'epoch_ep: 11'):
            self.assertIn(token, p, f'COLOR_BASELINE 缺关键值 {token}')
        a = _read(ASSETS)
        self.assertIn("COLOR_BASELINE", a, 'assets.mjs 没 import COLOR_BASELINE(自己抄了一份?)')

    def test_teal_grade_and_skin_exist(self):
        """① 青绿 grade 只在 gradeChain 里定义;皮肤预设指向它。"""
        m = _read(MEDIA)
        self.assertIn("film-faded-teal", m, 'gradeChain 里没有青绿 grade')
        p = _read(PROJECT)
        self.assertIn("'faded-film-teal'", p, 'SKIN_PRESETS 缺账号基线皮肤')
        # 反向:皮肤预设里的 grade 必须指向 gradeChain 的名字
        self.assertIn("grade: 'film-faded-teal'", p, '皮肤预设没指向青绿 grade')

    def test_account_default_is_teal(self):
        """新集默认皮肤/grade = 账号基线。老集都在自己 yaml 里显式写了 grade,不受影响。"""
        p = _read(PROJECT)
        self.assertIn("skin: 'faded-film-teal'", p, 'EPISODE_DEFAULTS 默认皮肤没切到账号基线')
        self.assertIn("grade: 'film-faded-teal'", p, 'EPISODE_DEFAULTS 默认 grade 没切到账号基线')
        self.assertNotIn("skin: 'faded-film', ...EPISODE_DEFAULTS", p,
                         'defaultEpisode 还在硬编码旧皮肤(会压过 EPISODE_DEFAULTS 的新默认)')

    def test_check_runs_the_color_judge(self):
        """③ glm check 必须实测素材色相 —— 判据不进 check = 等于没写。"""
        cli = _read(CLI)
        for token in ('measureColor', 'auditColorPalette', 'COLOR_BASELINE'):
            self.assertIn(token, cli, f'glm check 没接色域判据({token})')
        a = _read(ASSETS)
        for fn in ('export function measureColor', 'export function auditColorPalette'):
            self.assertIn(fn, a, f'assets.mjs 缺 {fn}')

    def test_measure_rejects_dark_and_gray_pixels(self):
        """测量口径的两条实测教训必须留在代码里:暗帧与近灰不剔除时色相是随机数。"""
        a = _read(ASSETS)
        self.assertIn('value_floor', a, 'measureColor 没剔暗帧(近黑像素色相随机,实测 26°~295° 乱跳)')
        self.assertIn('min_sat_for_hue', a, 'measureColor 没剔近灰(没色就谈不上色相)')

    def test_cover_follows_account_baseline(self):
        """④ 反向判据:封面不许再写死 grade 名 —— 账号换色封面必须自动跟。"""
        cover = _read(ROOT / 'cli' / 'lib' / 'cover.mjs')
        self.assertIn('EPISODE_DEFAULTS.visual.skin', cover,
                      '封面没从账号基线取 grade(正片换青绿封面会两个色)')
        self.assertNotIn("gradeChain('film-faded')", cover,
                         '封面还在写死 film-faded —— 基线一换频道页就和视频两个色')

    def test_docs_and_template_carry_the_baseline(self):
        """⑤ runbook / 模板 / style-pack 都要有色域基线的足迹,否则下一集照旧选错素材。"""
        for f, label, kws in (
            (RUNBOOK, 'runbook §4', ('150~190', '亮青绿', 'COLOR_BASELINE')),
            (TEMPLATE, 'episode-template.yaml', ('faded-film-teal', 'film-faded-teal')),
            (STYLE_PACK, 'style-pack.md', ('150~190', 'COLOR_BASELINE', '母题包')),
            (SKILL, 'SKILL.md', ('faded-film-teal', 'COLOR_BASELINE')),
        ):
            t = _read(f)
            missing = [k for k in kws if k not in t]
            self.assertEqual([], missing, f'{label} 缺色域基线关键词:{missing}')

    def test_runbook_records_the_material_pitfalls(self):
        """抓 15 条实测出的两条坑,不写进 runbook 下一个还会踩(只按'海'搜 → 一半是日落)。"""
        rb = _read(RUNBOOK)
        for token in ('sunset', '亮青绿'):
            self.assertIn(token, rb, f'runbook §4 缺选材坑关键词 {token}')


if __name__ == '__main__':
    unittest.main(verbosity=2)


class TestStylePackLayerNumbering(unittest.TestCase):
    """style-pack 的**层号是跨文件引用锚点**，不是排版序号。

    2026-10-09 自查：节首旧写法把"色域"单独算中层、母题包当下层，与下面三个标题**差了一层**；
    而 `:79` 还写着「色温已上收到第 2 层账号基线」（基线现在是第 1 层）。
    代价是实的：`fetch_pixabay.py` / `fetch_pexels.py` / `asset_ledger.py` / `media.mjs` /
    `pipeline.mjs` / `assets.mjs` 都按「**第 3 层第 N 条**」精确指规则，层号一漂指针就指错 ——
    与待办 #14/#19（判据扫的区间 ≠ 规则说的区间）同一种病。
    """

    CITERS = [ROOT / 'scripts' / 'fetch_pixabay.py',
              ROOT / 'scripts' / 'fetch_pexels.py',
              ROOT / 'scripts' / 'fetch_mixkit.py',
              ROOT / 'scripts' / 'asset_ledger.py',
              ROOT / 'cli' / 'lib' / 'media.mjs',
              ROOT / 'cli' / 'lib' / 'pipeline.mjs',
              ROOT / 'cli' / 'lib' / 'assets.mjs']

    # 「第 3 层第 N 条」必须仍然指这些规则（引用方注释里写的就是这两条）
    ANCHORS = {(3, 1): '1080', (3, 2): '5 段'}

    def _layer_section(self, t, n):
        seg = t.split('## 第 %d 层' % n, 1)
        self.assertEqual(2, len(seg), 'style-pack.md 缺「## 第 %d 层」标题' % n)
        # 到下一个同级标题为止
        return seg[1].split('\n## ')[0]

    def test_intro_uses_the_same_layer_numbers_as_the_headings(self):
        t = _read(STYLE_PACK)
        for n in (1, 2, 3):
            self.assertIn('## 第 %d 层' % n, t, '缺第 %d 层标题' % n)
        # 节首要按同一套层号说事（旧写法是"上层/中层/下层"）
        for kw in ('第 1 层 观感基线', '第 2 层 母题包', '第 3 层 素材准入清单'):
            self.assertIn(kw, t, '节首的三层定义没跟标题对齐：%s' % kw)
        self.assertNotIn('中层是**账号级色域基线**', t,
                         '节首又把色域单独算一层了 —— 与第 1 层 1b 的归属冲突')

    def test_no_stale_reference_to_the_old_layer_two(self):
        """第 2 层开头那句必须说「色温上收到第 1 层」：色温归第 1 层，第 2 层只管拍什么。

        只查第 2 层那一节 —— 节首的修正说明里**引用**了旧说法，那是记账不是口径。
        """
        t = _read(STYLE_PACK)
        seg = self._layer_section(t, 2)
        self.assertIn('上收到**第 1 层', seg, '第 2 层没把色温指回第 1 层 1b')
        self.assertNotIn('上收到第 2 层', seg)

    def test_cited_items_still_are_the_cited_rules(self):
        """引用方写「第 3 层第 1 条」的地方，第 3 层第 1 条必须还是那条规则。"""
        t = _read(STYLE_PACK)
        seg = self._layer_section(t, 3)
        cited = []
        for f in self.CITERS:
            cited += re.findall(r'第 (\d) 层第 (\d) 条', _read(f))
        self.assertTrue(cited, '六处引用全没了？那这些护栏也得跟着重写')
        for lay, idx in {tuple(map(int, c)) for c in cited}:
            want = self.ANCHORS.get((lay, idx))
            if not want:
                continue
            items = re.split(r'\n\d+\. ', '\n' + self._layer_section(t, lay))
            self.assertGreater(len(items), idx,
                               '第 %d 层没有第 %d 条了 —— 六处引用全指空' % (lay, idx))
            self.assertIn(want, items[idx],
                          '第 %d 层第 %d 条已经不是「%s」，但外部注释还那么引用' % (lay, idx, want))


class TestSelectionPrecheck(unittest.TestCase):
    """色域判据前置到**下载之前**（2026-10-09）—— 按产线落地标准查五处。

    病根：`COLOR_BASELINE` 注释自己写着「主杠杆是选材，判据拦在素材层」，
    但判据只挂在 `glm check`（成品端）。素材 CDN 实测 ~100KB/s，一条 1080 要 1~3 分钟，
    下完才被 judged 判红 = 带宽和时间白烧。缩略图就是那条视频的真实帧（187KB / 2.2s）。
    """

    GLM = ROOT / 'cli' / 'glm.mjs'
    GATE = ROOT / 'scripts' / 'color_gate.py'
    PIXABAY = ROOT / 'scripts' / 'fetch_pixabay.py'
    PEXELS = ROOT / 'scripts' / 'fetch_pexels.py'

    def test_gate_has_no_copy_of_the_thresholds(self):
        """① 反向判据：阈值数字只有 COLOR_BASELINE 一份，Python 端只读 ok/reasons。

        （注释里**指回** COLOR_BASELINE 是对的，禁的是把数抄下来自己比大小。）
        """
        g = _read(self.GATE)
        self.assertIn('def precheck', g)
        for token in ('150', '190', 'min_value', 'max_spread'):
            self.assertNotIn(token, g,
                             'color_gate.py 里出现了 %s —— 色域阈值被抄成第二份了' % token)

    def test_gate_measures_through_the_cli(self):
        g = _read(self.GATE)
        for token in ('glm.mjs', '"color"', '"--json"'):
            self.assertIn(token, g, '前置判据没走 glm color（口径就散了）：%s' % token)

    def test_measure_color_also_takes_images(self):
        """③ 缩略图能测：measureColor 必须认图片，不然前置只能等下载完。"""
        a = _read(ASSETS)
        self.assertIn('IMAGE_EXT', a, 'measureColor 不认图片 —— 前置判据没法制）')

    def test_color_command_is_registered_and_documented(self):
        """② `glm color` 要在 COMMANDS 里，也要在 help 里（否则等于不存在）。"""
        t = _read(self.GLM)
        i = t.index('const COMMANDS = {')
        self.assertIn('color:', t[i:t.index('\n};', i)], 'glm color 没注册')
        j = t.index('function printHelp()')
        self.assertRegex(t[j:t.index('return 0;', j)], r'(?m)^\s+color\b',
                         'glm color 注册了但 help 里没有')

    def test_both_fetch_scripts_gate_by_default(self):
        for f in (self.PIXABAY, self.PEXELS):
            s = _read(f)
            self.assertIn('precheck(', s, f'{f.name} 没接前置判据')
            self.assertIn('--allow-offcolor', s, f'{f.name} 缺放行开关')
            self.assertIn('--no-color-gate', s, f'{f.name} 缺总开关')
            self.assertIn('no_color_gate', s.replace('-', '_'))

    def test_warm_tag_rule_is_in_code_not_only_doc(self):
        """2026-10-09 实测「搜海不带 sunset 也会捞到日落」—— 这条得能机器执行。"""
        g = _read(self.GATE)
        self.assertIn('WARM_TAGS', g)
        for tag in ('sunset', 'dusk', 'twilight'):
            self.assertIn(tag, g, '暖橙标签规则缺 %s' % tag)

    def test_docs_and_template_carry_the_precheck(self):
        """⑤ 跑一集只读 runbook —— 前置判据不在那儿，下一集还是"先下载再被 check 判红"。"""
        for f, kw in ((RUNBOOK, 'glm color'), (SKILL, 'glm color'),
                      (TEMPLATE, 'glm color'), (STYLE_PACK, 'color_gate.py'),
                      (RUNBOOK, 'color_gate.py')):
            self.assertIn(kw, _read(f), f'{f.name} 没写「{kw}」')


class TestMotifPackIsConfig(unittest.TestCase):
    """母题包（style-pack 第 2 层）从"纯文档"升成一等配置（2026-10-09）。

    此前代码里对它的引用**全是注释**，所以两件事机器答不了：
    ① 这一集按哪个包选的片（FEEDBACK 想按包看效果没数据）；
    ② 包与账号色域基线冲突（土黄/青蓝进不了窗口）没人在出片前说。
    """

    def test_packs_defined_once(self):
        p = _read(PROJECT)
        self.assertIn('export const MOTIF_PACKS', p, 'MOTIF_PACKS 不在（口径唯一出处）')
        # 2026-10-09 改口径：账号身份是**色域窗口（150~190°）+ 治愈感**，不是"海"这个题材。
        # 所以这些"青绿·治愈"包**同级并列**（旧写法把 sea 当唯一基线、其余分等级，
        # 等于把"约束的一个实例"当成了约束本身）。
        for k in ('sea', 'water', 'mist', 'bamboo', 'meadow', 'forest', 'tea'):
            self.assertIn("%s:" % k, p, 'MOTIF_PACKS 缺治愈包 %s' % k)
        # 出局两包必须还在：删了它们，"用出局包选片"就从"提醒"跌成"未知包"，判据反而漏
        for k in ('urban', 'rural'):
            self.assertIn("%s:" % k, p, 'MOTIF_PACKS 缺出局包 %s' % k)
        # 反向判据：旧分级制的 `lyric`（"海池不够时顶上"的补位包）不许复活
        self.assertNotIn('lyric', p, 'MOTIF_PACKS 又出现旧包 lyric —— 那是被推翻的"海+补位"分级制')
        self.assertNotIn('export const MOTIF_PACKS', _read(ASSETS),
                         'assets.mjs 又抄了一份包清单 —— 两处必漂')

    def test_every_pack_is_documented_in_the_style_pack(self):
        """① 口径在代码、菜单在文档 —— 两个清单必须是同一批，否则选材的人照着一份漂过的文档走。"""
        p, sp = _read(PROJECT), _read(STYLE_PACK)
        i = p.index('export const MOTIF_PACKS')
        block = p[i:p.index('\n};', i)]
        ids = re.findall(r'^\s{2}(\w+):', block, re.M)
        self.assertGreaterEqual(len(ids), 9, 'MOTIF_PACKS 表被改坏了')
        missing = [k for k in ids if '### %s ·' % k not in sp]
        self.assertEqual([], missing, '这些包在 style-pack.md 第 2 层没有小节（菜单漂了）：%s' % missing)

    def test_new_episode_defaults_to_the_baseline_pack(self):
        self.assertIn("motif_pack: 'sea'", _read(PROJECT),
                      'EPISODE_DEFAULTS 没给母题包默认值 —— 新集等于没声明')

    def test_check_runs_the_pack_judge(self):
        cli = _read(CLI)
        self.assertIn('auditMotifPack', cli, 'glm check 没接母题包判据')
        self.assertIn('export function auditMotifPack', _read(ASSETS))

    def test_template_and_docs_carry_it(self):
        self.assertIn('motif_pack: sea', _read(TEMPLATE), '新集模板没带 motif_pack')
        self.assertIn('visual.motif_pack', _read(RUNBOOK), 'runbook 没写这个字段')


class TestEpisodeCleanupDocumented(unittest.TestCase):
    """分集产物清理(`scripts/episode_cleanup.py`)的落地护栏 —— 2026-10-09 立。

    病根与 `sfx_audition.py` / ep009 配音卡死同款:清理是**运维能力**,不写进"跑一集只读它"
    的手册、也不进护栏,就只活在 Agent 记忆里 —— 下一集没人知道该清,候选池一路堆下去。

    这里只钉**机器能查**的三件事(业务正确性靠隔离演练,不靠断言):
      ① 三条纪律在**脚本本身**成立(只清已定版 / 默认 dry-run / 删除走废纸篓);
      ② 白名单(共享资产 / 跨集查重台账 / Chrome 登录态)写死,参数绕不过;
      ③ runbook + SKILL.md 都查得到它。
    ⚠️ 刻意**不查"脚本会不会删东西"** —— 它当然会删;查的是"删之前有没有护栏挡着"。
    """

    CLEANUP = ROOT / 'scripts' / 'episode_cleanup.py'

    def test_script_exists(self):
        self.assertTrue(self.CLEANUP.exists(), 'scripts/episode_cleanup.py 不见了')

    def test_only_done_episodes_are_cleaned(self):
        """① 只清已定版:判据 = renders/<集>.mp4 存在;未定版集走 pending,永不参与 --apply。"""
        src = _read(self.CLEANUP)
        self.assertIn('master.exists()', src, '没有"已定版才动"的判据(可能删掉还在挑的候选池)')
        self.assertIn('pending', src, '未定版集没有 pending 隔离')

    def test_default_is_dry_run_and_apply_is_opt_in(self):
        """② 默认只读:--apply 才动手,且删除必须走废纸篓。"""
        src = _read(self.CLEANUP)
        self.assertIn('args.apply', src, '--apply 没接进执行分支')
        self.assertIn('TRASH_ROOT', src, '删除没走废纸篓(不可恢复)')
        self.assertIn('.Trash', src, '废纸篓路径不对')
        i = src.find('if not args.apply')
        self.assertGreater(i, 0, '没有 dry-run 的提前 return —— 不给参数也会删')

    def test_whitelist_protects_the_irreplaceable(self):
        """③ 白名单写死:共享资产 / 素材台账 / Chrome 登录态 / 每集作品件 —— 参数怎么传都不动。"""
        src = _read(self.CLEANUP)
        self.assertIn('WHITELIST_PREFIXES', src, '白名单常量没了')
        self.assertIn('KEEP_TOP', src, '每集保留清单没了')
        for token in ('"assets"', '"references"', '"profile"', '"cli"', '"tests"'):
            self.assertIn(token, src, f'白名单缺 {token} —— 去掉它就会误删对应目录')
        for token in ('audio', 'subtitles', 'review'):
            self.assertIn(token, src, f'每集保留清单缺 {token}')

    def test_ledger_epoch_matches_assets_mjs(self):
        """台账年代常量在两处出现(清理脚本复刻了一份,Python 读不了 .mjs)。

        **不许各自漂**:两处的数必须相等 —— 改一处漏另一处,老集/新集的裁剪口径就分叉
        (老集 clips_unused 无台账,只能人点头;新集有台账,可自动清)。
        """
        want = re.search(r'LEDGER_EPOCH_EP\s*=\s*(\d+)', _read(ASSETS))
        self.assertIsNotNone(want, 'assets.mjs 里找不到 LEDGER_EPOCH_EP')
        got = re.search(r'LEDGER_EPOCH_EP\s*=\s*(\d+)', _read(self.CLEANUP))
        self.assertIsNotNone(got, '清理脚本里找不到 LEDGER_EPOCH_EP(老集/新集分界没了)')
        self.assertEqual(want.group(1), got.group(1),
                         f'台账年代常量漂了:assets.mjs={want.group(1)} '
                         f'清理脚本={got.group(1)} —— 老集裁剪口径会分叉')

    def test_runbook_and_skill_point_at_the_script(self):
        """④ 跑一集只读 runbook —— 不写进去,Agent 下一集不会想起来清。"""
        for f, label in ((RUNBOOK, 'runbook'), (SKILL, 'SKILL.md')):
            self.assertIn('episode_cleanup.py', _read(f), f'{label} 没指向清理脚本')

    def test_runbook_records_disciplines_and_untouchables(self):
        """runbook 必须写清三条纪律 + "永不触碰"清单,否则下一个人只看到"有个清垃圾脚本"。"""
        rb = _read(RUNBOOK)
        for kw in ('只清已定版', '废纸篓', '白名单'):
            self.assertIn(kw, rb, f'runbook §15 缺清理纪律关键词「{kw}」')
        for kw in ('素材台账', 'voice-cache', 'profile'):
            self.assertIn(kw, rb, f'runbook §15 没写"永不触碰"里的「{kw}」')
        self.assertIn('手工', rb, 'runbook §15 没说清"手工触发,不挂定时"')

    def test_preview_relink_side_effect_recorded(self):
        """删 `preview.mp4` 会让 `glm check` 找不到待检文件 —— 这条副作用必须写下来,
        否则下一个人直接删,然后被 check 报错绕一圈。"""
        self.assertIn('--relink', _read(RUNBOOK), 'runbook 没记 --relink 这个零副作用选项')
        self.assertIn('glm check', _read(RUNBOOK), 'runbook 没记删 preview 对 glm check 的影响')

    def test_only_filter_scopes_the_run(self):
        """`--only ep003,ep004` 精确限定范围 —— 用户常只对某几集点头(2026-10-09「3-6 可以清掉」),
        不能因为脚本没有过滤器就连累其余集。"""
        src = _read(self.CLEANUP)
        self.assertIn('--only', src, '清理脚本缺 --only 限定开关')
        self.assertIn('args.only', src, '--only 没接进筛选逻辑')
        self.assertIn('ep.name not in only', src, '--only 没真正过滤集')
        self.assertIn('--only', _read(RUNBOOK), 'runbook 没记 --only 的用法')

    def test_trash_is_not_disk_reclaimed(self):
        """删到废纸篓 ≠ 磁盘已回收(同一块盘)—— 这条不说清,用户会以为空间回来了。"""
        self.assertIn('清空废纸篓', _read(RUNBOOK), 'runbook 没写"要清空废纸篓才真正腾出空间"')
        sp = _read(STYLE_PACK)
        self.assertIn('MOTIF_PACKS', sp, 'style-pack 第 2 层没指回代码口径')


class TestPauseRegulateDocumented(unittest.TestCase):
    """句内静音规整(2026-10-09 立)：「规则 / 参数 / 判据」三处必须同时在。

    盯的是**结论 + 适用条件 + 具体值**,不是措辞 —— 护栏的既有教训:
    把误诊和错值钉进护栏,反过来就改不动了(同日两次实案)。
    """

    def test_runbook_documents_the_rule(self):
        t = _read(RUNBOOK)
        self.assertIn('regulate_pauses.py', t, 'runbook §3 没记句内静音规整')
        # 规则的核心结论:纯时长阈值,不看标点(四集实测分布完全重叠)
        self.assertIn('不看标点', t, 'runbook 没写"规则不看标点"这条结论')
        self.assertIn('split_whole', t, 'runbook 没写"必须作用在切片之前"这个适用条件')

    def test_template_covers_the_fields(self):
        t = _read(TEMPLATE)
        for k in ('pause_threshold', 'pause_target'):
            self.assertIn(k, t, f'episode-template.yaml 缺 {k} —— 新集不知道有这个能力')

    def test_check_has_a_verdict(self):
        """能力落地必须补机检判据,别留给人耳(否则规整失效只能靠用户发现)。"""
        self.assertIn('regulate_pauses.py', _read(CLI), 'glm check 没有句内停顿判据')

    def test_cache_key_carries_the_params(self):
        """参数不进 cache key = 改了阈值却命中旧产物 = 白改(同 segKey 的教训)。"""
        m = re.search(r"hashInputs\('voice',\s*\[(.*?)\]\)", _read(CLI), re.S)
        self.assertIsNotNone(m, '找不到 cmdVoice 的 hashInputs 调用')
        self.assertIn('pauseTh', m.group(1), 'cache key 没带 pause_threshold')
        self.assertIn('pauseTg', m.group(1), 'cache key 没带 pause_target')

    def test_regulate_runs_before_split(self):
        """规整必须在 `split_whole` **之前**。

        切片把每处静音的**中点**当句边界 —— 静音被一分为二,在句片段里
        量到的只有半段(0.86s → 0.43s),阈值判定就废了。
        """
        s = _read(SCRIPT)
        i = s.index('regulate_wav_file(wav')
        j = s.index('split_whole(ff, wav', i)
        self.assertLess(i, j, 'regulate 必须在 split_whole 之前调用(静音会被腰斩)')

    def test_default_is_on_not_per_episode_only(self):
        """🔴 盯**形态**:框架默认必须是开着的,不能只写在某一集 `episode.yaml` 里。

        ep010 的 `intro_dissolve_s` 正是踩在这个坑上 —— 键从没进过 `EPISODE_DEFAULTS`,
        只有那一集手写了一份,新集照样硬切。2026-10-09 的规整参数也一度只活在 ep011 里。
        这里**不钉死 0.5**(力度可再调),只挡「退回单集私有」这一种退化。
        """
        m = re.search(r'pause_threshold:\s*([\d.]+)', _read(PROJECT))
        self.assertIsNotNone(m, 'EPISODE_DEFAULTS 里找不到 pause_threshold')
        self.assertGreater(float(m.group(1)), 0,
                           'pause_threshold 默认值被关了 = 新集不规整(退回 ep010 那个坑)')

    def test_runbook_documents_the_v2_rule(self):
        """v2 的核心结论:删除区**从静音段前部起删**。

        旧「中点删」会把紧贴字尾的气声杂音切成半截,反而更脏(用户原话
        「规整之后更严重」)。盯的是这条结论在文档里,不在 script 里 ——
        script 侧由 `tests/test_pause_regulator.py` 的源码断言守。
        """
        self.assertIn('从静音段前部起删', _read(RUNBOOK),
                      'runbook §3 没记 v2 的删除区规则(改回中点删会复发)')


class TestVoicePaceSync(unittest.TestCase):
    """语速沉淀(2026-10-10)五同步护栏:voice.pace 代码/模板/runbook/机检四件都在。

    背景:用户裁决 ep011/012 语速过快(净 ~345 字/分 vs 基线 262~292),
    TTS speed 旋钮实测响应弱(0.8 被合成波动淹没、0.7 仅 -7%),
    定案 = 合成后 atempo 变速不变调(默认 0.85)。证据:episodes/ep012/review/speed-ab/。
    """

    def test_pace_in_defaults_and_on(self):
        """框架默认必须开着 —— 只活在某一集 yaml = ep010 intro_dissolve_s 的坑。"""
        m = re.search(r'pace:\s*([\d.]+)', _read(PROJECT))
        self.assertIsNotNone(m, 'EPISODE_DEFAULTS.voice 里找不到 pace')
        self.assertTrue(0 < float(m.group(1)) < 1,
                        f'pace 默认={m.group(1)},不在 (0,1) = 等于没沉淀')

    def test_pace_applier_and_check_exist(self):
        """单一口径函数 + 机检判据(铁律:能力落地必须补 glm check 判据)。"""
        cli = _read(CLI)
        self.assertIn('applyVoicePace', cli, 'commands.mjs 缺 applyVoicePace(口径函数被删?)')
        self.assertIn('语速实测', cli, 'glm check 缺语速判据(能力落地必须补判据)')

    def test_template_and_runbook_document_pace(self):
        for p, name in ((TEMPLATE, 'episode-template.yaml'), (RUNBOOK, 'production-runbook.md')):
            self.assertIn('pace', _read(p), f'{name} 没记 voice.pace —— 新集/下一集会漏')

    def test_template_default_matches_code(self):
        code = re.search(r'pace:\s*([\d.]+)', _read(PROJECT)).group(1)
        tpl = re.search(r'^\s*pace:\s*([\d.]+)', _read(TEMPLATE), re.M)
        self.assertIsNotNone(tpl, '模板里找不到 pace 值')
        self.assertEqual(code, tpl.group(1), '模板与 EPISODE_DEFAULTS 的 pace 默认值漂了')


class TestGroupSeamGap(unittest.TestCase):
    """组间接缝的呼吸补量(2026-10-10 立)—— 用户反馈「配音在停顿上听起来不舒服」。

    病根:`group` 模式下组音频首尾的模型呼吸被 `trim_edges` 裁平,组间接缝只剩 gap ——
    ep014 成片实测:组内句间 0.612s / **裸组接缝 0.239s(只有 39%)** / 节拍末 [+0.5] 0.620s,
    6 处接缝极差仅 0.013s ⇒ 结构性。修法 = `voice.group_gap_pad`(组间 = gap + 该值)。
    按「产线能力落地标准」查五处:口径函数 / 子命令 / check 判据 / tests / runbook + 模板。

    ⚠️ 护栏盯**结论 + 值**,不盯措辞 —— 既有的两次实案证明:把错值钉进护栏反而改不动
    (tail_silence_s 的 `2.0`、6.0G 内存墙)。所以这里钉的是「默认 0.34 + 相加语义 + 判据在场」。
    """

    def test_default_lives_in_framework(self):
        """① 默认值必须进 `EPISODE_DEFAULTS` —— 只写在某一集 yaml = ep010 intro_dissolve_s 的坑。"""
        self.assertIn('group_gap_pad: 0.34', _read(PROJECT),
                      'EPISODE_DEFAULTS.voice 里没有 group_gap_pad: 0.34')

    def test_script_uses_it_as_a_sum(self):
        """① 口径:组间 = `gap + pad`(**相加**,这样 pace 变化时两者同比例缩放)。"""
        s = _read(SCRIPT)
        self.assertIn('GROUP_GAP_PAD_S', s, 'voicestudio_tts.py 缺呼吸补量常量')
        self.assertIn('a.gap + a.group_gap_pad', s, '组间默认没把呼吸补量加回去')

    def test_cli_passes_it_and_keys_it(self):
        """② 子命令接参 + cache key —— 不进 key = 改了却命中旧产物 = 白改(同 segKey 的教训)。"""
        cli = _read(CLI)
        self.assertIn('--group-gap-pad', cli, 'cmdVoice 没把参数传给脚本')
        self.assertIn('EPISODE_DEFAULTS.voice.group_gap_pad', cli, '缺省没取框架默认')
        m = re.search(r"hashInputs\('voice',\s*\[(.*?)\]\)", cli, re.S)
        self.assertIsNotNone(m, '找不到 cmdVoice 的 hashInputs 调用')
        self.assertIn('groupGapPad', m.group(1), 'cache key 没带 group_gap_pad')

    def test_check_has_the_judge(self):
        """③ 机检判据 —— 没有它,接缝再塌也只能靠用户的人耳发现。"""
        cli = _read(CLI)
        for kw in ('接缝塌陷', 'scanSilences', 'audiblePauseAt'):
            self.assertIn(kw, cli, f'glm check 缺组接缝判据({kw})')
        i = cli.find('接缝塌陷')
        seg = cli[max(0, i - 1200):i + 240]
        self.assertIn('warnings.push', seg,
                      '组接缝判据必须走 warnings —— 显式的小 [+X] 是意图,不是缺陷')

    def test_silence_scan_is_single_sourced(self):
        """① 「可听停顿」的口径只有一处 —— 在调用点各写一遍 ffmpeg 参数就会各漂各的。"""
        media = _read(MEDIA)
        for fn in ('export function scanSilences', 'export function audiblePauseAt'):
            self.assertIn(fn, media, f'media.mjs 缺 {fn}(口径分散到调用点会漂)')

    def test_template_and_runbook_carry_it(self):
        """⑤ runbook + 新集模板 —— 跑一集只读 runbook,那里没有就永远不知道该调什么。"""
        self.assertIn('group_gap_pad', _read(TEMPLATE), '新集模板缺 group_gap_pad')
        rb = _read(RUNBOOK)
        for kw in ('group_gap_pad', 'trim_edges', '中点', '呼吸'):
            self.assertIn(kw, rb, f'runbook §3 的组接缝小节缺「{kw}」')
        # 量法不能只给结论:口径必须是「跨边界的静音段全长」,否则会拿假值 0.212 当读数
        self.assertIn('静音段全长', rb, 'runbook 没写「取跨边界的静音段全长为可听停顿」这条口径')


class TestHookLengthFlashCouplingDocumented(unittest.TestCase):
    """改钩子段长度 ⇒ `[+X]` 作废（2026-10-11 ep017 实案立的联动）。

    ep017/ep018 的钩子段占比只有 7.5%（< 8% 硬下限）+ 5s 线内只落地 1 句，修法是把节拍 2 的首句
    整句前移进钩子段。补完占比与 5s 线，**书名却在快闪还在闪的时候出口了** —— 因为栏目语那句从
    「与钩子同组」变成「单独成组」，自身时长 2.12s → 1.47s（分组漂移），书名旁白相对快闪提前 0.65s。
    这条护栏盯的是「结论被写进框架」：下一集改钩子时能在 runbook / opening-hooks 里读到这个耦合，
    而不是重新踩一遍。
    """

    def test_runbook_row_exists(self):
        """联动表要有这一行，且点名判据本身（判据是唯一能自动发现它失效的东西）。"""
        rb = _read(RUNBOOK)
        self.assertIn('钩子段长度', rb, 'runbook §9.1 缺「改钩子段长度」联动行')
        self.assertIn('快闪段与旁白撞车', rb, '该行必须点名 glm check 的判据')
        self.assertIn('分组漂移', rb, '必须写清机制：栏目语那句自身时长随分组漂移')

    def test_intro_section_says_x_must_be_remeasured(self):
        """§2 开场那一句：X 不能照抄上一集 —— 只写「X = 快闪实占秒数」会让人以为它是常数。"""
        rb = _read(RUNBOOK)
        self.assertIn('不能照抄上一集', rb, 'runbook §2 没写「X 要本集实量」')
        self.assertIn('本集实量', rb, 'runbook §2 没写「X 要本集实量」')

    def test_opening_hooks_doc_links_the_coupling(self):
        """钩子手册第七节（改钩子的唯一入口）也要指向这条联动，否则只读手册的人照样漏。"""
        doc = _read(OPENING_DOC)
        self.assertIn('改钩子段长度', doc, 'opening-hooks.md 第七节缺「改钩子段长度」联动')
        self.assertIn('#37', doc, 'opening-hooks.md 没指向 runbook 联动表')
        # 分母敏感：改正文长度也会把钩子占比拉破线（ep017/018 掉到 7.5% 的真正成因）
        self.assertIn('分母敏感', doc, 'opening-hooks.md 没写「钩子占比分母敏感」这条')
