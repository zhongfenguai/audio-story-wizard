#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""句内静音规整器的**行为**护栏(2026-10-10 立)。

背景:旧实现"从静音段中点往两边删",一旦模型在字尾后吐的杂音块正好压在
中点附近,那块就被**切成半截**,留下半个上升沿 = 新的咔哒声。
用户实测反馈:「规整之后更严重」。

本测试锁两件事:
  1. 删除区**从静音段前部起** —— 语音(前字)逐样本不变,紧贴字尾的杂音块整块被吃掉;
  2. 有人把实现改回"中点删"时立刻判红。
"""
import re
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'scripts'))
import regulate_pauses as R  # noqa: E402

SR = 24000


def _sil(d):
    return np.zeros(int(d * SR), dtype=np.int16)


def _tone(d, f=200, amp=9000):
    t = np.arange(int(d * SR)) / SR
    return (amp * np.sin(2 * np.pi * f * t)).astype(np.int16)


def _noise_pulse(d, amp=3000, seed=0):
    """模拟模型吐的气声/口腔杂音:能量不小(-20dB 级),但**不是浊音**。"""
    rng = np.random.default_rng(seed)
    return (rng.normal(0, amp * 0.4, int(d * SR))).astype(np.int16)


def _max_abs(x, t0, t1):
    a, b = int(t0 * SR), int(t1 * SR)
    seg = x[a:b]
    return int(np.abs(seg).max()) if seg.size else 0


class TestHardBreaks(unittest.TestCase):
    """词组内硬断判据(2026-10-31 ep041 立):深×短×离标点远,三者缺一不可。"""

    def test_mid_phrase_flagged_comma_and_window_edges_exempt(self):
        # 文本 15 个可读字 + 1 逗号 → 逗点估在 7/15 × 2.0s ≈ 0.93s
        text = '我们好像都习惯了，把自己往更高处赶。'
        x = np.concatenate([
            _tone(0.30),    # 0.00-0.30
            _sil(0.12),     # 0.30-0.42 ← 词组中段硬断(0.12s,深) → 必须命中
            _tone(0.48),    # 0.42-0.90
            _sil(0.17),     # 0.90-1.07 ← 贴着估测逗点位(0.93±0.25) → 豁免
            _tone(0.13),    # 1.07-1.20
            _sil(0.03),     # 1.20-1.23 ← 太短(<0.05s,音素过渡) → 不命中
            _tone(0.27),    # 1.23-1.50
            _sil(0.40),     # 1.50-1.90 ← 太长(>0.25s,合法停顿) → 不命中
            _tone(0.10),    # 1.90-2.00
        ])
        hits = R.scan_hard_breaks(x.tobytes(), SR, text=text)
        self.assertEqual([round(h['at_s'], 2) for h in hits], [0.30],
                         f'只该命中词组中段那处硬断,实际:{hits}')
        self.assertLessEqual(hits[0]['min_db'], -45)
        self.assertEqual(hits[0]['band'], 'short')
        # 没有文本就无法豁免标点位,且无标点窗宽 0.02~0.6s → 四处深谷全部进窗
        hits_no_text = R.scan_hard_breaks(x.tobytes(), SR, text='')
        self.assertEqual([round(h['at_s'], 2) for h in hits_no_text], [0.30, 0.90, 1.20, 1.50])

    def test_no_punct_unit_extends_window(self):
        """书名/短句(无标点)没有"合法停顿"的位置:0.27s 深谷必报且换 take;
        同样 0.27s 的谷在有标点单元里超出 short 窗(那是合法停顿的量级)。"""
        x = np.concatenate([_tone(0.30), _sil(0.27), _tone(0.30)])
        hits = R.scan_hard_breaks(x.tobytes(), SR, text='允许一切发生。')
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0]['band'], 'no-punct')
        self.assertEqual(len(R.scan_hard_breaks(
            x.tobytes(), SR, text='我们好像都习惯了，把自己往更高处赶。')), 0)

    def test_window_scales_with_pace(self):
        """配音侧传入的是**变速前**音频:0.85 变速后可听 0.12s = 变速前 0.102s,窗口随之收窄。"""
        x = np.concatenate([_tone(0.30), _sil(0.102), _tone(0.30)])
        self.assertEqual(len(R.scan_hard_breaks(x.tobytes(), SR, pace=1.0)), 1)
        self.assertEqual(len(R.scan_hard_breaks(x.tobytes(), SR, pace=0.85)), 1)
        # 变速前只有 0.015s(可听 0.018s)→ 低于无标点带下限 0.02s(变速前),不该报
        x2 = np.concatenate([_tone(0.30), _sil(0.015), _tone(0.30)])
        self.assertEqual(len(R.scan_hard_breaks(x2.tobytes(), SR, pace=0.85)), 0)


class TestRegulatePauses(unittest.TestCase):

    def _fixture(self):
        """[静0.2][浊音0.6] ← 前字
           ‖ 静0.10 [杂音0.04] 静0.10 [杂音0.04] 静0.80 ‖ ← 1.08s 长"停顿"(内含两块杂音)
           [浊音0.3] ← 下一字
        """
        x = np.concatenate([
            _sil(0.20),
            _tone(0.60),
            _sil(0.10),
            _noise_pulse(0.04, seed=1),
            _sil(0.10),
            _noise_pulse(0.04, seed=2),
            _sil(0.80),
            _tone(0.30),
        ])
        return x

    def test_voice_untouched(self):
        """前字(0~0.80s)必须**逐样本**不变 —— 规整只碰静音里的东西。"""
        x = self._fixture()
        y, _ = R.regulate_pcm_bytes(x.tobytes(), SR, 0.5, 0.30)
        y = np.frombuffer(y, dtype='<i2')
        n = int(0.80 * SR)
        self.assertTrue(np.array_equal(x[:n], y[:n]),
                        '前字被改动了 —— 删除区侵入了语音')

    def test_pulses_eaten_whole(self):
        """两块杂音必须被**整块**吃掉(不留半截上升沿)。"""
        x = self._fixture()
        y, chg = R.regulate_pcm_bytes(x.tobytes(), SR, 0.5, 0.30)
        y = np.frombuffer(y, dtype='<i2')
        self.assertEqual(len(chg), 1, '应只压一处停顿')
        # 规整后:前字结束(0.80) 到 下一字开始 之间应只剩 target 静音,无杂音
        a = int(0.80 * SR)
        rest = int(0.30 * SR)
        self.assertLess(_max_abs(y, 0.80, (a + rest) / SR), 600,
                        '规整后停顿里还残留杂音(脉冲没被整块吃掉)')
        # 下一字仍在:0.80+0.30 之后应出现浊音
        self.assertGreater(_max_abs(y, (a + rest) / SR + 0.02, (a + rest) / SR + 0.10),
                           6000, '下一字被误删')

    def test_length_saved(self):
        """总长缩减量 = (停顿长 − target),与删除位置无关。"""
        x = self._fixture()
        y, _ = R.regulate_pcm_bytes(x.tobytes(), SR, 0.5, 0.30)
        y = np.frombuffer(y, dtype='<i2')
        saved = (len(x) - len(y)) / SR
        self.assertAlmostEqual(saved, 1.08 - 0.30, places=2)

    def test_disabled_when_threshold_zero(self):
        x = self._fixture()
        y, chg = R.regulate_pcm_bytes(x.tobytes(), SR, 0.0, 0.30)
        self.assertEqual(chg, [])
        self.assertEqual(len(y), len(x) * 2)  # bytes 长度不变

    def test_no_midpoint_cut_regression(self):
        """源码级护栏:不许改回"从段中点往两边删"。"""
        src = (ROOT / 'scripts' / 'regulate_pauses.py').read_text(encoding='utf-8')
        code = '\n'.join(l for l in src.splitlines() if not l.lstrip().startswith('#'))
        self.assertNotRegex(code, r'mid\s*-\s*drop\s*//\s*2',
                            '删除区又回到"中点删"了 —— 会把字尾后的杂音块切成半截')
        self.assertIn('start = a', code, '删除区起点应锚在静音段前部(a)')
        # 文档里必须写明这条规则(防"代码改了文档没改")
        self.assertIn('从静音段前部起删', src, '没写 v2 规则,下一个改的人会重蹈覆辙')


if __name__ == '__main__':
    unittest.main()
