#!/usr/bin/env python3
"""audio-story-video-wizard 结构校验:SKILL 结构、11 阶段、三段式、整合口径(2026-10-15 由拓读ToDo 范式改)、状态脚本一致性。"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILL = ROOT / "SKILL.md"
WORKFLOW = ROOT / "references" / "workflow.md"
STATE_SCRIPT = ROOT / "scripts" / "project_state.py"
SELECTION = ROOT / "references" / "selection.md"

STAGES = [
    "START", "BRIEF", "BENCHMARKS", "WRITING_PACK", "SCRIPT", "VOICE",
    "VISUAL", "SUBTITLE", "PREVIEW", "FINAL_RENDER", "FEEDBACK",
]

# 6 道硬门控:5 道挂在阶段上 + 1 道横切(花钱)
STAGE_GATE_STAGES = ["BRIEF", "SCRIPT", "VISUAL", "PREVIEW", "FINAL_RENDER"]


def load_state_module():
    spec = importlib.util.spec_from_file_location("project_state", STATE_SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestSkillStructure(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.skill = SKILL.read_text(encoding="utf-8")
        cls.workflow = WORKFLOW.read_text(encoding="utf-8")

    def test_skill_exists_with_frontmatter(self):
        self.assertTrue(SKILL.exists(), "SKILL.md 缺失")
        self.assertLessEqual(self.skill.split("---")[1].count("name:"), 1)
        self.assertIn("audio-story-video-wizard", self.skill)

    def test_three_part_contract(self):
        """三段落交互合同:默认静默,只在需要决策时开口。"""
        for phrase in ("现在进行到", "需要你", "我的建议"):
            self.assertIn(phrase, self.skill, f"交互合同缺少:{phrase}")

    def test_all_stages_in_order(self):
        pos = -1
        for stage in STAGES:
            found = self.skill.find(stage, pos + 1)
            self.assertGreater(found, pos, f"阶段 {stage} 缺失或顺序错误")
            pos = found

    def test_six_hard_gates_present(self):
        for phrase in ("不动笔", "不做正式配音", "不做全量合成",
                       "不渲染成片", "不调用任何付费 API", "不发布、不上传"):
            self.assertIn(phrase, self.skill, f"缺少硬门控:{phrase}")

    def test_gate_count_matches_docs_and_script(self):
        """文档声明的 6 道门控、workflow 标的 5 处、脚本强制的 4 道进入门控,三者必须对得上。

        对不上就意味着"文档说有门,实际拦不住" —— 那正是本次重构要消灭的病根。
        """
        # workflow.md 里标 ✅ 的阶段数
        self.assertEqual(
            self.workflow.count("**门控:** ✅"), len(STAGE_GATE_STAGES),
            "workflow.md 的阶段门控标记数量不符",
        )
        for stage in STAGE_GATE_STAGES:
            section = self.workflow.split(f"## {stage}", 1)[1].split("\n## ", 1)[0]
            self.assertIn("**门控:** ✅", section, f"{stage} 应带门控")

        # 脚本真正强制执行的进入门控数量
        module = load_state_module()
        self.assertEqual(
            len(module.ENTRY_GATES), 4,
            "机器强制的进入门控应为 4 道(方向/文案/画面字幕/预览)",
        )
        # 6 道硬门控 = 4 道进入门控 + 2 道非阶段门控
        self.assertIn("6 道硬门控", self.skill)
        self.assertIn("6 道硬门控", self.workflow)

    def test_format_is_tuodu_paradigm(self):
        self.assertIn("本集已确认的 episode.yaml 覆盖默认", self.skill, "分集预算应允许覆盖默认")

    def test_duration_is_parameterized(self):
        """时长是参数不是常量:必须可弹性指定并有推导公式。"""
        self.assertIn("duration_s", self.skill)
        self.assertIn("duration_s ÷ 60 × wpm", self.skill)

    def test_default_stack(self):
        self.assertIn("edge-tts", self.skill)
        self.assertIn("VoiceStudio", self.skill)
        self.assertIn("ffmpeg", self.skill)
        self.assertIn("HyperFrames", self.skill)

    def test_host_agnostic(self):
        self.assertIn("宿主无关", self.skill)
        self.assertNotIn("面向 ZCode 单宿主", self.skill)

    def test_degradation_paths(self):
        self.assertIn("降级路径", self.skill)
        self.assertIn("无 shell", self.skill)

    def test_secret_rules(self):
        self.assertIn("绝不读取明文", self.skill)


class TestReferencesAndAssets(unittest.TestCase):
    def test_required_files(self):
        for rel in (
            "references/workflow.md",
            "references/state-schema.md",
            "references/selection.md",
            "references/content-sources.md",
            "references/jianying-export.md",
            "references/hyperframes-pitfalls.md",
            "scripts/check_font_face_local.py",
            "assets/brief-template.md",
            "assets/writer-rules.md",
            "assets/quote-check-template.md",
            "assets/episode-template.yaml",
            "cli/glm.mjs",
            "cli/lib/yaml.mjs",
            "cli/lib/project.mjs",
            "cli/lib/cache.mjs",
            "cli/lib/media.mjs",
            "cli/lib/text.mjs",
            "cli/lib/commands.mjs",
        ):
            self.assertTrue((ROOT / rel).exists(), f"缺失文件:{rel}")

    def test_default_sfx_assets_exist(self):
        """EPISODE_DEFAULTS 里引用的音效文件必须真实存在 —— 默认值悬空会让新项目首跑就静默掉音效。"""
        import re
        proj = (ROOT / "cli" / "lib" / "project.mjs").read_text(encoding="utf-8")
        referenced = re.findall(r"(?:intro|cover|tick):\s*'([^']+\.(?:mp3|wav))'", proj)
        self.assertTrue(referenced, "project.mjs 里找不到默认音效引用")
        for name in referenced:
            self.assertTrue((ROOT / "assets" / "sfx" / name).exists(),
                            f"默认音效缺失:assets/sfx/{name}")
            self.assertTrue((ROOT / "assets" / "sfx" / "LICENSE.md").exists(),
                            "assets/sfx/LICENSE.md 必须存在(素材站会抹 metadata,授权要当场记)")

    def test_orphan_storyboard_template_removed(self):
        """STORYBOARD 阶段已删,它的模板不该留在 assets 里误导人。"""
        self.assertFalse((ROOT / "assets/storyboard-template.csv").exists())

    def test_workflow_covers_all_stages(self):
        text = WORKFLOW.read_text(encoding="utf-8")
        for stage in STAGES:
            self.assertIn(f"## {stage}", text, f"workflow.md 缺少阶段:{stage}")

    def test_writer_rules_new_model(self):
        text = (ROOT / 'assets/writer-rules.md').read_text(encoding='utf-8')
        for rule in ('不新写一句旁白', '逐字核对', '不改写、不拼接', '禁用 CTA', '受害者判决'):
            self.assertIn(rule, text, f"writer-rules.md 缺新模型口径：{rule}")

    def test_banned_opening_device_documented(self):
        text = (ROOT / 'assets/writer-rules.md').read_text(encoding='utf-8')
        self.assertIn('不抄对标账号的金句原文', text)
        self.assertIn('这得是多', (ROOT / 'cli/lib/text.mjs').read_text(encoding='utf-8'))

    def test_metric_profiles_are_platform_scoped(self):
        """口径表必须存在,且抖音核心指标 = 收藏率(分母是播放,不是点赞)。"""
        prof = (ROOT / "cli" / "lib" / "metric-profiles.mjs").read_text(encoding="utf-8")
        self.assertIn("core: 'collect_rate'", prof, "抖音核心指标应是收藏率")
        self.assertIn("num: 'collect', den: 'play'", prof, "收藏率必须按 /播放 算")
        self.assertIn("xiaohongshu", prof, "口径必须能随平台切,不能只有抖音一档")
        tpl = (ROOT / "assets" / "episode-template.yaml").read_text(encoding="utf-8")
        self.assertIn("platform:", tpl, "新集模板必须有 publish.platform,否则口径又靠人记得")

    def test_motion_rules_documented(self):
        """动效规则必须写死。

        2026-10-30 起默认 static 模式（纯摄影静图 + Ken Burns 缓推），
        hybrid 额外掺 1 段实拍仅在明确需要时开启。
        这里断言的是动效规则文档存在，不限定具体模式。
        """
        text = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("Ken Burns", text)
        self.assertIn("粒子", text)
        self.assertIn("交叉溶解", text)
        skill = SKILL.read_text(encoding="utf-8")
        self.assertIn("visual.mode", skill)

    def test_bilingual_subtitle_documented(self):
        for rel in ("references/workflow.md", "SKILL.md"):
            text = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn("中英双语", text, f"{rel} 缺少双语字幕规范")

    def test_cogview_pitfalls_documented(self):
        text = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("768x1344", text, "缺少生成尺寸的参数映射")
        self.assertIn("JPEG", text, "缺少 CogView 返回 JPEG 字节的说明")
        self.assertIn("AI生成", text, "缺少 CogView 输出水印的提醒")

    def test_edge_tts_facts_documented(self):
        voice = (ROOT / 'references' / 'voice-selection.md').read_text(encoding='utf-8')
        self.assertIn("edge-tts", voice)
        self.assertIn("SentenceBoundary", voice)
        self.assertIn("say", SKILL.read_text(encoding='utf-8'))

    def test_secret_probe_avoids_false_negative(self):
        skill = SKILL.read_text(encoding="utf-8")
        self.assertIn("zsh -ic", skill)
        self.assertIn("绝不读取明文", skill)

    def test_hyperframes_pitfalls_documented(self):
        pitfalls = (ROOT / "references/hyperframes-pitfalls.md").read_text(encoding="utf-8")
        self.assertIn("PostScript 名", pitfalls)
        self.assertIn("tl.set", pitfalls)
        self.assertIn("gsap_repeated_fromto_without_baseline", pitfalls)
        self.assertIn("LUFS", pitfalls)
        self.assertIn("check_font_face_local.py", pitfalls)

        skill = SKILL.read_text(encoding="utf-8")
        self.assertIn("references/hyperframes-pitfalls.md", skill)
        self.assertIn("check_font_face_local.py", skill)
        self.assertIn("local()", skill)

    # 已知被证据推翻的旧值。只允许出现在"修正记录"与本测试自己里。
    STALE_SPEC = ("176~250", "199~278", "wpm 默认 250", "720x1440", "零片头")
    STALE_ALLOWED = {"tests/test_skill_structure.py"}

    def test_no_stale_spec_values_anywhere(self):
        """规格值只许有一份真值,散落各处会静默漂移。

        加这条的由来:把语速从 199~278 修正到 293~328 之后,一次全仓扫描仍揪出
        六处漏改(playbook / brief 模板 / episode 模板 / 脚本骨架 / 图片默认尺寸)。
        """
        offenders = []
        for path in ROOT.rglob("*"):
            if not path.is_file() or "node_modules" in str(path):
                continue
            if path.suffix not in {".md", ".mjs", ".py", ".yaml", ".yml"}:
                continue
            rel = path.relative_to(ROOT).as_posix()
            if rel in self.STALE_ALLOWED:
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            for stale in self.STALE_SPEC:
                if stale in text:
                    offenders.append(f"{rel}: {stale}")
        self.assertEqual(offenders, [], f"发现过期规格值,应统一改真值:\n  " + "\n  ".join(offenders))

    def test_font_checker_is_runnable(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "check_font_face_local.py"), "--help"],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("local()", result.stdout)


class TestStateMachine(unittest.TestCase):
    def test_stages_match_skill(self):
        module = load_state_module()
        self.assertEqual(list(module.STAGES), STAGES)

    def test_stage_count_is_eleven(self):
        module = load_state_module()
        self.assertEqual(len(module.STAGES), 11, "阶段数应压到 11")

    def test_init_validate_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            subprocess.run(
                [sys.executable, str(STATE_SCRIPT), "init", str(project),
                 "--title", "测试项目", "--host", "claude-code"],
                check=True, capture_output=True, text=True,
            )
            state_file = project / "PROJECT_STATE.json"
            data = json.loads(state_file.read_text(encoding="utf-8"))
            self.assertEqual(data["host"]["name"], "claude-code")
            self.assertTrue(
                all(v is False for v in data["host"]["capabilities"].values()),
                "init 时能力应全部为 false,由 START 阶段实测后写回",
            )
            for cap in ("browser_cdp", "ocr_text", "asr"):
                self.assertIn(cap, data["host"]["capabilities"], f"缺少能力字段:{cap}")

            result = subprocess.run(
                [sys.executable, str(STATE_SCRIPT), "validate", str(state_file)],
                capture_output=True, text=True,
            )
            self.assertIn("VALID", result.stdout, result.stderr)

            result = subprocess.run(
                [sys.executable, str(STATE_SCRIPT), "summary", str(state_file)],
                capture_output=True, text=True,
            )
            self.assertIn("测试项目", result.stdout)

    def test_init_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            for _ in range(2):
                result = subprocess.run(
                    [sys.executable, str(STATE_SCRIPT), "init", str(project),
                     "--title", "测试项目", "--host", "zcode"],
                    capture_output=True, text=True,
                )
            self.assertEqual(result.returncode, 2)

    def test_host_name_free_form(self):
        module = load_state_module()
        base = {
            "schema_version": 1, "project_id": "x", "title": "t",
            "project_root": "/tmp/x",
            "host": {"name": "codex", "capabilities": {"shell": True}},
            "current_stage": "START", "stage_status": "进行中",
            "pending_request": "p", "next_stage": None, "decisions": {},
            "artifacts": {}, "stage_history": [],
            "created_at": "now", "updated_at": "now",
        }
        self.assertEqual(module.validate_state(base), [])

        bad_empty = dict(base, host={"name": "", "capabilities": {}})
        errors = module.validate_state(bad_empty)
        self.assertTrue(any("non-empty" in e for e in errors))

    def test_old_stages_rejected(self):
        """被删掉的图片管线阶段不能再被写入状态。"""
        module = load_state_module()
        base = {
            "schema_version": 1, "project_id": "x", "title": "t",
            "project_root": "/tmp/x",
            "host": {"name": "dsh", "capabilities": {"shell": True}},
            "current_stage": "STORYBOARD", "stage_status": "进行中",
            "pending_request": "p", "next_stage": None, "decisions": {},
            "artifacts": {}, "stage_history": [],
            "created_at": "now", "updated_at": "now",
        }
        errors = module.validate_state(base)
        self.assertTrue(any("unknown current_stage" in e for e in errors))


class TestVisualSelectionBoundary(unittest.TestCase):
    """选材只按账号观感与技术准入，不按书中元素匹配（2026-10-20 收口）。

    病根：BENCHMARKS 的“视觉母题/本集素材优先选火、驯鹿”被当成选材条件，
    最后报“匹配度低、要换料”。这组护栏锁四件事：
    ① 唯一口径在 style-pack；② 各执行入口都指向同一条；
    ③ BENCHMARKS 模板把视觉观察隔离出写作包；④ 旧口径不再回流。
    """

    def _text(self, rel):
        return (ROOT / rel).read_text(encoding="utf-8")

    def test_style_pack_is_single_source(self):
        t = self._text("references/style-pack.md")
        for phrase in ("选材不判语义匹配", "不得以“匹配度低”", "8. **不判语义匹配**"):
            self.assertIn(phrase, t, "style-pack.md 缺选材边界：%s" % phrase)

    def test_entry_docs_repeat_the_boundary(self):
        cases = {
            "SKILL.md": "不作选材判据",
            "references/workflow.md": "不构成选材判据",
            "references/production-runbook.md": "不是选材判据",
            "references/quark-material-spec.md": "不与书目、文稿题材或节拍场景绑定",
        }
        for rel, phrase in cases.items():
            self.assertIn(phrase, self._text(rel), "%s 没写选材边界：%s" % (rel, phrase))

    def test_ledger_does_not_bind_selection_to_episode_theme(self):
        t = self._text("references/素材台账.md")
        self.assertNotIn("按本集主题选择", t, "台账又把选材绑回本集主题")
        self.assertIn("不按本集主题匹配", t)


class TestTopicBookSelectionPolicy(unittest.TestCase):
    """选书只看句子能不能连排，不看题材/名气；换书必须回 BRIEF 重确认。"""

    def _text(self, rel):
        return (ROOT / rel).read_text(encoding="utf-8")

    def test_selection_doc_has_excerpt_criteria(self):
        t = self._text("references/selection.md")
        for phrase in ("句子短、能独立站住", "10–15 句", "合法可读版本", "换书", "回 BRIEF 重新确认"):
            self.assertIn(phrase, t, f"selection.md 缺选书口径：{phrase}")

    def test_skill_routes_to_selection(self):
        self.assertIn("references/selection.md", SKILL.read_text(encoding="utf-8"),
                      "SKILL.md 没有指向选书入口")

    def test_brief_has_the_minimal_card(self):
        t = self._text("assets/brief-template.md")
        for phrase in ("书目与作者", "计划时长与语速", "备选书目", "失败条件",
                       "发布授权", "ep050", "不补写、不回填"):
            self.assertIn(phrase, t, f"brief-template.md 缺最小卡字段：{phrase}")
        self.assertIn("BRIEF 不规定结构", t, "最小卡应明确停用旧结构字段")

    def test_writing_entrypoints_link_selection(self):
        for rel in ("assets/writer-rules.md", "references/workflow.md",
                    "references/production-runbook.md"):
            self.assertIn("selection.md", self._text(rel), f"{rel} 没指向选书")

    def test_workflow_recommends_instead_of_delegating_angle_choice(self):
        t = self._text("references/workflow.md")
        for phrase in ("一个明确推荐", "不让用户从多个角度", "选书"):
            self.assertIn(phrase, t, f"workflow BRIEF 缺：{phrase}")
        for rel in ("SKILL.md", "references/workflow.md", "references/production-runbook.md"):
            text = self._text(rel)
            self.assertNotIn("至少 3 个候选", text, f"{rel} 又把候选数变成用户交互")

    def test_backup_book_change_returns_to_brief(self):
        selection = self._text("references/selection.md")
        self.assertIn("回 BRIEF 重新确认", selection,
                      "selection.md 没写清换另一本书要回 BRIEF 重确认")
        workflow = self._text("references/workflow.md")
        self.assertIn("回 BRIEF 重新确认", workflow,
                      "workflow 没写清换书要回 BRIEF 重确认")

    def test_brief_is_not_a_ghost_command(self):
        workflow = self._text("references/workflow.md")
        self.assertNotIn("glm.mjs brief", workflow,
                         "workflow 又写了不存在的 glm brief 命令")
        self.assertIn("手写 `BRIEF.md`", workflow,
                      "workflow 没写清 BRIEF 是手写产物")

    def test_selection_stays_inside_brief_not_a_new_stage(self):
        workflow = self._text("references/workflow.md")
        self.assertNotIn("## SELECTION", workflow,
                         "workflow 新增了 SELECTION 阶段——选题应留在 BRIEF 内")
        module = load_state_module()
        self.assertEqual(len(module.STAGES), 11, "阶段数被改成了非 11")


if __name__ == "__main__":
    unittest.main(verbosity=2)
