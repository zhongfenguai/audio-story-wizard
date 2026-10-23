"""BGM 曲库与解析规则的契约测试。

实现在 node 侧（tests/test_bgm_lib.mjs，用真实 manifest 与临时 yaml 断言），
这里只负责让它进入 `pytest tests/` 的全量回归 —— 否则新代码写了测试也没人跑，
"416 项全绿"依然证明不了这次改动是对的（2026-10-23 审查的原话）。
"""
import shutil
import subprocess
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


@unittest.skipUnless(shutil.which('node'), '需要 node')
class TestBgmLib(unittest.TestCase):
    def test_bgm_lib_suite(self):
        result = subprocess.run(
            ['node', str(HERE / 'test_bgm_lib.mjs')],
            cwd=ROOT, capture_output=True, text=True, timeout=120,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('# fail 0', result.stdout)


if __name__ == '__main__':
    unittest.main()
