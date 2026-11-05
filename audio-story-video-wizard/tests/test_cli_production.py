#!/usr/bin/env python3
"""生产命令回归测试:文稿断言、断句与 ASS、占位底图、字幕合成、机检。

完整本地媒体合成由 test_media_smoke.py 的 GLM_MEDIA_TEST=1 单独开启。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GLM = ROOT / "cli" / "glm.mjs"
MEDIA = ROOT / "cli" / "lib" / "media.mjs"
TEXT = ROOT / "cli" / "lib" / "text.mjs"
NODE = shutil.which("node")
FFMPEG = shutil.which("ffmpeg")


def run_glm(args, cwd):
    return subprocess.run([NODE, str(GLM), *args], cwd=str(cwd), capture_output=True, text=True)


def ensure_dir(p: Path) -> None:
    """建目录。不能直接 `mkdir(exist_ok=True)`:部分沙箱 shim 在目录**已存在**时
    仍抛 `PermissionError: EEXIST`,而 `glm init` 已经建过 audio/ 等标准目录了。
    先 exists() 再建,两种环境都对。"""
    if not p.exists():
        p.mkdir(parents=True)


def node_eval(script):
    return subprocess.run(
        [NODE, "--input-type=module", "-e", script], capture_output=True, text=True,
    )


def make_project(tmp: str, duration: int = 54, framework: int = 1, episode: str = 'ep') -> Path:
    """创建隔离分集；显式旧框架供兼容性用例使用。"""
    project = Path(tmp) / "ep"
    result = run_glm(["init", str(project), "--title", "测试集", "--duration", str(duration)], tmp)
    assert result.returncode == 0, result.stderr
    if framework != 2:
        yaml_path = project / "episode.yaml"
        text = yaml_path.read_text(encoding="utf-8")
        assert "framework: 2" in text, "init 默认应是 framework 2(默认翻转的接线护栏)"
        text = text.replace("framework: 2", f"framework: {framework}", 1)
        # 显式 template 优先于 framework；旧框架用例要同时切回 six-beat，才是在测兼容路径。
        text = text.replace("template: book-label", "template: six-beat", 1)
        yaml_path.write_text(text, encoding="utf-8")
    yaml_path = project / "episode.yaml"
    yaml_path.write_text(re.sub(r'^episode:\s*\S+', f'episode: {episode}',
                                yaml_path.read_text(), count=1, flags=re.M)
                         .replace("mode: hybrid", "mode: video", 1))
    episode_number = int(re.search(r'\d+', episode).group()) if re.search(r'\d+', episode) else 0
    if episode_number >= 46:
        (project / 'BRIEF.md').write_text('\n'.join([
            '| 种子ID | RT-01 |', '| 心理任务 | 被理解 |', '| 欲望 | 想被理解 |',
            '| 冲突 | 想开口 ↔ 怕打扰 |', '| 规律 | 讲述有时帮助整理 |',
            '| 独有发现 | 把感受讲出次序 |', '| 证据锚 | 聊天框写了又删 |',
            '| 选书理由 | 本书与讲述处境有真实关联 |',
        ]), encoding='utf-8')
    return project


GOOD_SCRIPT = """\
# SCRIPT — 测试

## 发布信息(不进旁白)

- 标题:测试标题
- 标签:好书分享 治愈

## 旁白

### 节拍 1 · 开场
人这一生最怕的,不是走错路,而是走到最后才发现,自己一直在替别人赶路。

### 节拍 2 · 对比
我们的身体,一天三顿饭就够;可我们的心,要的是旷野,是远方,是那口一直没说出口的气。

### 节拍 3 · 拔高
「翠翠在风日里长养着,把皮肤变得黑黑的,触目为青山绿水,一对眸子清明如水晶。」「月光如银子,无处不可照及,山上篁竹在月光下皆成为黑色。身边草丛中虫声繁密如落雨。」

### 节拍 4 · 反问点题
可你有没有想过,用一辈子去喂养一副终将衰老的躯体,到底值不值?那与我们相伴至死的,又是谁?

### 节拍 5 · 金句连发
「一切充满了善,然而到处是不凑巧。」「这个人也许永远不回来了,也许明天回来。」「水是各处可流的,火是各处可烧的,月亮是各处可照的,爱情是各处可到的。」「怕什么?一切要来的都得来,不必怕。」「不许哭,做一个大人,不管有什么事都不许哭。」

### 节拍 6 · 情绪落点(陈述留白)
去爱,去生活,去受伤,去把那个被生活磨钝的你,一点一点重新捡回来。「日头没有辜负我们,我们也切莫辜负日头。」
"""


@unittest.skipUnless(NODE, "需要 node")
class TestMediaPrimitives(unittest.TestCase):
    def test_split_cue_prefers_punctuation(self):
        script = f"""
import {{ splitChineseCue }} from {json.dumps(MEDIA.as_uri())};
console.log(JSON.stringify(splitChineseCue('我们的身体,一天三顿饭就够;可我们的心,要的是旷野。', 12)));
"""
        result = node_eval(script)
        self.assertEqual(result.returncode, 0, result.stderr)
        cues = json.loads(result.stdout)
        self.assertTrue(all(len(c) <= 14 for c in cues), f"有超长句:{cues}")
        # 不该把逗号甩到下一句开头
        self.assertFalse(any(c.startswith((',', ';', '、', '。')) for c in cues), cues)

    def test_split_cue_hard_limit_allows_short_overflow(self):
        """对标最长 14 字:13~14 字的自然短语允许整句保留,不该被拦腰截断。"""
        script = f"""
