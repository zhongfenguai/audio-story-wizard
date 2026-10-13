"""发布合规证据必须落盘 —— 点完发布就再也读不到编辑页表单了。

2026-10-08 的实案:标题空了 N 集没人发现、ep007 话题半成品发出去了,根因都是
「回读做了,但只打在终端」。日志会划走,产物才是证据。
"""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent / 'douyin-autopublish'
PUBLISH = ROOT / 'publish.cjs'
DO_PUBLISH = ROOT / 'do_publish.cjs'


def _read(p):
    if not p.exists():
        raise unittest.SkipTest(f'找不到 {p}')
    return p.read_text(encoding='utf-8')


class TestComplianceEvidence(unittest.TestCase):
    FIELDS = ['title', 'aiDeclare', 'tags', 'collection']

    def test_publish_writes_form_check(self):
        src = _read(PUBLISH)
        self.assertIn("form_check.json", src, 'publish.cjs 不再落 form_check.json —— 合规回读又只剩终端日志')
        anchor = "path.join(OUT, 'form_check.json')"
        self.assertIn(anchor, src, 'form_check.json 的写入点没了(改成别的落盘方式了?那同步改这条判据)')
        payload = src[src.index('const evidence = {'):src.index(anchor)]
        for f in self.FIELDS:
            self.assertIn(f, payload, f'form_check.json 缺 {f} 字段')

    def test_do_publish_merges_evidence(self):
        src = _read(DO_PUBLISH)
        self.assertIn('form_check.json', src, 'do_publish.cjs 没读 form_check.json')
        block = src[src.index('publish_result.json'):]
        for f in ['compliance', 'complianceGap']:
            self.assertIn(f, block, f'publish_result.json 缺 {f} —— 发布结果里看不到合规证据')
        self.assertIn('COMPLIANCE_EVIDENCE_GAP', src, '缺证据时没出声(缺 COMPLIANCE_EVIDENCE_GAP)')


if __name__ == '__main__':
    unittest.main()
