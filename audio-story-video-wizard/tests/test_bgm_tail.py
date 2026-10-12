"""BGM 留白段「去人声」+ 提前淡出的不变式测试。

2026-10-08 ep009:垫底乐 old-old-love-1038 自带人声哼唱,旁白一停它就独奏露出来
(用户听到的结尾"呵呵")。用户明确要求**保留这首曲子**,所以只能在混音层解决。

试过两条错路,别再走:
  * 换曲 —— 用户要的就是这首。
  * 挪起点(offset)—— 让结尾落进"人声带占比最低"的窗口。实测 offset 3.0s 只把哼唱
    从 -28.9dB 压到 -29.8dB:占比 54%→34% 好看,但那段整体能量也低,**绝对电平没降**。
  * 只切中频 —— 这首**全频段**都有 2~6Hz 起伏(连 6-16kHz 都有 -2.5dB),光切
    300~3000Hz 只削 12dB,压不住。

落地 = 两招叠加:
  1. 旁白落完后切掉 300~3000Hz(保留低频厚度 + 高频空气,音乐还在);
  2. 淡出起点从「片尾往前 2.5s」挪到「旁白落完往前 lead 秒」—— 默认起点比旁白落完
     **晚** 0.8s,那 0.8s 正是独奏暴露窗口。
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'cli' / 'lib' / 'commands.mjs'


def _src():
    return SRC.read_text(encoding='utf-8')


class TestTailDevoice(unittest.TestCase):
    """能力必须存在:配置 tail_devoice 时走带阻分支。"""

    def test_devoice_branch_present(self):
        s = _src()
        self.assertIn('tail_devoice', s, '缺少 tail_devoice 配置读取')
        self.assertIn('highpass', s, '缺少 highpass 分支(切中频的上半段)')
        self.assertIn('lowpass', s, '缺少 lowpass 分支(切中频的下半段)')
        # 两路必须合并回单路,否则只留高频或只留低频
        self.assertIn('dvnotch', s, '缺少带阻合并标签')

    def test_devoice_is_opt_in(self):
        """不配 tail_devoice 时必须走原来的单路,老集行为不能变。"""
        s = _src()
        self.assertRegex(s, r'const dvOn\s*=\s*!!dvBand',
                         'dvOn 必须由「有没有配 devoice」决定,不能恒为真')
        self.assertIn('} else {', s, '缺少未启用 devoice 时的原路径分支')

    def test_crossfade_at_narration_end(self):
        """交叉点必须在旁白落完处 —— 末句期间一个音符都不能动。"""
        s = _src()
        self.assertIn('const dvAt = total - start', s,
                      '交叉点应取「旁白落完」相对段内的时间')


class TestTailFadeLead(unittest.TestCase):
    """淡出提前量:默认起点比旁白落完晚 0.8s,那 0.8s 就是暴露窗口。"""

    def test_fade_start_uses_lead(self):
        s = _src()
        self.assertIn('tail_fade_lead', s, '缺少 tail_fade_lead 配置读取')
        self.assertIn('tail_fade_dur', s, '缺少 tail_fade_dur 配置读取')
        self.assertRegex(s, r'foutSt\s*=\s*Math\.max\(0,\s*Math\.min\(dur - 0\.05,\s*total - fadeLead - start\)\)',
                         '启用 lead 时淡出起点必须挪到「旁白落完 - lead」')

    def test_both_branches_use_foutSt(self):
        """devoice 分支和普通分支都要用 foutSt —— 只改一处会两边行为不一致。"""
        s = _src()
        n = len(re.findall(r'afade=t=out:st=\$\{foutSt\.toFixed\(3\)\}', s))
        self.assertEqual(n, 2, f'应有 2 处淡出用 foutSt,实际 {n} 处')
        self.assertNotIn('afade=t=out:st=${Math.max(0, dur - fout)', s,
                         '还有分支在用旧的「段尾 - fout」起点')

    def test_lead_only_applies_to_tail_segment(self):
        """提前淡出只能作用于覆盖到片尾的那一段,别把中间段也提前掐掉。"""
        s = _src()
        self.assertIn('isTailSeg', s, '缺少「是否尾段」判定')


class TestGapBedLevel(unittest.TestCase):
    """句间垫乐体检:ep017/ep018 建集漏抄整个 `audio:` 段 ⇒ 全片无垫乐、句间死寂,

    而当时 `glm check` 一条都不报(旧判据都假定"已经有 BGM")。判据 = 句间间隙的全频段
    绝对电平取中位,阈值 -45dBFS —— BGM 铺着实测 -22.7~-27.1,没配垫乐实测 -91,两侧余量都大。
    """

    def test_gap_bed_judge_present(self):
        s = _src()
        self.assertIn('句间垫乐体检', s, '缺少句间垫乐体检判据')
        # 必须用**全频段**:卡在人声频段会漏掉"有垫乐但只有低频"的情况
        self.assertIn('measureBandLevel(target, g.from + 0.08', s,
                      '句间垫乐要按「间隙起点 + 0.08s」起测')
        self.assertIn('20, 20000', s, '句间垫乐必须测全频段(20~20000Hz)')

    def test_threshold_and_statistic(self):
        """阈值 -45dBFS + 取中位:不能用"最长间隙"或"最小值"代替。"""
        s = _src()
        self.assertIn('mid < -45', s, '阈值应为 -45dBFS')
        self.assertIn('中位', s, '判据说明里要写明取中位')
        self.assertNotIn('gap.len > gapMax', s, '别退回"只看最长间隙"的写法')

    def test_gap_floor_excludes_intra_sentence_pauses(self):
        """只统计真间隙(>0.35s):组内模型呼吸(~0.2s)不该参与统计。"""
        s = _src()
        self.assertIn('if (g > 0.35)', s, '间隙下限应为 0.35s')


if __name__ == '__main__':
    unittest.main(verbosity=2)