import {{ splitChineseCue }} from {json.dumps(MEDIA.as_uri())};
console.log(JSON.stringify(splitChineseCue('无标点的一句话总共十三个字', 12)));
"""
        result = node_eval(script)
        cues = json.loads(result.stdout)
        self.assertEqual(len(cues), 1, f"13 字无标点短语应整句保留,实际:{cues}")

    def test_ass_has_top_title_and_bilingual_events(self):
        script = f"""
import {{ buildAss }} from {json.dumps(MEDIA.as_uri())};
const ass = buildAss([{{zh:'中文',en:'English',start:0,end:2}}], {{
  width:720, height:1440, title:'《我的阿勒泰》', author:'李娟/著', duration:54,
}});
const lines = ass.split('\\n');
// Alignment 是 Format 的第 18 列(0-based):Name,Fontname,Fontsize,+4色,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment
const ALIGN_COL = 18;
const t1 = lines.find(l => l.startsWith('Style: T1'));
const zh = lines.find(l => l.startsWith('Style: ZH'));
console.log(JSON.stringify({{
  titleStyle: Boolean(t1),
  topAlign: Boolean(t1) && t1.split(',')[ALIGN_COL].trim() === '8',
  bottomAlign: Boolean(zh) && zh.split(',')[ALIGN_COL].trim() === '2',
  titleEvent: lines.filter(l => l.startsWith('Dialogue') && l.includes('T1')).length,
  zhEvents: lines.filter(l => l.startsWith('Dialogue') && l.includes(',ZH,')).length,
  enEvents: lines.filter(l => l.startsWith('Dialogue') && l.includes(',EN,')).length,
}}));
"""
        result = node_eval(script)
        self.assertEqual(result.returncode, 0, result.stderr)
        info = json.loads(result.stdout)
        self.assertTrue(info["titleStyle"], "缺少顶栏样式")
        self.assertTrue(info["topAlign"], "顶栏应为顶部居中(Alignment=8)")
        self.assertTrue(info["bottomAlign"], "字幕应为底部居中(Alignment=2)")
        self.assertEqual(info["titleEvent"], 1)
        self.assertEqual(info["zhEvents"], 1)
        self.assertEqual(info["enEvents"], 1)

    def test_last_cover_must_be_this_episode_book(self):
        """开场书封**末张 = 本集书** —— 识别段取的就是快闪最后一张(真书封停住 + 顶部书名角标)。

        2026-10-10 ep014 实案:开新集 `cp` 上一集 covers 目录后忘了换最后一格,
        用户看片肉眼发现大书名《穆斯林的葬礼》配着上一集的《被讨厌的勇气》封面。
        `intro-template.md` 早写了"书封 1..k-1 → 黑场 → 本集书",却一直没有判据。
        """
        script = f"""
