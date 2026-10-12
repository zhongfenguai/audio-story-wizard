#!/usr/bin/env python3
"""坑 1 的回归测试:`src: local(...)` 解析失败必须被抓出来(这是 lint 的盲区)。

覆盖三层:
1. 纯函数层——解析 @font-face、按规范键(全称 + PostScript 名)判定,用注入的字体库,不依赖本机字体;
2. CLI 层——真实跑脚本,验证退出码与 JSON 输出;
3. 本机集成层——macOS 上有 Songti 时,验证"族名匹配不到、PostScript 名能匹配到"这一实测结论。
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHECKER = ROOT / "scripts" / "check_font_face_local.py"

# 与 macOS 实测值一致:族名 / 全称 / PostScript 名三者互不相同
SONGTI = {"family": ["Songti SC"], "full": ["Songti SC Regular"], "ps": ["STSongti-SC-Regular"]}
SONGTI_BOLD = {"family": ["Songti SC"], "full": ["Songti SC Bold"], "ps": ["STSongti-SC-Bold"]}
TEST_DB = [SONGTI, SONGTI_BOLD]


def load_checker():
    spec = importlib.util.spec_from_file_location("check_font_face_local", CHECKER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestFontFaceParsing(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_checker()

    def test_parses_locals_urls_and_family(self):
        css = """
        @font-face { font-family: "Songti SC"; font-weight: 400;
          src: local("STSongti-SC-Regular"), local('Songti SC Regular'); }
        @font-face { font-family: "Web"; src: url(fonts/web.woff2) format("woff2"), local(MyFont-PS); }
        """
        faces = self.mod.parse_font_faces(css, "a.html")
        self.assertEqual(len(faces), 2)
        self.assertEqual(faces[0]["family"], "Songti SC")
        self.assertEqual(faces[0]["locals"], ["STSongti-SC-Regular", "Songti SC Regular"])
        self.assertEqual(faces[0]["urls"], [])
        # 无引号的 local() 标识符与 url() 也要能认出来
        self.assertEqual(faces[1]["locals"], ["MyFont-PS"])
        self.assertEqual(faces[1]["urls"], ["fonts/web.woff2"])

    def test_ignores_blocks_without_src(self):
        faces = self.mod.parse_font_faces(
            "@font-face { font-family: 'X'; } @font-face { font-family: 'Y'; src: local('Y'); }"
        )
        self.assertEqual([f["family"] for f in faces], ["Y"])


class TestLocalResolution(unittest.TestCase):
    """坑 1 的核心断言:族名匹配不到,全称/PostScript 名才匹配得到。"""

    @classmethod
    def setUpClass(cls):
        cls.mod = load_checker()
        cls.keys, cls.suggestions = cls.mod.build_index(TEST_DB)

    def run_check(self, css):
        faces = self.mod.parse_font_faces(css)
        return self.mod.check_faces(faces, self.keys, self.suggestions)

    def test_family_name_only_is_an_error(self):
        """踩坑写法:只写族名 → lint 会放过,这里必须报 error。"""
        findings = self.run_check('@font-face { font-family: "Songti SC"; src: local("Songti SC"); }')
        self.assertEqual(len(findings), 1)
        self.assertEqual(findings[0]["severity"], "error")
        self.assertEqual(findings[0]["family_only"], ["Songti SC"])
        self.assertTrue(findings[0]["hints"], "应给出该族的全称/PostScript 名建议")
        self.assertIn("STSongti-SC-Regular", findings[0]["hints"][0])

    def test_postscript_name_resolves(self):
        self.assertEqual(
            self.run_check('@font-face { font-family: "Songti SC"; src: local("STSongti-SC-Regular"); }'), []
        )

    def test_full_name_resolves(self):
        self.assertEqual(
            self.run_check('@font-face { font-family: "Songti SC"; src: local("Songti SC Regular"); }'), []
        )

    def test_case_insensitive(self):
        self.assertEqual(
            self.run_check('@font-face { font-family: "Songti SC"; src: local("stsongti-sc-regular"); }'), []
        )

    def test_one_hit_in_chain_is_enough(self):
        """真实工程的写法:回退链里第一项命中即可。"""
        css = ('@font-face { font-family: "Songti SC"; font-weight: 400;'
               ' src: local("STSongti-SC-Regular"), local("Songti SC Regular"), local("Songti SC"); }')
        self.assertEqual(self.run_check(css), [])

    def test_url_fallback_downgrades_to_warning(self):
        findings = self.run_check(
            '@font-face { font-family: "Web"; src: local("NotInstalled"), url(fonts/web.woff2); }'
        )
        self.assertEqual([f["severity"] for f in findings], ["warn"])


class TestCheckerCli(unittest.TestCase):
    def test_cli_fails_on_family_name_and_passes_on_postscript(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "fonts.json"
            db.write_text(json.dumps(TEST_DB), encoding="utf-8")
            project = Path(tmp) / "comp"
            project.mkdir()
            bad = project / "bad.html"
            bad.write_text('@font-face { font-family: "Songti SC"; src: local("Songti SC"); }', "utf-8")
            good = project / "good.html"
            good.write_text(
                '@font-face { font-family: "Songti SC"; src: local("STSongti-SC-Regular"); }', "utf-8"
            )

            result = subprocess.run(
                [sys.executable, str(CHECKER), str(project), "--json", "--font-json", str(db)],
                capture_output=True, text=True,
            )
            payload = json.loads(result.stdout)
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertFalse(payload["ok"])
            self.assertEqual([f["source"] for f in payload["findings"]], [str(bad)])

            bad.unlink()
            result = subprocess.run(
                [sys.executable, str(CHECKER), str(project), "--font-json", str(db)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("OK", result.stdout)

    def test_missing_path_exits_2(self):
        result = subprocess.run(
            [sys.executable, str(CHECKER), "/nonexistent/hf-project"], capture_output=True, text=True
        )
        self.assertEqual(result.returncode, 2)


class TestRealFontDatabase(unittest.TestCase):
    """本机集成:验证坑 1 的实测结论(缺字体库时跳过,不谎报通过)。"""

    @classmethod
    def setUpClass(cls):
        cls.mod = load_checker()
        cls.fonts, cls.source = cls.mod.load_font_database()

    def test_songti_family_name_fails_but_postscript_name_works(self):
        if not self.fonts:
            self.skipTest(f"无可用字体库:{self.source}")
        ps_names = {n.casefold() for f in self.fonts for n in (f.get("ps") or [])}
        if "stsongti-sc-regular" not in ps_names:
            self.skipTest("本机没有 Songti SC,跳过")

        keys, suggestions = self.mod.build_index(self.fonts)
        faces = self.mod.parse_font_faces(
            '@font-face { font-family: "Songti SC"; src: local("Songti SC"); }'
        )
        findings = self.mod.check_faces(faces, keys, suggestions)
        self.assertEqual(len(findings), 1, "族名竟然匹配上了?规范结论需要重新核实")
        self.assertIn("STSongti-SC-Regular",
                      " ".join(findings[0]["hints"]), "建议里应出现真实 PostScript 名")


if __name__ == "__main__":
    unittest.main(verbosity=2)
