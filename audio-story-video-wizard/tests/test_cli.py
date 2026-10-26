#!/usr/bin/env python3
"""L1 CLI(glm)回归测试:入口可用、幂等建项、预算推导、门控拦截、YAML 往返。"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GLM = ROOT / "cli" / "glm.mjs"
YAML_MODULE = ROOT / "cli" / "lib" / "yaml.mjs"
NODE = shutil.which("node")

SAMPLE_YAML = """\
# 注释应被忽略
episode: ep003
duration_s: 54
wpm: 250.5     # 行尾注释
ratios: [1.05, 1.12]
publish:
  tags: [好书分享, 治愈]
  window: "12:00-14:30"
  enabled: true
book:
  name: 我的阿勒泰
  author: ""
empty_note: null
"""


def run_glm(args, cwd):
    return subprocess.run(
        [NODE, str(GLM), *args], cwd=str(cwd), capture_output=True, text=True,
    )


@unittest.skipUnless(NODE, "需要 node 才能测 L1 CLI")
class TestCliEntry(unittest.TestCase):
    def test_help_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = run_glm(["help"], tmp)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("glm", result.stdout)
            self.assertIn("bench", result.stdout)

    def test_unknown_command_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = run_glm(["nonsense"], tmp)
            self.assertNotEqual(result.returncode, 0)

    def test_status_outside_project_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = run_glm(["status"], tmp)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("glm init", result.stderr)


@unittest.skipUnless(NODE, "需要 node 才能测 L1 CLI")
class TestCliInitAndConfig(unittest.TestCase):
    def test_init_creates_state_episode_and_dirs(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep003"
            result = run_glm(["init", str(project), "--title", "第三集", "--duration", "54"], tmp)
            self.assertEqual(result.returncode, 0, result.stderr)

            state_file = project / "PROJECT_STATE.json"
            episode_file = project / "episode.yaml"
            self.assertTrue(state_file.exists(), "未生成 PROJECT_STATE.json")
            self.assertTrue(episode_file.exists(), "未生成 episode.yaml")

            state = json.loads(state_file.read_text(encoding="utf-8"))
            self.assertEqual(state["current_stage"], "START")
            self.assertEqual(state["host"]["name"], "dsh")
            for rel in ("audio", "visual", "subtitles", "review", "renders", "writing-pack"):
                self.assertTrue((project / rel).is_dir(), f"缺目录:{rel}")

    def test_init_is_idempotent_about_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep003"
            first = run_glm(["init", str(project), "--title", "第三集"], tmp)
            self.assertEqual(first.returncode, 0, first.stderr)
            before = (project / "PROJECT_STATE.json").read_text(encoding="utf-8")
            second = run_glm(["init", str(project), "--title", "第三集"], tmp)
            self.assertNotEqual(second.returncode, 0, "重跑 init 不应覆盖已有状态")
            after = (project / "PROJECT_STATE.json").read_text(encoding="utf-8")
            self.assertEqual(before, after, "被拒绝的 init 不该改动状态文件")

    def test_config_json_matches_budget_formula(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep"
            run_glm(["init", str(project), "--title", "T", "--duration", "54"], tmp)
            result = run_glm(["config", "--json"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result.stdout)
            derived = payload["derived"]
            wpm = payload["episode"]["wpm"]
            expected = round(54 / 60 * wpm)
            self.assertEqual(derived["char_budget"], expected)
            self.assertEqual(derived["beats"], 5)
            self.assertEqual(derived["images"], payload["episode"]["visual"]["images"])
            self.assertEqual(derived["warnings"], [], "默认参数不该触发区间告警")

    def test_init_default_duration_and_template(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep"
            run_glm(["init", str(project), "--title", "T"], tmp)
            result = run_glm(["config", "--json"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result.stdout)
            self.assertEqual(payload["episode"]["duration_s"], 65)
            self.assertEqual(payload["episode"]["script"]["template"], "book-label")
            self.assertEqual(payload["derived"]["char_budget"], round(65 / 60 * payload["episode"]["wpm"]))
            self.assertEqual(payload["derived"]["beats"], 5)

    def test_init_randomizes_bgm_and_writes_calibration(self):
        manifest = json.loads((ROOT / "assets" / "bgm" / "manifest.json").read_text(encoding="utf-8"))
        refs = {t.get("track_ref") for t in manifest["tracks"]}
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep"
            result = run_glm(["init", str(project), "--title", "T"], tmp)
            self.assertEqual(result.returncode, 0, result.stderr)
            ep = json.loads(run_glm(["config", "--json"], project).stdout)["episode"]
            bgm = ep["audio"]["bgm"]
            self.assertIn(bgm["track"], refs, "init 应写入随机曲目")
            self.assertIn("ritual_swell_db", bgm)
            self.assertIn("ritual_flash_boost_db", bgm)
            self.assertIn(ep["audio"]["peak_tamer_threshold_db"], (-4, -6.5))

        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep"
            result = run_glm(["init", str(project), "--title", "T", "--no-random-bgm"], tmp)
            self.assertEqual(result.returncode, 0, result.stderr)
            ep = json.loads(run_glm(["config", "--json"], project).stdout)["episode"]
            self.assertEqual(ep["audio"]["bgm"]["track"], "old-old-love-1038.mp3")
            self.assertEqual(ep["audio"]["bgm"]["ritual_swell_db"], 0)
            self.assertEqual(ep["audio"]["bgm"]["ritual_flash_boost_db"], 0)
            self.assertEqual(ep["audio"]["peak_tamer_threshold_db"], -4)

    def test_out_of_band_duration_warns(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep"
            run_glm(["init", str(project), "--title", "T", "--duration", "20"], tmp)
            result = run_glm(["config", "--json"], project)
            derived = json.loads(result.stdout)["derived"]
            self.assertTrue(derived["warnings"], "20 秒应触发超出已验证区间的告警")


@unittest.skipUnless(NODE, "需要 node 才能测 L1 CLI")
class TestCliGates(unittest.TestCase):
    def _init(self, tmp):
        project = Path(tmp) / "ep"
        run_glm(["init", str(project), "--title", "T"], tmp)
        return project

    def test_advance_blocks_without_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = self._init(tmp)
            result = run_glm(["advance", "--to", "VOICE"], project)
            self.assertEqual(result.returncode, 3, f"应被门控拦截,实际 {result.returncode}")
            self.assertIn("GATE BLOCKED", result.stderr)
            state = json.loads((project / "PROJECT_STATE.json").read_text(encoding="utf-8"))
            self.assertEqual(state["current_stage"], "START", "被拦截后不应改阶段")

    def test_advance_allows_after_confirmation(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = self._init(tmp)
            run_glm(["advance", "--to", "BENCHMARKS", "--closing-status", "已确认",
                     "--note", "START 实测完成"], project)
            step = run_glm(["advance", "--to", "WRITING_PACK", "--closing-status", "已确认",
                            "--note", "对标角色已确认"], project)
            self.assertEqual(step.returncode, 0, step.stderr)
            state = json.loads((project / "PROJECT_STATE.json").read_text(encoding="utf-8"))
            self.assertEqual(state["current_stage"], "WRITING_PACK")
            confirmed = {h["stage"] for h in state["stage_history"] if h["status"] == "已确认"}
            self.assertIn("BENCHMARKS", confirmed)

    def test_status_reports_gate_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = self._init(tmp)
            result = run_glm(["status"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("硬门控", result.stdout)
            self.assertIn("BENCHMARKS", result.stdout)


@unittest.skipUnless(NODE, "需要 node 才能跑 YAML 往返")
class TestYamlSubset(unittest.TestCase):
    def test_roundtrip_preserves_structure(self):
        script = f"""