import {{ lastCoverMatchesBook, coverBookName }} from {json.dumps(MEDIA.as_uri())};
console.log(JSON.stringify({{
  stale: lastCoverMatchesBook(['/x/01_穆斯林的葬礼.jpg', '/x/08_平凡的世界.jpg', '/x/09_被讨厌的勇气.jpg'], '穆斯林的葬礼'),
  ok: lastCoverMatchesBook(['/x/01_活着.jpg', '/x/09_穆斯林的葬礼.jpg'], '穆斯林的葬礼'),
  withAuthor: lastCoverMatchesBook(['/x/03_活着_余华.jpg'], '活着'),
  empty: lastCoverMatchesBook([], '穆斯林的葬礼'),
  name: coverBookName('/x/09_穆斯林的葬礼.jpg'),
}}));
"""
        result = node_eval(script)
        self.assertEqual(result.returncode, 0, result.stderr)
        info = json.loads(result.stdout)
        self.assertFalse(info["stale"], "末张还是上一集的书时必须判不匹配(ep014 事故)")
        self.assertTrue(info["ok"])
        self.assertTrue(info["withAuthor"], "`书名_作者` 形式的文件名应算命中")
        self.assertTrue(info["empty"], "没有真实书封(走代码卡兜底)应放行,不误报")
        self.assertEqual(info["name"], "穆斯林的葬礼", "编号前缀与扩展名都要剥掉")


@unittest.skipUnless(NODE, "需要 node")
class TestScriptCommand(unittest.TestCase):
    def test_script_generates_skeleton_with_budget(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["script"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            text = (project / "SCRIPT.md").read_text(encoding="utf-8")
            self.assertIn("## 旁白", text)
            self.assertIn("### 节拍 6", text, "应按 beats=6 生成 6 个节拍")

    def test_init_defaults_to_book_label_template(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2)
            text = (project / 'episode.yaml').read_text(encoding='utf-8')
            self.assertIn('framework: 2', text)
            self.assertIn('template: book-label', text)
            result = run_glm(['script'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            skeleton = (project / 'SCRIPT.md').read_text(encoding='utf-8')
            self.assertEqual(skeleton.count('### 节拍'), 6)
            self.assertIn('### 节拍 4 · 证据', skeleton)
            self.assertIn('### 节拍 5 · 理解或陪伴', skeleton)
            self.assertNotIn('认知槽', skeleton)

    def test_check_passes_good_script(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            (project / "SCRIPT.md").write_text(GOOD_SCRIPT, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_check_rejects_banned_opening(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            marker = "这得是多干净的灵魂,才能写出这样通透的文字。"
            bad = GOOD_SCRIPT.replace("### 节拍 1 · 开场\n", f"### 节拍 1 · 开场\n{marker}\n", 1)
            self.assertIn(marker, bad, "夹具替换没生效")
            (project / "SCRIPT.md").write_text(bad, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertEqual(result.returncode, 1, "禁用开场句应导致自检失败")
            self.assertIn("禁用", result.stderr)

    def test_check_rejects_forward_cta_variants(self):
        """「不许显式转发 CTA」是 2026-10-08 的永久规则,规则必须有机器判据。

        老 pattern 只写「转发给」,而 ep004~ep007 实际写的是「把这条片子**转给她**」——
        四条稿子全部漏拦,规则等于没定。这里把两种措辞都钉住。
        """
        for marker in [
            "把这条片子转给她,就说三个字:我想你。",
            "把这条转发给那个还在等你的人。",
        ]:
            with tempfile.TemporaryDirectory() as tmp:
                project = make_project(tmp)
                bad = GOOD_SCRIPT.replace("### 节拍 6 · 情绪落点(陈述留白)\n", f"### 节拍 6 · 情绪落点(陈述留白)\n{marker}\n", 1)
                self.assertIn(marker, bad, "夹具替换没生效")
                (project / "SCRIPT.md").write_text(bad, encoding="utf-8")
                result = run_glm(["script", "--check"], project)
                self.assertEqual(result.returncode, 1, f"转发 CTA 没拦住:{marker}")
                self.assertIn("转发", result.stderr + result.stdout)

    def test_check_warns_opener_without_anchor(self):
        """开场具体锚 —— 2026-10-09 外部调研立（证据见 `references/opening-hooks.md`）。

        三处外部证据同指「开场要具体（有时间/动作/矛盾），抽象套话没有接口」；
        而 writer-rules 那条「第 2 句必须落到本集专名」写了很久、**一直零判据**。
        形态刻意是 warning 不阻塞：判据只报「整个钩子段一个锚都没有」，
        不判"第 1 句必须含专名"（那会变成替作者定句式，正是待办 #19 踩过的坑）。
        2026-10-09 更正：旧版此处引的"用户裁决：第 1 句固定句式豁免"**不存在**（已撤）。

        GOOD_SCRIPT 的节拍 1 本身没有本集信息，所以它如实带一条 warning —— 这是对的。
        """
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            (project / "SCRIPT.md").write_text(GOOD_SCRIPT, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertEqual(result.returncode, 0, "具体锚只该 warning，不能阻塞")
            self.assertIn("具体锚", result.stdout + result.stderr)

    def test_check_passes_opener_with_anchor(self):
        """反例：钩子段补一个时间锚就不该报 —— 防判据被写成"凡问句就报"。"""
        anchored = GOOD_SCRIPT.replace(
            "### 节拍 1 · 开场\n",
            "### 节拍 1 · 开场\n他藏了十七年,今天分享的是《测试书名》。\n",
            1,
        )
        self.assertNotEqual(anchored, GOOD_SCRIPT, "夹具替换没生效")
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            (project / "SCRIPT.md").write_text(anchored, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertNotIn("具体锚", result.stdout + result.stderr)

    def test_anchor_guard_ignores_abstract_measure_words(self):
        """「一句话」「一个人」不算具体锚 —— 首版把量词「句」收进正则，
        「一句话」当场被判成锚，而它恰恰是海螺社点名的那类抽象套话，判据直接失效。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            abstract = GOOD_SCRIPT.replace(
                "### 节拍 1 · 开场\n",
                "### 节拍 1 · 开场\n你有没有一句话,一直没说出口。\n",
                1,
            )
            (project / "SCRIPT.md").write_text(abstract, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertIn("具体锚", result.stdout + result.stderr,
                          "「一句话」是抽象套话，不该被当成具体锚放过")

    def test_published_scripts_have_no_forward_cta(self):
        """ep004~ep007 的「把这条片子转给 X」已按 2026-10-08 永久规则从稿子里删掉。

        CTA 判据只在 `glm script` 里跑,这批存量稿是手工改的 —— 改完得让机器确认没有残留,
        连节拍标题里的「转给某人」也算(它同样命中 `转.?给`)。
        只扫文案层:audio/subtitles 的 *.timing.json 和已出片是那次录音的产物,按沉没成本不动。
        """
        episodes = ROOT.parent / "episodes"
        checked = 0
        for ep_dir in sorted(episodes.glob("ep0*")):
            for f in (ep_dir / "SCRIPT.md", ep_dir / "audio" / (ep_dir.name + ".narration.txt")):
                if not f.exists():
                    continue
                checked += 1
                hits = re.findall(r"转.?给|分享给身边", f.read_text(encoding="utf-8"))
                self.assertEqual(hits, [], f"{f.relative_to(episodes)} 还留着转发 CTA:{hits}")
        self.assertGreaterEqual(checked, 12, "没扫到存量稿 —— episodes 路径变了?")

    def test_check_warns_sermon_and_flags_nonexcerpt_ending(self):
        """教育感 = warning;结尾不收原句 = error(2026-10-15 整合口径)。

        教育感与自撰收尾给出编辑建议，不阻塞。
        """
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            bad = GOOD_SCRIPT.replace(
                "### 节拍 6 · 情绪落点(陈述留白)\n",
                "### 节拍 6 · 情绪落点(陈述留白)\n人生就是这样,我们要学会放下。\n",
                1,
            ).replace("「日头没有辜负我们,我们也切莫辜负日头。」", "那本书的结局,到此为止。", 1)
            self.assertNotEqual(bad, GOOD_SCRIPT, "夹具替换没生效")
            (project / "SCRIPT.md").write_text(bad, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertEqual(result.returncode, 0, "自撰收尾只作审阅提醒")
            out = result.stdout + result.stderr
            self.assertIn("教育感", out)
            self.assertIn("结尾可优先选用", out)

    def test_check_ignores_trailing_notes_when_finding_ending(self):
        """落点末句要剥掉稿尾的「> 修订注 / ## 发布信息」,否则会把注释当落点(ep008 踩过)。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            with_note = GOOD_SCRIPT + "\n> 修订:三条均已沉淀为永久规则。\n"
            (project / "SCRIPT.md").write_text(with_note, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertEqual(result.returncode, 0)
            out = result.stdout + result.stderr
            # 夹具 GOOD_SCRIPT 自己的末句本来就没人称,会照常提示;
            # 关键是提示里不能出现注释的内容 —— 出现就说明尾注被当成落点了。
            self.assertNotIn("永久规则", out)

    def test_check_rejects_cta(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            marker = "记得点赞关注。"
            bad = GOOD_SCRIPT.replace("### 节拍 5 · 金句连发\n", f"### 节拍 5 · 金句连发\n{marker}\n", 1)
            self.assertIn(marker, bad, "夹具替换没生效")
            (project / "SCRIPT.md").write_text(bad, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertEqual(result.returncode, 1)
            self.assertIn("CTA", result.stderr)

    def test_check_rejects_attribution(self):
        """2026-10-08 用户裁决:读者素材当讲书人自己的感慨说,不许写「有人读完写道 / 还有人写」。

        ep009 v1 写「有人读完写道:白塔倒了…」、v2 又加「还有人写:…」,
        三处归属语连着出现 = 听感变成念评论区,被当场砍掉。这条是防复发。
        """
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            for marker in ("有人读完写道:白塔倒了,爷爷去了。", "还有人写:爱若赌气,便误了一生。"):
                bad = GOOD_SCRIPT.replace("### 节拍 6 · 情绪落点(陈述留白)\n", f"### 节拍 6 · 情绪落点(陈述留白)\n{marker}\n", 1)
                self.assertIn(marker, bad, "夹具替换没生效")
                (project / "SCRIPT.md").write_text(bad, encoding="utf-8")
                result = run_glm(["script", "--check"], project)
                self.assertEqual(result.returncode, 1, f"{marker} 应导致自检失败")
                self.assertIn("归属语", result.stderr)

    def test_char_budget_overrun_is_not_fatal(self):
        """2026-10-08 用户裁决:没有时长硬限制 —— 字数超预算只提示,不阻塞。

        旧行为是 ±25% 之外判 error,会逼人为了凑时长删读者素材,正是被否决的做法。
        """
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            padding = "「这一路上遇见的人,各有各的难处,各有各的不得已,谁也不是生来就懂得体谅。」" * 6
            long_script = GOOD_SCRIPT.replace(
                "### 节拍 6 · 情绪落点(陈述留白)\n", f"### 节拍 6 · 情绪落点(陈述留白)\n{padding}\n", 1)
            (project / "SCRIPT.md").write_text(long_script, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
            self.assertEqual(result.returncode, 0, "字数超预算不该阻塞")
            self.assertIn("超出预算区间", result.stdout, "仍应给出参考提示")
            self.assertNotIn("严重偏离", result.stdout + result.stderr)

    def test_check_advises_thin_excerpt_without_blocking(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            thin = GOOD_SCRIPT.replace('「', '').replace('」', '')
            (project / 'SCRIPT.md').write_text(thin, encoding='utf-8')
            result = run_glm(['script', '--check'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn('原文摘抄占比', result.stdout)
            self.assertIn('仅作编辑建议', result.stdout)

    def test_check_does_not_require_detail_contrast(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            text = GOOD_SCRIPT.replace('我们的身体,一天三顿饭就够;可我们的心,要的是旷野,是远方,是那口一直没说出口的气。',
                                       '河岸边的灯照着来往的人。')
            (project / 'SCRIPT.md').write_text(text, encoding='utf-8')
            result = run_glm(['script', '--check'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertNotIn('没有生活细节对举', result.stdout + result.stderr)

    def test_check_accepts_variable_paragraph_count(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            trimmed = GOOD_SCRIPT.split('### 节拍 6')[0].rstrip() + '\n'
            (project / 'SCRIPT.md').write_text(trimmed, encoding='utf-8')
            result = run_glm(['script', '--check'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertNotIn('节拍数', result.stderr)

    def test_default_wpm_is_our_measured_speed(self):
        """2026-10-08 校准:默认 wpm 必须是**我们**的实测值,不是对标的 300。

        拿对标的 300 当默认,字数预算会虚高 20%(54s → 270 字,而实际只能念 223 字),
        稿子写完必然超长。我们实测 ep007 254 / ep008 241 / ep009 297。
        """
        script = (
            "import { EPISODE_DEFAULTS } from "
            + repr(str(ROOT / "cli" / "lib" / "project.mjs")).replace("'", '"')
            + ";\nconsole.log(EPISODE_DEFAULTS.wpm);\n"
        )
        result = subprocess.run([NODE, "--input-type=module", "-e", script],
                                capture_output=True, text=True, cwd=str(ROOT))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "248", "默认语速必须是实测值 248,别改回对标的 300")

    def test_pack_only_writes_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2)
            result = run_glm(["script", "--pack-only"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            manifest = project / "writing-pack" / "manifest.md"
            self.assertTrue(manifest.exists())
            self.assertIn("字数预算", manifest.read_text(encoding="utf-8"))
            snapshot = project / 'writing-pack' / 'writer-rules.md'
            snapshot_text = snapshot.read_text(encoding='utf-8')
            self.assertIn('script-review-checklist.md', snapshot_text)
            self.assertNotIn('../references/script-review-checklist.md', snapshot_text,
                             '写作包内 writer-rules 的 checklist 链接必须是包内相对路径')
            self.assertIn('selection.md', snapshot_text)
            self.assertNotIn('../references/selection.md', snapshot_text,
                             '写作包内 writer-rules 的 selection 链接必须是包内相对路径')
            checklist = project / 'writing-pack' / 'script-review-checklist.md'
            self.assertTrue(checklist.exists(), '写作包没带审稿清单，manifest 链接会是死链')
            self.assertIn('writer-rules.md', checklist.read_text(encoding='utf-8'))
            self.assertNotIn('../assets/writer-rules.md', checklist.read_text(encoding='utf-8'),
                             '写作包内审稿清单的写手规则链接必须可解析')
            selection = project / 'writing-pack' / 'selection.md'
            self.assertTrue(selection.exists(), '写作包没带选题选书口径，manifest 链接会是死链')
            self.assertIn('writer-rules.md', selection.read_text(encoding='utf-8'))
            self.assertNotIn('../assets/writer-rules.md', selection.read_text(encoding='utf-8'),
                             '写作包内选题规则的写手规则链接必须可解析')
            text = manifest.read_text(encoding='utf-8')
            self.assertIn('writer-rules.md', text)
            self.assertIn('script-review-checklist.md', text)
            self.assertIn('selection.md', text)
            self.assertIn('writer-rules.md', text)
    def test_pack_only_failure_does_not_leave_partial_pack(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2, episode='ep046')
            (project / 'BRIEF.md').write_text('| 种子ID | RT-01 |\n', encoding='utf-8')
            result = run_glm(['script', '--pack-only'], project)
            self.assertEqual(result.returncode, 1)
            self.assertFalse((project / 'writing-pack' / 'manifest.md').exists())
            self.assertEqual(list((project / 'writing-pack').iterdir()), [])

    def test_pack_only_has_no_dead_local_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp, framework=2, episode='ep046')
            result = run_glm(['script', '--pack-only'], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            for doc in (project / 'writing-pack').glob('*.md'):
                for link in re.findall(r'\]\(([^)]+)\)', doc.read_text(encoding='utf-8')):
                    if ':' in link:
                        continue
                    self.assertTrue((doc.parent / link.split('#')[0]).exists(), f'{doc.name} → {link}')


@unittest.skipUnless(NODE, "需要 node")
@unittest.skipUnless(FFMPEG, "需要 ffmpeg")
class TestVisualAndSubtitle(unittest.TestCase):
    def test_visual_placeholder_creates_sized_images(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["visual", "--placeholder"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            images = sorted((project / "visual" / "images").glob("*.jpg"))
            self.assertEqual(len(images), 10, "图片预算独立于段落数")
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-select_streams", "v",
                 "-show_entries", "stream=width,height", "-of", "csv=p=0", str(images[0])],
                capture_output=True, text=True,
            )
            # 2026-10-18 账号底座升级: 默认生成尺寸为 1080x1920 满屏高清无黑边
            self.assertEqual(probe.stdout.strip(), "1080,1920")
            prompts = json.loads((project / "visual" / "prompts.json").read_text(encoding="utf-8"))
            self.assertTrue(all(p.get("draft") for p in prompts["prompts"]), "提示词应标记为草稿")

    def test_subtitle_splits_cues_and_writes_ass(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            config = project / 'episode.yaml'
            config.write_text(
                config.read_text(encoding='utf-8')
                .replace('engine: voicestudio', 'engine: edge')
                .replace('bilingual: false', 'bilingual: true'),
                encoding='utf-8')
            (project / "SCRIPT.md").write_text(GOOD_SCRIPT, encoding="utf-8")
            audio = project / "audio"
            ensure_dir(audio)
            stem = "ep"
            subprocess.run(
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                 "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "20",
                 str(audio / f"{stem}.mp3")],
                check=True,
            )
            cues = [
                {"start": 0.0, "end": 4.0, "text": "人这一生最怕的,不是走错路,而是走到最后才发现,自己一直在替别人赶路。"},
                {"start": 4.0, "end": 8.0, "text": "人生是旷野,不是轨道。"},
            ]
            (audio / f"{stem}.timing.json").write_text(json.dumps(cues, ensure_ascii=False), encoding="utf-8")

            result = run_glm(["subtitle"], project)
            self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
            ass = (project / "subtitles" / f"{stem}.ass").read_text(encoding="utf-8")
            self.assertIn("Dialogue:", ass)
            self.assertIn(",ZH,", ass)
            timing = json.loads((project / "subtitles" / f"{stem}.timing.json").read_text(encoding="utf-8"))
            self.assertGreater(len(timing), 2, "长句应被切成多句")
            self.assertTrue(all(len(c["zh"]) <= 14 for c in timing), [c["zh"] for c in timing])
            self.assertTrue((project / "subtitles" / f"{stem}.en.todo.md").exists(), "缺英文时应出待译清单")

    def test_subtitle_merges_english_when_provided(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            config = project / 'episode.yaml'
            config.write_text(
                config.read_text(encoding='utf-8')
                .replace('engine: voicestudio', 'engine: edge')
                .replace('bilingual: false', 'bilingual: true'),
                encoding='utf-8')
            audio = project / "audio"
            ensure_dir(audio)
            stem = "ep"
            subprocess.run(
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                 "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "20",
                 str(audio / f"{stem}.mp3")], check=True,
            )
            cues = [{"start": 0.0, "end": 2.0, "text": "人生是旷野。"},
                    {"start": 2.0, "end": 4.0, "text": "不是轨道。"}]
            (audio / f"{stem}.timing.json").write_text(json.dumps(cues, ensure_ascii=False), encoding="utf-8")
            subs = project / "subtitles"
            ensure_dir(subs)
            (subs / f"{stem}.en.json").write_text(json.dumps(["Life is a wilderness.", "Not a track."]), encoding="utf-8")

            result = run_glm(["subtitle"], project)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            ass = (subs / f"{stem}.ass").read_text(encoding="utf-8")
            # ⚠️ 断言里**不能带句点**:`stripCuePunct()` 会剥掉英文句尾的 "."
            # (2026-10-04 收口,见 SKILL.md 字幕节 —— 字幕本来就不带句读标点)。
            self.assertIn("Life is a wilderness", ass)
            self.assertIn(",EN,", ass)


@unittest.skipUnless(NODE, "需要 node")
class TestGateStillEnforced(unittest.TestCase):
    def test_body_pool_excludes_intro_clips_in_every_mode(self):
        """🔴 用户裁决(永久):每个素材全片只用一次。

        body_groups: 0(不拼段)曾经绕过这条 —— 过滤写在 `if (groups > 0)` 里,
        开场用过的 lead/slogan 又排进正文(ep009 首跑:正文第 1、2 段重播开场画面)。
        这里守住两个不变式,任一条被改回去就炸:
          1. 去重过滤在分支**之外**,两种模式都执行;
          2. 拼段长度校验按**结构**判断 —— 用 `bodyPlan !== sources` 这个引用比较会在
             bodyPool 是新数组时恒真,`for (const f of bucket)` 逐字符遍历 → probe('/') 崩。
        """
        src = (ROOT / "cli" / "lib" / "commands.mjs").read_text(encoding="utf-8")
        self.assertIn(
            "const bodyPool = sources.filter((f) => !introUsed.has(f));",
            src,
            "开场素材的去重必须无条件执行(不能只在 groups > 0 的分支里)",
        )
        self.assertIn(
            "clips.length && Array.isArray(bodyPlan[0])",
            src,
            "拼段长度校验必须按结构判断,不能用 bodyPlan !== sources 这种引用比较",
        )

    def test_visual_requires_episode_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = run_glm(["visual"], tmp)
            self.assertNotEqual(result.returncode, 0, "不在项目内应报错而不是静默成功")

    def test_subtitle_without_voice_fails_clearly(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["subtitle"], project)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("glm voice", result.stderr)


@unittest.skipUnless(NODE, "需要 node")
class TestFeedback(unittest.TestCase):
    def test_feedback_writes_report_with_ratios(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["feedback", "--hours", "0.6", "--interventions", "3",
                              "--metrics", "play=3200,digg=400,comment=20,collect=100,share=160"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("| 转发/点赞 | 0.400 |", report,
                          "互动结构比走 metric-profiles 渲染成表格(分母是点赞,不是播放)")
            self.assertIn("| 收藏/点赞 | 0.250 |", report)
            self.assertIn("不等于纯工时", report, "必须声明阶段间隔不是工时")
            self.assertNotIn("冷启动", report, "播放 3200 不该触发冷启动提醒")

    def test_feedback_warns_on_cold_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            run_glm(["feedback", "--metrics", "play=120,digg=5,share=1"], project)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("冷启动", report)

    def test_feedback_without_metrics_is_honest(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["feedback"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("未提供平台数据", report)

    # --- 平台口径(2026-10-08:抖音核心指标是收藏率,不是转发)-------------------
    # 8/1001 = 0.80%,线 2% → 差 2.5 倍;这是 ep007《我与地坛》后台真实数据
    EP007 = "play=1001,digg=17,comment=0,collect=8,share=0,follow=5,completion=1.04,bounce_2s=66.3"

    def test_douyin_core_metric_is_collect_rate(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["feedback", "--metrics", self.EP007], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("核心指标 = 收藏率 0.80%", report)
            self.assertIn("1 ⭐ | 收藏率", report, "收藏率必须是率表第一位并标星")
            self.assertNotIn("本赛道核心指标", report, "不许再把转发当跨平台通用核心指标")

    def test_rate_and_structure_denominators_are_not_mixed(self):
        """率(/播放)与结构比(/点赞)分两段渲染 —— 分母不同的东西不能混一张表比大小。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            run_glm(["feedback", "--metrics", self.EP007], project)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("率(/播放)", report)
            self.assertIn("互动结构(/点赞)", report)
            self.assertIn("内容结构参考,不是算法权重", report, "0.384 只作写作规则参考")

    def test_failing_list_follows_weight_order_not_activity(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            run_glm(["feedback", "--metrics", self.EP007], project)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("2 秒跳出率", report, "跳出率有硬判据,要单列在辅助判据里")
            tail = report[report.index("率表未达标"):]
            self.assertLess(tail.index("收藏率"), tail.index("转发"),
                            "未达标要按权重从高到低排 —— 转发达标了也不涨推荐位,不该优先修")

    def test_missing_metrics_are_not_fabricated(self):
        """后台拿不到的字段(复访率/铁粉互动)留 ⬜ 并提示去哪看,不编数、不误判未达标。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            run_glm(["feedback", "--metrics", "play=3200,digg=400,collect=100"], project)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("复访率", report)
            self.assertIn("缺数", report)
            self.assertNotIn("❌ 复访率", report)

    def test_platform_switch_changes_rubric(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["feedback", "--platform", "xiaohongshu",
                              "--metrics", "play=3200,digg=400,comment=20,collect=100,share=160"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("口径:小红书", report)
            self.assertIn("核心指标 = 收藏/点赞(藏赞比) 0.250", report)
            self.assertIn("24 小时", report, "考核周期口径也要跟着平台切")

    def test_unknown_platform_fails_loudly(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["feedback", "--platform", "weibo", "--metrics", "play=1"], project)
            self.assertNotEqual(result.returncode, 0, "未知平台不能静默套默认口径")
            self.assertIn("未知的发布平台", result.stderr + result.stdout)

    def test_handwritten_feedback_is_not_overwritten(self):
        """人工写的 review/FEEDBACK.md 是决策证据(ep007 的 DOU+ 四项诊断),命令不许覆盖。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            hand = project / "review" / "FEEDBACK.md"
            hand.parent.mkdir(parents=True, exist_ok=True)
            hand.write_text("# 人工复盘\n\nDOU+ 四项诊断 76/81/80/79\n", encoding="utf-8")
            result = run_glm(["feedback", "--metrics", self.EP007], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(hand.read_text(encoding="utf-8"), "# 人工复盘\n\nDOU+ 四项诊断 76/81/80/79\n",
                             "人工复盘被命令覆盖了")
            auto = (project / "review" / "FEEDBACK.auto.md").read_text(encoding="utf-8")
            self.assertIn("核心指标 = 收藏率", auto, "生成的复盘要落到 FEEDBACK.auto.md")
            self.assertIn("FEEDBACK.auto.md", result.stdout + result.stderr, "改落点必须显式警告")

    def test_generated_feedback_still_updates_in_place(self):
        """自己生成的那份带标记,第二次跑照常原地更新 —— 别把保护做成永久只读。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            run_glm(["feedback", "--metrics", self.EP007], project)
            first = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertIn("generated-by: glm feedback", first)
            result = run_glm(["feedback", "--metrics", "play=9000,digg=300,collect=250,share=90,comment=40"], project)
            self.assertEqual(result.returncode, 0, result.stderr)
            second = (project / "review" / "FEEDBACK.md").read_text(encoding="utf-8")
            self.assertNotEqual(first, second, "带标记的既有产物应当被更新而不是绕开")
            self.assertFalse((project / "review" / "FEEDBACK.auto.md").exists(),
                             "机器生成的文件不该触发 auto 绕行")


@unittest.skipUnless(NODE, "需要 node")
class TestPaidApiGate(unittest.TestCase):
    def test_api_refuses_draft_prompts_with_code_4(self):
        """出图提示词还是草稿时,必须拒绝调用外部 API,并以退出码 4 表示"需授权"。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            result = run_glm(["visual", "--api"], project)
            self.assertEqual(result.returncode, 4, f"应为 4,实际 {result.returncode}\n{result.stderr}")
            self.assertIn("草稿", result.stderr)

    def test_gen_image_reports_missing_key_without_leaking(self):
        script = ROOT / "cli" / "lib" / "gen_image.mjs"
        env = {k: v for k, v in os.environ.items() if k != "ZHIPUAI_API_KEY"}
        result = subprocess.run(
            [NODE, str(script), "--prompt-file", "/dev/null", "--out", "/tmp/nope.png"],
            capture_output=True, text=True, env=env,
        )
        self.assertEqual(result.returncode, 2)
        payload = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertFalse(payload["ok"])
        self.assertIn("no-key", payload["status"])
        self.assertNotIn("Bearer", result.stdout + result.stderr, "不得回显任何凭据形式的内容")


@unittest.skipUnless(NODE, "需要 node")
@unittest.skipUnless(FFMPEG, "需要 ffmpeg")
class TestCheckCatchesStaticVideo(unittest.TestCase):
    """本范式用静图 + Ken Burns 伪造动感,最大的失败模式是退化成静态图直拼。"""

    def _static_project(self, tmp):
        project = make_project(tmp)
        img = project / "visual" / "images"
        ensure_dir(img)
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
             "-f", "lavfi", "-i", "gradients=s=720x1280:c0=0x223344:c1=0x445566:d=1",
             "-frames:v", "1", str(img / "shot_01.jpg")], check=True,
        )
        # 单张静图直拼 10 秒,没有任何缩放运动
        static = project / "static_test.mp4"
        silent_video = project / "static_silent.mp4"
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
             "-loop", "1", "-i", str(img / "shot_01.jpg"), "-t", "10", "-r", "30",
             "-vf", "scale=720:1280", "-c:v", "libx264", "-pix_fmt", "yuv420p",
             "-an", str(silent_video)], check=True,
        )
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
             "-i", str(silent_video), "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono",
             "-shortest", "-c:v", "copy", "-c:a", "aac", str(static)], check=True,
        )
        timing = project / "subtitles" / "ep.timing.json"
        ensure_dir(timing.parent)
        timing.write_text(json.dumps(
            [{"start": 0, "end": 2, "zh": "测试句子", "en": "test"}] * 3, ensure_ascii=False
        ), encoding="utf-8")
        return project, static

    def test_static_video_fails_motion_check(self):
        with tempfile.TemporaryDirectory() as tmp:
            project, static = self._static_project(tmp)
            result = run_glm(["check", "--file", str(static)], project)
            self.assertEqual(result.returncode, 1, f"静图直拼应被拦下\n{result.stdout}")
            self.assertIn("静止", result.stderr + result.stdout)


