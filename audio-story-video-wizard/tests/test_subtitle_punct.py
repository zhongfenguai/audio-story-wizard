"""字幕标点剥离口径 —— 破折号必须像逗号一样在**剥离层**处理,别动分句层。

2026-10-11 用户反馈「字幕有好几个 -- 这个是什么」:ep017 成片里出现 4 处破折号,
其中一处还被劈成两半(「可这本书替她回去了—」 / 「—往后你我翻开它」)。

修法只落在一处:`stripCuePunct` 把破折号剥掉(em/en dash 与连续 ≥2 个半角连字符 → 空格)。
劈成两半的那两行,各自把半截破折号剥掉后就是干净文本,不需要动分句。

🔴 **别去改 `splitChineseCue` 把破折号归一成逗号**(走过这条错路,已回退):
`subtitles/*.en.json` 是**按索引**对齐中文 cue 的(只校验条数相等)。破折号→逗号会改变
贪心合并的边界(「而我的周末，」+「一个都没有，」 合并成一句,「闹钟关了」独立),
条数恰好不变 ⇒ 条数校验照样通过,但中英文**整体错位**(英文 "I get zero" 挂到了
「闹钟关了」下面)。剥离层不动字符数 ⇒ 分句边界与时间轴一个都不变。
"""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COMMANDS = ROOT / 'cli' / 'lib' / 'commands.mjs'
MEDIA = ROOT / 'cli' / 'lib' / 'media.mjs'


class TestDashStrippedInCue(unittest.TestCase):
    """烧字幕层:破折号必须被剥掉,且不能吃掉词内连字符。"""

    def test_strip_covers_em_dash(self):
        s = COMMANDS.read_text(encoding='utf-8')
        self.assertIn("t.replace(/[—–―]+|-{2,}/g, ' ')", s,
                      'stripCuePunct 缺少破折号剥离')

    def test_hyphen_inside_word_kept(self):
        """`-{2,}` 只吃连续两个以上:well-known / 1975-1985 里的单个连字符要留住。"""
        s = COMMANDS.read_text(encoding='utf-8')
        self.assertNotIn("t.replace(/[-—–―]/g", s,
                         '不能把单个半角连字符也剥掉(会破坏英文词内连字符)')

    def test_strip_runs_before_burn(self):
        """剥离必须作用在写 srt/ass 之前,且中英两侧都走。"""
        s = COMMANDS.read_text(encoding='utf-8')
        self.assertIn('zh: stripCuePunct(cue.text)', s)
        # 2026-10-12 英文改在 cues 之后按 at/zh 锚对齐时剥(见 alignEnglishByZh)，
        # 旧写法 `en: english ? stripCuePunct(english[i], true)` 已随那次修复消失。
        self.assertIn("c.en = stripCuePunct(aligned.en[i] || '', true)", s)


class TestSplitLayerUntouched(unittest.TestCase):
    """🔴 分句层不许碰破折号 —— 碰了就会静默错位中英对照(只按条数校验,抓不到)。"""

    def test_split_does_not_rewrite_dash(self):
        s = MEDIA.read_text(encoding='utf-8')
        idx = s.index('export function splitChineseCue')
        body = s[idx:idx + 700]
        self.assertIn("String(text).replace(/\\s+/g, '').trim()", body,
                      'splitChineseCue 的清洗只该压空白,不该改标点')
        self.assertNotIn('—', body,
                         'splitChineseCue 里不该出现破折号归一(会把中英对照错位)')

    def test_break_chars_unchanged(self):
        """破折号更不能进 BREAK_AT:那只会在第一个「—」后断,第二半照样挂到下一句开头。"""
        s = MEDIA.read_text(encoding='utf-8')
        self.assertIn('const BREAK_AT = /[，、,]/;', s)


class TestCheckJudge(unittest.TestCase):
    """`glm check` 判据 ②b:残留破折号是 error(与残留引号同级)。"""

    def test_judge_present_and_is_error(self):
        s = COMMANDS.read_text(encoding='utf-8')
        self.assertIn('字幕残留破折号', s, '缺少「字幕残留破折号」判据')
        idx = s.index('字幕残留破折号')
        window = s[max(0, idx - 700):idx]
        self.assertIn('errors.push', window,
                      '残留破折号必须是 error(半截破折号是肉眼可见的破绽,不能只告警)')
        self.assertIn('const dashed = subTiming.filter', window,
                      '判据要扫 subTiming 的中英两侧')


if __name__ == '__main__':
    unittest.main(verbosity=2)