import {{ parseYaml, stringifyYaml }} from {json.dumps(YAML_MODULE.as_uri())};
const first = parseYaml({json.dumps(SAMPLE_YAML)});
const again = parseYaml(stringifyYaml(first));
if (JSON.stringify(first) !== JSON.stringify(again)) {{
  console.error('ROUNDTRIP_MISMATCH', JSON.stringify(first), JSON.stringify(again));
  process.exit(1);
}}
console.log(JSON.stringify(first));
"""
        result = subprocess.run(
            [NODE, "--input-type=module", "-e", script],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        parsed = json.loads(result.stdout)
        self.assertEqual(parsed["episode"], "ep003")
        self.assertEqual(parsed["duration_s"], 54)
        self.assertEqual(parsed["wpm"], 250.5, "行尾注释不该污染数字")
        self.assertEqual(parsed["ratios"], [1.05, 1.12])
        self.assertEqual(parsed["publish"]["tags"], ["好书分享", "治愈"])
        self.assertEqual(parsed["publish"]["window"], "12:00-14:30")
        self.assertIs(parsed["publish"]["enabled"], True)
        self.assertEqual(parsed["book"]["name"], "我的阿勒泰")
        self.assertEqual(parsed["book"]["author"], "", "空串不该变成 null")
        self.assertIsNone(parsed["empty_note"])


@unittest.skipUnless(NODE, "需要 node 才能跑 YAML 往返")
class TestBuildTags(unittest.TestCase):
    """标签框架(2026-10-10 立;2026-10-24 晚对齐对标账号A:固定四词+书名,作者名撤出;老格式整串 tags 原样尊重)。"""

    def _run(self, episode_obj):
        script = f"""