@unittest.skipUnless(NODE, "需要 node")
class TestProseMetrics(unittest.TestCase):
    """文笔层必须是可机检的数,不是"感觉写得好"。

    指标单位用字幕行(复用 SUBTITLE 的断句器),因为对标字幕不带标点,
    按标点切句会失真 —— 这是实测踩过的坑。
    """

    def _analyze(self, text, max_chars=12):
        script = f"""
import {{ analyzeProse }} from {json.dumps(TEXT.as_uri())};
console.log(JSON.stringify(analyzeProse({json.dumps(text)}, {max_chars})));
"""
        result = node_eval(script)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_balanced_prose_scores_high(self):
        # 两句一组、长度对齐 —— 对标正文的主要形态
        text = "开心的时候有人可以分享,难过的时候有人愿意倾听。相处没有防备,聊天毫无顾忌。"
        stats = self._analyze(text)
        self.assertGreaterEqual(stats["balance_rate"], 0.45, stats)
        self.assertLessEqual(stats["avg_line_chars"], 12.5, stats)

    def test_balance_rate_is_reported_but_not_gated(self):
        """行长均匀度只报告不判定。

        实测它主要反映断句器(会贪心合并短碎片、天然把行长拉均匀),而不是写作者 ——
        拿它当门会让"故意写得参差"的样本也过关。这条测试锁住这个决定,
        防止以后有人把它又加回判据里。
        """
        stats = self._analyze("这一句话写得特别特别长而且完全没有节奏感可言。短句。另一句也完全不同。")
        self.assertIn("balance_rate", stats)
        # 参差输入也可能拿到高均匀度 —— 正说明它不能当判据
        self.assertGreater(stats["balance_rate"], 0.0)

    def test_digit_and_person_density_counted(self):
        stats = self._analyze("你有3000年的耐心,我只需要一扇窗。")
        self.assertGreater(stats["digit_per_k"], 0)
        self.assertGreater(stats["you_per_k"], 0)
        self.assertGreater(stats["wo_per_k"], 0)

    def test_script_check_reports_prose_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            (project / "SCRIPT.md").write_text(GOOD_SCRIPT, encoding="utf-8")
            result = run_glm(["script", "--check"], project)
        self.assertIn("文稿统计", result.stdout)


