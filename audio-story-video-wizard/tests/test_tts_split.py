"""voicestudio_tts.split_sentences 的回归测试。

2026-10-08 ep009:摘抄写法「……。」会把收尾引号 `」` 切成独立一句 ——
它不发音,却在时间轴上白占一个 gap + 一段时长(实测 0.73s),紧跟的那句
**人声比字幕晚到 0.77s**,用户听感就是"抖/发飘"。修法是丢弃无发音内容的片段。
"""

import contextlib
import importlib.util
import io
import os
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / 'scripts' / 'voicestudio_tts.py'


def _load():
    # 只在本模块导入期显式解析脚本依赖，不污染后续测试的模块搜索路径。
    for name in ('voice_content', 'voice_identity'):
        spec = importlib.util.spec_from_file_location(name, ROOT / 'scripts' / f'{name}.py')
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
    spec = importlib.util.spec_from_file_location('vs_tts_under_test', SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@unittest.skipUnless(SCRIPT.exists(), '需要 scripts/voicestudio_tts.py')
class TestSplitSentences(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vt = _load()

    def test_drops_pure_quote_fragment(self):
        """「……。」的收尾引号不该成为一个独立句子。"""
        sents = self.vt.split_sentences('沈从文自己说:「一切充满了善。」他写那个夜晚。')
        self.assertNotIn('」', sents, f'纯引号片段没被丢弃:{sents}')
        self.assertTrue(all(any('一' <= c <= '鿿' for c in s) for s in sents))

    def test_keeps_every_real_sentence(self):
        sents = self.vt.split_sentences('第一句。第二句!第三句?')
        self.assertEqual(sents, ['第一句。', '第二句!', '第三句?'])

    def test_pause_marker_survives_when_fragment_dropped(self):
        """被丢的片段若带着 [+X] 留白,哨兵必须转给下一句 —— 不能把留白一起吃掉。"""
        sents = self.vt.split_sentences('甲。')[0]
        self.assertEqual(sents, '甲。')
        sents = self.vt.split_sentences('甲。」[+0.5]乙。')
        joined = ''.join(sents)
        self.assertIn('[+0.5]', joined, f'留白哨兵被吃掉了:{sents}')
        self.assertIn('乙', joined)

    def test_real_narration_has_no_empty_sentence(self):
        """真实稿:修复前 19 句(含 2 个空句),修复后应 16 句且无空句。

        稿子原件来自 2026-10-08 的 ep009《边城》。**不要指回分集目录** ——
        2026-10-23 清理 ep003–ep010 时,这条测试因为找不到真实稿从 passed 变成
        skipped(417→416),覆盖悄悄丢了。现固定为 tests/fixtures 下的夹具,
        与分集生命周期解耦。
        """
        narration = ROOT / 'tests' / 'fixtures' / 'narration-regression.txt'
        if not narration.exists():
            self.skipTest('缺少夹具 tests/fixtures/narration-regression.txt')
        text = narration.read_text(encoding='utf-8')
        sents = self.vt.split_sentences(text)
        empty = [s for s in sents
                 if not __import__('re').search(r'[一-鿿A-Za-z0-9]', s)]
        self.assertEqual(empty, [], f'仍有空句:{empty}')

    def test_dash_is_a_sentence_break(self):
        """破折号必须算句末(2026-10-12 立,用户实听:「一个都没有——闹钟关了」一口气读完)。

        根因:切句集 `[。！？!?…；;]` 里**没有破折号** ⇒ 整句只切一个单位 ⇒ 模型连着念。
        而**字幕侧早就是按破折号断的**(commands.mjs::splitChineseCue 归一成「，」)——
        两边口径不一致,是用户听出来的。
        """
        sents = self.vt.split_sentences('而我的周末，一个都没有——闹钟关了，七点半还是醒了；')
        self.assertGreaterEqual(len(sents), 2,
                                f'破折号没断开(整句仍是一个单位):{sents}')
        self.assertTrue(any('一个都没有' in s for s in sents), sents)
        self.assertTrue(any('闹钟关了' in s for s in sents), sents)
        # 破折号本身不发音,不该留下"空句"
        empty = [s for s in sents
                 if not __import__('re').search(r'[一-鿿A-Za-z0-9]', s)]
        self.assertEqual(empty, [], f'切出了空句:{empty}')
        # 各种破折号都要认
        for d in ('—', '–', '―'):
            got = self.vt.split_sentences(f'甲{d}乙。')
            self.assertGreaterEqual(len(got), 2, f'{d!r} 没被当句末:{got}')


@unittest.skipUnless(SCRIPT.exists(), '需要 scripts/voicestudio_tts.py')
class TestExecutionBudgetDiagnostics(unittest.TestCase):
    """2026-10-09:配音「卡住 / 极慢」的真卡点是**单次任务的墙钟执行预算**
    (`OMNIVOICE_GENERATE_TIMEOUT_S`,默认 300s),**不是内存门槛** ——
    旧判据「ram_available < 6.0G 就装不进模型」已查实为误诊(那个 6.0G 只对独显生效,
    mps 统一内存上永不触发,见 runbook §3)。

    脚本侧做了两件事,这里钉住不许退化:
      ① 起跑前把后端预算报出来(撞线要白等 7 分半,这个 0 秒可见);
      ② 503「too heavy for the available compute」被认出来并给出可执行修法。
    """

    @classmethod
    def setUpClass(cls):
        cls.vt = _load()

    def test_check_budget_warns_when_below_threshold(self):
        """后端报默认 300s 时必须提示持久化改法 —— 否则只能等撞线才知道。"""
        with mock.patch.object(self.vt, 'http_json',
                               return_value={'generate_timeout_s': 300.0}):
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                got = self.vt.check_budget()
        self.assertEqual(got, 300.0)
        out = buf.getvalue()
        self.assertIn('OMNIVOICE_GENERATE_TIMEOUT_S', out, '提示里没给改哪个变量')
        self.assertIn('set-env', out, '提示里没给持久化的调法')

    def test_check_budget_quiet_when_sufficient(self):
        with mock.patch.object(self.vt, 'http_json',
                               return_value={'generate_timeout_s': 1800.0}):
            buf = io.StringIO()
            # 预算够时只往 stdout 打一行正常信息,stderr 必须干净(测试/脚本调用方才不误判)
            with contextlib.redirect_stderr(buf), contextlib.redirect_stdout(io.StringIO()):
                got = self.vt.check_budget()
        self.assertEqual(got, 1800.0)
        self.assertEqual('', buf.getvalue().strip(), '预算够时不该打警告')

    def test_check_budget_survives_backend_without_field(self):
        """老版本后端不返回这个字段时不能炸 —— 体检是增强,不是新门槛。"""
        with mock.patch.object(self.vt, 'http_json', return_value={}):
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf), contextlib.redirect_stdout(io.StringIO()):
                got = self.vt.check_budget()
        self.assertIsNone(got)
        self.assertEqual('', buf.getvalue().strip())

    def test_generate_503_explains_budget_not_memory(self):
        """503 撞预算时必须给可执行的下一步,而不是原样抛后端文案。"""
        body = (b'{"detail":"TTS generate ran for more than 305s of actual compute time'
                b' and was abandoned - too heavy for the available compute"}')
        err = urllib.error.HTTPError('http://x/generate', 503, 'Service Unavailable',
                                     {}, io.BytesIO(body))
        with mock.patch.object(self.vt.urllib.request, 'urlopen', side_effect=err):
            with self.assertRaises(SystemExit) as cm:
                self.vt.synth('测试', 'a7d55d25', 0.9, 2.0, 3, 32)
        msg = str(cm.exception)
        self.assertIn('执行预算', msg, '没认出这是预算撞线')
        self.assertIn('别立刻重试', msg, '没提醒"被放弃的 job 还占着设备"')
        self.assertIn('OMNIVOICE_GENERATE_TIMEOUT_S', msg, '没给持久化修法')

    def test_other_http_errors_stay_raw(self):
        """非预算类错误不该被套上预算的解释(否则真错误被掩盖)。"""
        err = urllib.error.HTTPError('http://x/generate', 500, 'Boom',
                                     {}, io.BytesIO(b'{"detail":"database is locked"}'))
        with mock.patch.object(self.vt.urllib.request, 'urlopen', side_effect=err):
            with self.assertRaises(SystemExit) as cm:
                self.vt.synth('测试', 'a7d55d25', 0.9, 2.0, 3, 32)
        msg = str(cm.exception)
        self.assertNotIn('执行预算', msg)
        self.assertIn('database is locked', msg)


class TestTrimEdges(unittest.TestCase):
    """2026-10-09:`trim_tail` 扩成 `trim_edges`(**首尾都裁**)。

    ep010 硬实测:只裁尾 → 组音频开头的 0.814s 纯静音被 `split_whole(bounds[0]=0)`
    算进**组内第一句**,第 1 句字幕从 0.000s 就亮、人声 0.814s 才到 = **字幕早 0.81s**。
    group 模式每 ≤3 句一组,**每组开头都吃这一刀** —— 用户"有时候感觉字幕比配音快"。
    """

    def test_trims_head_and_tail_silence(self):
        import array
        import math
        import tempfile
        import wave
        vt = _load()
        sr = 24000
        seg = array.array('h')
        seg += array.array('h', [0] * int(0.60 * sr))                 # 头静音 0.60s
        seg += array.array('h', [int(12000 * math.sin(2 * math.pi * 440 * i / sr))
                                 for i in range(int(1.00 * sr))])     # 人声 1.00s
        seg += array.array('h', [0] * int(0.50 * sr))                 # 尾静音 0.50s
        tmp = tempfile.mkdtemp()
        src = os.path.join(tmp, 'src.wav')
        dst = os.path.join(tmp, 'dst.wav')
        with wave.open(src, 'wb') as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(sr)
            w.writeframes(seg.tobytes())
        vt.trim_edges(vt.ffmpeg_bin(), src, dst)
        with wave.open(dst) as w:
            out = array.array('h')
            out.frombytes(w.readframes(w.getnframes()))
        loud = [i for i, x in enumerate(out) if abs(x) > 300]
        self.assertTrue(loud, 'trim_edges 把内容全裁掉了')
        head = loud[0] / sr
        tail = (len(out) - 1 - loud[-1]) / sr
        self.assertLess(head, 0.08, f'头部静音没裁掉({head:.3f}s 残留)→ 字幕会早于人声出现')
        self.assertLess(tail, 0.08, f'尾部静音没裁掉({tail:.3f}s 残留)')

    def test_cache_generation_bumped(self):
        """改了声学后处理必须 **bump 缓存代际** —— 否则旧 wav 命中,修法等于没上。"""
        src = SCRIPT.read_text(encoding='utf-8')
        self.assertIn('trim2', src, 'cache_key 的代际串没 bump(现应为 trim2)')
        self.assertNotIn('|raw|', src, 'cache_key 还在用旧代际 raw → 旧缓存会命中')

    def test_anchor_window_widened(self):
        """吸附窗太窄 → 语速不匀的句子"吸附失败"退回纯字数估算,这是错位的源头。"""
        import re
        src = SCRIPT.read_text(encoding='utf-8')
        m = re.search(r'def split_whole\([^)]*win=([\d.]+)', src)
        self.assertIsNotNone(m, 'split_whole 的 win 参数不见了')
        self.assertGreaterEqual(float(m.group(1)), 0.8, '组内边界吸附窗又缩回去了')


class TestGroupSeamGap(unittest.TestCase):
    """组间接缝的呼吸补量(2026-10-10 立)—— 依据 `episodes/ep014/review/pause-audit.md`。

    症状:用户反馈「这分组配音会影响到语气吗,我有时候感觉配音在停顿上听起来不舒服」。
    实测(ep014 成片,`silencedetect -38dB d=0.12`,取**跨 cue 边界的静音段全长**):
      组内句间 0.612s(n=13) / **裸组接缝 0.239s(n=6,只有 39%)** / 节拍末 [+0.5] 0.620s(n=5),
      6 处接缝极差仅 0.013s ⇒ 结构性产物,不是模型的选择。
    机理:切片落在静音**中点** ⇒ 组内相邻两句各留一半模型呼吸(实测 = 呼吸 + gap);
      组音频首尾的呼吸被 `trim_edges` 裁平 ⇒ 组间接缝只剩 gap。
      **这是 group × trim_edges 的交互,不是 group 本身的问题**;trim_edges 不能删。
    """

    def test_default_pad_is_wired_into_the_group_join(self):
        import re
        src = SCRIPT.read_text(encoding='utf-8')
        m = re.search(r'GROUP_GAP_PAD_S\s*=\s*([\d.]+)', src)
        self.assertIsNotNone(m, 'GROUP_GAP_PAD_S 不见了(组间接缝的补量没了)')
        self.assertAlmostEqual(
            float(m.group(1)), 0.34, places=2,
            msg='组间呼吸补量默认值变了 —— 换值前先重量:ep014 推导 = 组内可听 0.611s '
                '− gap 0.212s = 0.399s ÷ 1.176(pace 0.85) = 0.34;量法见 runbook §3')
        self.assertIn('a.gap + a.group_gap_pad', src,
                      '组间默认没把呼吸补量加回去(接缝会塌回组内的 39%)')

    def test_cli_switch_exists_for_rollback(self):
        """`0` = 退回旧行为 —— 与 pace / 阈值的「0 = 关闭」同一套约定,单集可回滚。"""
        import re
        src = SCRIPT.read_text(encoding='utf-8')
        self.assertIn("'--group-gap-pad'", src, '命令行开关不见了(没法单集关)')
        self.assertRegex(src, r"--group-gap-pad'[^)]*default=GROUP_GAP_PAD_S",
                         '开关的默认值没接到常量上')

    def test_marker_at_an_existing_cap_boundary_keeps_groups(self):
        """`[+X]` 加/撤在「本来就被 max_per_group 收口」的位置 → 分组与组文本都不变。

        这是**零成本改停顿**的前提:ep014 实测加/撤两版 13 组全等 ⇒ 13 组跨集缓存全命中,
        只重跑 assemble(几秒)而没重合成(≈27 分钟)。动停顿前先跑这个核验,别直接上 `--force`。
        """
        vt = _load()
        sents = [f'第{i}句。' for i in range(9)]
        base = vt.plan_groups(sents, [None] * 9, 3)
        marked = [None] * 9
        marked[3] = 0.5                       # 3 本来就是上限收口处
        self.assertEqual(base, vt.plan_groups(sents, marked, 3),
                         '在已是组边界处加 [+X] 竟然改了分组 —— 零成本前提不成立')
        join = lambda gs: [''.join(sents[i] for i in g) for g in gs]
        self.assertEqual(join(base), join(vt.plan_groups(sents, marked, 3)),
                         '组文本变了 ⇒ 组级缓存会失效(不再是零成本)')

    def test_marker_off_a_boundary_does_change_groups(self):
        """反例:加在**不是**边界的位置就会改分组 —— 别把「零成本」当成普遍规律。"""
        vt = _load()
        sents = [f'第{i}句。' for i in range(9)]
        base = vt.plan_groups(sents, [None] * 9, 3)
        off = [None] * 9
        off[1] = 0.5
        self.assertNotEqual(base, vt.plan_groups(sents, off, 3),
                            '在组内中间加 [+X] 竟然没改分组?那说明 plan_groups 的硬切逻辑坏了')


if __name__ == '__main__':
    unittest.main()