import {{ buildTags }} from {json.dumps((ROOT / "cli" / "lib" / "project.mjs").as_uri())};
console.log(JSON.stringify(buildTags({json.dumps(episode_obj, ensure_ascii=False)})));
"""
        result = subprocess.run(
            [NODE, "--input-type=module", "-e", script],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_slots_with_book_autobring(self):
        tags = self._run({
            "publish": {"tags_classify": ["好书分享"], "tags_exp": ["治愈"]},
            "book": {"name": "小王子", "author": "圣埃克苏佩里"},
        })
        self.assertEqual(tags, ["好书分享", "治愈", "小王子"],
                         "2026-10-24 对齐:作者名撤出话题,不再由 book.author 带出")

    def test_dedup_when_exp_equals_book(self):
        tags = self._run({
            "publish": {"tags_classify": ["好书分享"], "tags_exp": ["治愈", "小王子"]},
            "book": {"name": "小王子", "author": ""},
        })
        self.assertEqual(tags, ["好书分享", "治愈", "小王子"], "书名重复要被去重;作者空串不进")

    def test_legacy_full_tags_respected(self):
        legacy = ["文字的力量", "汪曾祺", "人间草木", "好书分享"]
        tags = self._run({
            "publish": {"tags": legacy, "tags_classify": ["不该出现"]},
            "book": {"name": "人间草木", "author": "汪曾祺"},
        })
        self.assertEqual(tags, legacy, "手写整串 publish.tags = 老格式,原样尊重不重排")

    def test_empty_book_no_empty_entries(self):
        tags = self._run({"publish": {}, "book": {"name": "", "author": ""}})
        self.assertEqual(tags, ["读书分享", "文字共鸣", "文学", "情感共鸣"],
                         "无书时退到框架默认固定四词(与 copy.cjs 固定词同源),无空串")


@unittest.skipUnless(NODE, "需要 node 才能测 L1 CLI")
class TestInitTagScaffold(unittest.TestCase):
    def test_init_writes_slot_keys_not_full_tags(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "ep"
            result = run_glm(["init", str(project), "--title", "T", "--duration", "54"], tmp)
            self.assertEqual(result.returncode, 0, result.stderr)
            text = (project / "episode.yaml").read_text(encoding="utf-8")
            self.assertIn("tags_classify", text)
            self.assertIn("tags_exp", text)
            self.assertNotRegex(text, r"^\s+tags:\s*\[", "新脚手架不该再写整串 publish.tags")


@unittest.skipUnless(NODE, "需要 node 才能测 L1 CLI")
class TestVoicePace(unittest.TestCase):
    """applyVoicePace(2026-10-10 语速沉淀):mp3 放慢 + srt/timing 时间轴同步缩放。"""

    DRIVER = """\
import { applyVoicePace } from '__COMMANDS_URI__';
import { ffmpeg, probe, parseSrt } from '__MEDIA_URI__';
import fs from 'node:fs';
const dir = process.env.PACE_TD;
const mp3 = `${dir}/a.mp3`, srt = `${dir}/a.srt`, timing = `${dir}/a.timing.json`;
ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'libmp3lame', '-q:a', '3', mp3]);
fs.writeFileSync(srt,
  '1\\n00:00:00,000 --> 00:00:01,000\\n你好世界\\n\\n2\\n00:00:01,200 --> 00:00:02,000\\n再见\\n');