@unittest.skipUnless(NODE, "需要 node")
class TestTrailerAndPunchlineGates(unittest.TestCase):
    """收尾禁令与金句句式密度 —— 两条都来自"对标实测 + 外部方法论"的双重依据。

    外部方法论(网文)把「不是A,而是B」列为最毒的 AI 句式,但对标 50 秒里最多用 2 次。
    结论是**频次决定性质**:禁掉是错的,超密度才是问题。收尾则相反 —— 两边都禁。
    """

    def _check(self, body):
        with tempfile.TemporaryDirectory() as tmp:
            project = make_project(tmp)
            script = "## 旁白\n\n### 节拍 1 · 开场\n" + body + "\n"
            (project / "SCRIPT.md").write_text(script, encoding="utf-8")
            return run_glm(["script", "--check"], project)

    def test_summary_ending_is_an_error(self):
        result = self._check("他终于明白,这一切都是值得的。")
        self.assertEqual(result.returncode, 1)
        self.assertIn("升华式收尾", result.stderr)

    def test_trailer_ending_is_an_error(self):
        result = self._check("故事才刚刚开始。")
        self.assertEqual(result.returncode, 1)
        self.assertIn("预告式收尾", result.stderr)

    def test_punchline_within_limit_passes(self):
        body = "不是A而是B,不是C而是D。去爱,去生活。"
        result = self._check(body)
        self.assertNotIn("对标上限", result.stderr + result.stdout)

    def test_punchline_over_limit_warns(self):
        body = "不是A而是B,不是C而是D,不是E而是F。去爱,去生活。"
        result = self._check(body)
        self.assertIn("对标上限", result.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