const applied = applyVoicePace(mp3, srt, timing, Number(process.env.PACE), { info() {} });
const dur = probe(mp3).duration;
const cues = parseSrt(fs.readFileSync(srt, 'utf8'));
const off = applyVoicePace(mp3, srt, timing, 1, { info() {} });
console.log(JSON.stringify({ applied, dur, cues, off }));
"""

    def _run_driver(self, td, pace):
        import os
        driver = Path(td) / "driver.mjs"
        commands = (ROOT / "cli" / "lib" / "commands.mjs").resolve()
        media = (ROOT / "cli" / "lib" / "media.mjs").resolve()
        code = (self.DRIVER
                .replace("__COMMANDS_URI__", commands.as_uri())
                .replace("__MEDIA_URI__", media.as_uri()))
        driver.write_text(code, encoding="utf-8")
        env = dict(os.environ, PACE_TD=str(td), PACE=str(pace))
        return subprocess.run([NODE, str(driver)], capture_output=True, text=True,
                              env=env, cwd=str(ROOT))

    def test_pace_slows_media_and_scales_timeline(self):
        with tempfile.TemporaryDirectory() as td:
            r = self._run_driver(td, 0.5)
            self.assertEqual(r.returncode, 0, r.stderr)
            out = json.loads(r.stdout)
            self.assertTrue(out["applied"])
            # 2s 音频 × 1/0.5 = 4s
            self.assertAlmostEqual(out["dur"], 4.0, delta=0.4)
            # srt/timing 时间戳同步 ×2
            self.assertAlmostEqual(out["cues"][0]["end"], 2.0, delta=1e-6)
            self.assertAlmostEqual(out["cues"][1]["start"], 2.4, delta=1e-6)
            self.assertAlmostEqual(out["cues"][1]["end"], 4.0, delta=1e-6)

    def test_pace_off_is_noop(self):
        """pace=1(或 0)= 显式关闭,一个字节都不动。"""
        with tempfile.TemporaryDirectory() as td:
            r = self._run_driver(td, 1)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertFalse(json.loads(r.stdout)["off"])


@unittest.skipUnless(NODE, "需要 node 才能跑 SCRIPT.md 解析")
class TestScriptCommentsNotNarration(unittest.TestCase):
    """2026-10-10 ep014 踩坑:HTML 注释写在 `### 节拍 N` 段内会被当旁白读出来。

    旧行为:plainText() 只剥 markdown 装饰 → 注释原文进 TTS(356 字 → 444 字 / 26 句 → 32 句,
    静默失败,白跑 5 分钟配音)。修法:plainText 兜底剥离 + validateScript 提醒注释该放哪儿。
    """

    SCRIPT = """\
## 发布信息(不进旁白)

- 标题:测试

## 旁白

<!-- 预算:10 字 -->

### 节拍 1 · 开场钩子
坟前,他拉起《梁祝》。今天分享的是测试。[+0.5]

<!-- 这段注释写在节拍段内 —— 旧实现会把它读出来 -->

### 节拍 2 · 情绪落点
你上次说等等,是跟谁说的?
"""

    def _run(self):
        script = f"""
import {{ parseScript, validateScript }} from {json.dumps((ROOT / "cli" / "lib" / "text.mjs").as_uri())};
const s = parseScript({json.dumps(self.SCRIPT, ensure_ascii=False)});
const v = validateScript(s, {{ beats: 2 }}, {{ beats: 2, char_budget: 10 }});
console.log(JSON.stringify({{ narration: s.narration, warnings: v.warnings, errors: v.errors }}));
"""
        r = subprocess.run([NODE, "--input-type=module", "-e", script],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    def test_comment_is_not_narration(self):
        out = self._run()
        # 段内注释不得进旁白
        self.assertNotIn("旧实现会把它读出来", out["narration"])
        self.assertNotIn("预算", out["narration"])
        # 节拍外的注释同样不进去(骨架自带的那条预算注释)
        self.assertIn("坟前,他拉起《梁祝》。", out["narration"])
        self.assertIn("你上次说等等,是跟谁说的?", out["narration"])

    def test_surfaces_warning_so_comment_is_not_silent(self):
        out = self._run()
        self.assertTrue(
            any("HTML 注释" in w for w in out["warnings"]),
            f'段内注释没被提醒 —— 作者不会知道注释没生效:{out["warnings"]}',
        )
        self.assertFalse([e for e in out["errors"] if "注释" in e],
                         "注释只该提醒,不该挡稿")


if __name__ == "__main__":
    unittest.main(verbosity=2)
