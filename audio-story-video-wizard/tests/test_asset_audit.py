"""素材准入判据 —— style-pack 第 3 层那几条必须有机器判据。

实案：ep008/ep009 两集 13 段实拍素材全是 1280×720（ep009 体检实测），
而且入库时改成中文名、没记来源 id，事后连"这批是谁抓的"都查不出来。
规则只写在文档里、没有判据，等于没过。

同时守住跨语言/跨文件漂移：抓取脚本的默认门槛（Python）与体检门槛（JS）
必须是同一个数，台账表尾必须还是表格（自动追加是 `open(path,'a')`）。
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")

ASSETS = ROOT / 'cli' / 'lib' / 'assets.mjs'
COMMANDS = ROOT / 'cli' / 'lib' / 'commands.mjs'
MEDIA = ROOT / 'cli' / 'lib' / 'media.mjs'
LEDGER_PY = ROOT / 'scripts' / 'asset_ledger.py'
PEXELS = ROOT / 'scripts' / 'fetch_pexels.py'
PIXABAY = ROOT / 'scripts' / 'fetch_pixabay.py'
RUNBOOK = ROOT / 'references' / 'production-runbook.md'
SKILL_MD = ROOT / 'SKILL.md'
STYLE_PACK = ROOT / 'references' / 'style-pack.md'
LEDGER_MD = ROOT / 'references' / '素材台账.md'
EPISODES = ROOT.parent / 'episodes'

# 调真判据，不复制逻辑：node -e 里 import assets.mjs 的某个导出，参数走 argv
HARNESS = """
import(process.argv[1] + '/cli/lib/assets.mjs').then((m) => {
  const out = m[process.argv[2]](JSON.parse(process.argv[3]));
  process.stdout.write(JSON.stringify(out));
}).catch((e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
"""


def _js(rel_fn, arg):
    assert NODE, '需要 node'
    r = subprocess.run(
        [NODE, '-e', HARNESS, str(ROOT), rel_fn, json.dumps(arg, ensure_ascii=False)],
        capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def audit(clips, ledger_text='', episode='ep010', **kw):
    return _js('auditAssets', dict({'clips': clips, 'ledgerText': ledger_text,
                                    'episode': episode}, **kw))


def _const(name):
    """读 assets.mjs 的导出常量 —— 门槛/分界这类数只能有一个定义处。"""
    assert NODE, '需要 node'
    r = subprocess.run(
        [NODE, '--input-type=module', '-e',
         f"import(process.argv[1] + '/cli/lib/assets.mjs').then(m => "
         f"process.stdout.write(String(m[process.argv[2]])))",
         str(ROOT), name],
        capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


CLIP_1080 = {'name': 'pexels_1.mp4', 'width': 1920, 'height': 1080, 'fps': 30}
CLIP_720 = {'name': 'pexels_2.mp4', 'width': 1280, 'height': 720, 'fps': 30}
ROW_1080 = '| pexels_1.mp4 | 1 | 1920x1080 | 20.0s | `http://a` | http://p | ep010 |'
ROW_720 = '| pexels_2.mp4 | 2 | 1280x720 | 20.0s | `http://b` | http://p | ep010 |'


@unittest.skipUnless(NODE, '需要 node')
class TestHeightFloor(unittest.TestCase):
    """第 1 条：台账里查得到的（= 建账后入库的新素材）必须阻塞；存量只提醒。"""

    def test_tracked_below_floor_is_error(self):
        out = audit([CLIP_720], ROW_720)
        self.assertTrue(out['errors'], '台账记着来源还低于门槛 = 明知故犯，必须阻塞')
        self.assertIn('高度门槛', out['errors'][0])

    def test_legacy_below_floor_is_warning_only(self):
        """存量豁免的判据是**集数**（ep < LEDGER_EPOCH_EP），不是「台账里查不到」。"""
        out = audit([CLIP_720], '', episode='ep007')
        self.assertEqual(out['errors'], [], '已出片的老素材不回改 —— 只提醒')
        self.assertTrue(any('存量' in w for w in out['warnings']))

    def test_over_floor_is_clean(self):
        clips = [dict(CLIP_1080, name='pexels_%d.mp4' % i) for i in range(1, 6)]
        ledger = '\n'.join(ROW_1080.replace('pexels_1', 'pexels_%d' % i).replace('| 1 |', '| %d |' % i)
                           for i in range(1, 6))
        out = audit(clips, ledger)
        self.assertEqual(out['errors'], [])
        self.assertEqual(out['warnings'], [])

    def test_floor_is_overridable_per_episode(self):
        out = audit([CLIP_720], ROW_720, minHeight=720)
        self.assertEqual(out['errors'], [], 'visual.min_clip_height 应能改门槛')


@unittest.skipUnless(NODE, '需要 node')
class TestPoolOrigin(unittest.TestCase):
    """第 6 条：制片只从池子取（2026-10-10 用户立规）。

    判据 = clips 的文件名必须能在池内找到**同名**（`glm pool` 是复制保名）——
    所以直抓、手工下、从上一集 cp 的素材都会被它判出来。
    分界是**集数**（`POOL_EPOCH_EP`），不是「台账里查不查得到」：
    台账缺行是第 5 条的阻塞项，两条判据不能互为前提（ep008/ep009 的老教训）。
    """

    def test_non_pool_clip_blocks_new_episodes(self):
        epoch = int(_const('POOL_EPOCH_EP'))
        out = audit([CLIP_1080], ROW_1080, episode='ep%03d' % epoch, poolNames=['pixabay_x.mp4'])
        self.assertTrue(out['errors'], 'ep >= POOL_EPOCH_EP 还在用池外素材 = 必须阻塞')
        self.assertIn('不在任何素材池里', out['errors'][0])

    def test_pool_clip_passes(self):
        epoch = int(_const('POOL_EPOCH_EP'))
        ep = 'ep%03d' % epoch
        clip = dict(CLIP_1080, name='pixabay_1.mp4')
        row = '| pixabay_1.mp4 | 1 | 1920x1080 | 20.0s | `http://a` | http://p | %s |' % ep
        out = audit([clip], row, episode=ep, poolNames=['pixabay_1.mp4'])
        self.assertEqual(out['errors'], [], '池内有同名 = 来自池子，不该阻塞')

    def test_transition_episodes_only_warn(self):
        clip = dict(CLIP_1080, name='pixabay_2.mp4')
        row = '| pixabay_2.mp4 | 2 | 1920x1080 | 20.0s | `http://b` | http://p | ep011 |'
        out = audit([clip], row, episode='ep011', poolNames=['pixabay_1.mp4'])
        self.assertEqual(out['errors'], [], 'ep < POOL_EPOCH_EP 是过渡期（已发布不回改），只提醒')
        self.assertTrue(any('过渡期' in w for w in out['warnings']))

    def test_empty_pool_warns_but_does_not_block(self):
        """池子一条都没有 = 供给侧问题（先建池），不是每段素材都取用违规。"""
        epoch = int(_const('POOL_EPOCH_EP'))
        out = audit([CLIP_1080], ROW_1080, episode='ep%03d' % epoch, poolNames=[])
        self.assertEqual([e for e in out['errors'] if '素材池' in e], [])
        self.assertTrue(any('先建池' in w for w in out['warnings']))

    def test_epoch_is_late_enough_and_cited_everywhere(self):
        v = int(_const('POOL_EPOCH_EP'))
        self.assertGreater(v, 11,
                           'POOL_EPOCH_EP 必须晚于 ep011 —— 它的素材是老路下的且已发布，判红 = 永远修不红')
        for p in (RUNBOOK, ROOT / 'references' / 'runtime-contract.md', STYLE_PACK):
            self.assertIn('POOL_EPOCH_EP', p.read_text(encoding='utf-8'),
                          f'{p.name} 没引用 POOL_EPOCH_EP —— 规则的分界不许散文另写一个数')


@unittest.skipUnless(NODE, '需要 node')
class TestLedger(unittest.TestCase):
    """第 5 条：台账是跨集查重的唯一凭据 —— 解析不了就等于没有判据。"""

    def test_parse_skips_header_and_prose(self):
        text = ('前言里有一句|不是表格\n'
                '| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |\n'
                '|---|---|---|---|---|---|---|\n' + ROW_1080 + '\n')
        rows = _js('parseLedger', text)
        self.assertEqual(len(rows), 1, '表头/分隔行/散文都不该被当成数据行')
        self.assertEqual(rows[0]['id'], '1')
        self.assertEqual(rows[0]['episode'], 'ep010')
        self.assertEqual(rows[0]['height'], 1080)

    def test_cross_episode_reuse_warns(self):
        out = audit([CLIP_1080], ROW_1080.replace('| ep010 |', '| ep007 |'))
        self.assertTrue(any('其他集数' in w for w in out['warnings']),
                        '同一源 id 用在别的集 = 同质化风险，必须点出来')

    def test_same_episode_twice_is_error(self):
        out = audit([CLIP_1080], ROW_1080 + '\n' + ROW_1080)
        self.assertTrue(any('只用一次' in e for e in out['errors']))

    def test_missing_ledger_row_warns_on_legacy_episode(self):
        out = audit([CLIP_1080], '', episode='ep007')
        self.assertTrue(any('没在台账' in w for w in out['warnings']))

    def test_missing_ledger_row_blocks_on_new_episode(self):
        """🔴 ep010 起没入账是**阻塞**：不补台账 = 高度门槛 + 跨集查重两条判据同时失效。
        老写法把「台账查不到」当存量证据 → 手工漏补台账的素材被静默豁免（ep008/009 的病根）。"""
        out = audit([CLIP_1080], '', episode='ep010')
        self.assertTrue(any('没在台账' in e for e in out['errors']),
                        'ep010 起手工入库/ cp 来的素材必须补台账，否则判据全瞎')

    def test_unknown_episode_stays_warning_not_silent(self):
        """集数解析不出来时不许静默放宽，也不许误阻塞 —— 要明说。"""
        out = audit([CLIP_1080], '', episode='')
        self.assertEqual(out['errors'], [], '集数不明不该拦出片')
        self.assertTrue(any('未传集数' in w for w in out['warnings']),
                        '不许静默按存量处理 —— 必须报出来')

    def test_real_ledger_ends_with_table(self):
        """自动追加是 open(path,'a') —— 表格后面写散文会把新行接到散文底下。"""
        lines = [ln for ln in LEDGER_MD.read_text(encoding='utf-8').split('\n') if ln.strip()]
        self.assertTrue(lines[-1].startswith('|'),
                        '素材台账.md 必须以表格行结尾，否则 fetch 脚本追加的记录不在表里')


@unittest.skipUnless(NODE, '需要 node')
class TestClipCountAndFps(unittest.TestCase):
    def test_below_min_count_warns(self):
        out = audit([dict(CLIP_1080, name='c%d.mp4' % i) for i in range(4)])
        self.assertTrue(any('准入线' in w for w in out['warnings']))

    def test_mixed_fps_warns(self):
        out = audit([dict(CLIP_1080, name='a.mp4', fps=30),
                     dict(CLIP_1080, name='b.mp4', fps=23.976)])
        self.assertTrue(any('帧率不统一' in w for w in out['warnings']))


class TestPublishedEpisodesNotBlocked(unittest.TestCase):
    """判据存在的目的是挡新稿，不是把已出片的 7 条一直判红 —— 旧集是沉没成本。

    ⚠️ 必须**只扫建账前的集数**：`glob('ep0*')` 会把 ep010+ 一起扫进来，
    而 ep010 起「没入账」已经改成阻塞项 —— 那会让这条测试在下一集出片时，
    以一个跟它名字完全不符的理由变红。
    """

    @unittest.skipUnless(NODE, '需要 node')
    def test_legacy_episodes_have_no_errors(self):
        ledger = LEDGER_MD.read_text(encoding='utf-8')
        epoch = int(_const('LEDGER_EPOCH_EP'))
        checked = 0
        for ep_dir in sorted(EPISODES.glob('ep*')):
            n = re.fullmatch(r'ep(\d+)', ep_dir.name)
            if not n or int(n.group(1)) >= epoch:
                continue
            clips = sorted((ep_dir / 'visual' / 'clips').glob('*.mp4'))
            if not clips:
                continue
            checked += 1
            out = audit([{'name': p.name} for p in clips], ledger, ep_dir.name)
            self.assertEqual(out['errors'], [], f'{ep_dir.name} 被判成阻塞: {out["errors"]}')
        # 哨兵：确认真的扫到了存量集（防 episodes 路径变）。**别写死个数** ——
        # ep003~ep006 的 `visual/` 目录已随出片清理（素材是过程产物，母片进 renders/ 就够），
        # 有 clips 的存量集本来就只剩 ep007~009；写死 5 会让这条**永远假红**（2026-10-09 实测 3）。
        # 2026-10-11:ep007~009 的 clips 也已清理（ep008 只剩 clips_unused）—— 存量集 clips 归零,
        # 哨兵从「至少扫到 1 条」降级为「扫不到就跳过」: clips 若日后重现(如老集返修),守卫自动复活。
        if checked == 0:
            self.skipTest('建账前的存量集 clips 已全部清理(2026-10-11 核实),无可扫对象')


@unittest.skipUnless(NODE, '需要 node')
class TestWiringGuards(unittest.TestCase):
    """文档里写了不算做完：默认值、调用点、常量一致都得机器兜住。"""

    def test_probe_reports_fps(self):
        body = MEDIA.read_text(encoding='utf-8').split('export function probe')[1]
        self.assertIn('fps', body[:2600], 'probe() 不返回 fps，帧率判据就是空的')

    def test_check_calls_asset_audit(self):
        src = COMMANDS.read_text(encoding='utf-8')
        self.assertIn('auditAssets(', src, 'glm check 没接上素材体检 —— 判据写了却没跑')
        self.assertIn('MIN_CLIP_HEIGHT', src)

    def test_both_fetch_scripts_enforce_floor_by_default(self):
        for script in (PEXELS, PIXABAY):
            src = script.read_text(encoding='utf-8')
            self.assertIn('MIN_HEIGHT_DEFAULT', src, f'{script.name} 没用共享门槛')
            self.assertIn('allow-low-res', src, f'{script.name} 缺放行开关')
            self.assertIn('LEDGER_DEFAULT', src, f'{script.name} 台账没有默认路径')
            self.assertIn('append_ledger(', src, f'{script.name} 不再自动记台账')

    def test_pixabay_resolves_key_from_file_not_only_env(self):
        """key 只认环境变量是不够的:抓素材的 agent 未必跑在交互式 shell 里,
        写在 .zshrc 的 export 它 source 不到 —— 必须「文件也能读到」(同 volc_tts.py)。"""
        src = PIXABAY.read_text(encoding='utf-8')
        for token in ('.pixabay_key', 'PIXABAY_API_KEY', 'KEY_CANDIDATES'):
            self.assertIn(token, src, f'fetch_pixabay.py 缺 {token} —— key 又只能靠 export')

    def test_single_source_of_truth_for_the_number(self):
        """Python 抓取端和 JS 体检端各写一个 1080，改一处漏一处就会互相打脸。"""
        py = int(_assignee(LEDGER_PY, 'MIN_HEIGHT_DEFAULT'))
        js = int(_assignee(ASSETS, 'MIN_CLIP_HEIGHT'))
        self.assertEqual(py, js)

    def test_orientation_comment_no_longer_claims_horizontal_margin(self):
        """旧注释把「选横版」当成画质保证，方向是反的 —— 卡画质的是高度。"""
        for script in (PEXELS, PIXABAY):
            self.assertNotIn('裁切需要横向余量', script.read_text(encoding='utf-8'))

    def test_fetch_streams_and_can_resume(self):
        """素材不能整读进内存，断了也不该从头再来。

        旧写法 `fp.write(_get(url))` 有两个连带毛病（2026-10-09 一并修）：
          - 并发 N 路 = N × 20MB 常驻内存；
          - 下载期间目标文件恒为 0 字节 —— 当天上午就因此误判「进程卡死」。
        改成先写 `<out>.part` + Range 续传后，正式文件**要么不存在、要么完整**，
        `sheet` / `glm check` 不会读到半个文件。
        """
        for script in (PEXELS, PIXABAY):
            src = script.read_text(encoding='utf-8')
            self.assertIn('def _download(', src, f'{script.name} 没有独立下载函数')
            self.assertIn('from media_download import download', src)
            src += (ROOT / 'scripts' / 'media_download.py').read_text(encoding='utf-8')
            self.assertIn('CHUNK', src, f'{script.name} 不流式落盘')
            # 用 assertTrue 而不是 assertNotIn：后者失败时会把整个源文件打进报告。
            # 另外这句只许盯「调用形态」（末尾带括号），别写成裸函数名 ——
            # 注释里引用旧写法做对比说明是正当的，不该被判红。
            self.assertTrue('fp.write(_get(' not in src,
                            f'{script.name} 又整读进内存了')
            self.assertIn('.part', src, f'{script.name} 不写 .part —— 没有断点续传')
            self.assertIn('Range', src, f'{script.name} 没带 Range 续传')

    def test_concurrency_only_in_download_ledger_stays_serial(self):
        """并发只许落在下载段；台账是追加写，必须回到串行。

        台账写串了，跨集查重（`glm check` 的素材审计）就失效 ——
        所以这条不是性能问题，是**判据完整性**问题。
        """
        for script in (PEXELS, PIXABAY):
            src = script.read_text(encoding='utf-8')
            self.assertIn('--jobs', src, f'{script.name} 缺 --jobs 开关')
            self.assertIn('ThreadPoolExecutor', src, f'{script.name} 没并发')
            i_down = src.index('ThreadPoolExecutor')
            i_led = src.rindex('append_ledger(args.ledger')
            self.assertGreater(i_led, i_down,
                               f'{script.name}: 台账可能落在并发段内被写串')

    def test_check_warns_on_half_downloaded_clips(self):
        """`.part` 是断点续传的产物，不是垃圾 —— `glm check` 必须出声。

        它不匹配素材的 `*.mp4` 过滤，所以不会被误当成素材；但也正因如此
        **没人会发现它**，只有重跑同一条 fetch 才会续传。不提醒的话，
        人会把它当垃圾删掉，白下一次。
        """
        src = COMMANDS.read_text(encoding='utf-8')
        self.assertIn('.part', src,
                      'glm check 不认未完成的下载 —— .part 会一直躺在 clips/ 里没人管')

    def test_fetch_accepts_explicit_episode(self):
        """台账「入库集」列不许恒空 —— 只靠 `-o` 路径推一定会漏。

        `episode_of()` 只认路径里恰好的 `epNNN` 段；素材下到候选池
        （如 `visual/_sea_candidates`）就推不出 → 第 7 列写空 →
        `glm check` 的跨集查重把「未填」误判成「来自别集」→ 报假警。
        ep010 实测就这么漏的（事后手工回填 10 行）。给出显式开关 + 推不出时出声，
        才算把根因修掉，而不是靠「记得下对目录」这个隐含前提。
        """
        src = PIXABAY.read_text(encoding='utf-8')
        self.assertIn('--episode', src, 'fetch_pixabay.py 没有显式入库集开关')
        self.assertIn('_norm_episode', src, '入库集输入没归一化（11 / ep11 / ep011 要都能收）')
        self.assertIn('入库集推不出', src, '推不出集数时不出声 —— 会静默写空列')
        # 真跑函数：「字符串在」不等于「归一化对」—— 首版正则写成 `ep?`（要求 e 必在），
        # 纯数字 '11' 会原样漏过、照样写空/写错列。这类坑只有执行才抓得到。
        import importlib
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        mod = importlib.import_module('fetch_pixabay')
        for raw, want in (('11', 'ep011'), ('ep11', 'ep011'), ('ep011', 'ep011'),
                          ('EP010', 'ep010'), ('', ''), (None, '')):
            self.assertEqual(want, mod._norm_episode(raw), f'{raw!r} 归一化错')

    def test_zero_byte_shell_is_redownloaded_not_skipped(self):
        """只判「文件在不在」会把 0 字节空壳当成下好了 —— 那是静默的坏素材。

        旧写法整读进内存，被中断时会在目标路径留一个 0 字节文件（2026-10-09
        ep010 的 `visual/_sea_candidates2/pixabay_138960.mp4` 就是）。重跑时
        `os.path.exists` 为真 → 打印「已存在，跳过」→ 一个 0 字节 mp4 进
        assemble 必炸，全程没人提醒。所以 exists 判断里必须带大小。
        """
        for script in (PEXELS, PIXABAY):
            src = script.read_text(encoding='utf-8')
            # 🔴 盯**结论**（存在性判断必须带大小），不盯某一种写法。
            #    原来断言字面 `os.path.getsize(out) == 0`；2026-10-09 把 pixabay 这段
            #    重构成 `on_disk = exists(...) and getsize(...) > 0`（等价，且把「跳过」
            #    与「补账」两条路分开）时误报 —— 判据没问题，是护栏盯到了实现细节。
            self.assertRegex(src, r'os\.path\.getsize\([^)]*\)\s*(?:==|>)\s*0',
                             f'{script.name}: 存在性判断没带大小 → 0 字节空壳会被当成「已下好」跳过')

    def test_check_names_the_zero_byte_shell_as_unfinished_download(self):
        """0 字节空壳不许混进「读不出分辨率」—— 那句会把人往转码方向带。

        两者的处置完全不同：空壳重跑 fetch 就好，坏编码要转码。判据本身能抓到
        0 字节（probe 失败 → height 为空），问题只在**归因文案**。
        """
        src = COMMANDS.read_text(encoding='utf-8')
        self.assertIn('0 字节空壳', src,
                      'glm check 把空壳说成「读不出分辨率」—— 归因错，人会去查编码')

    def test_runbook_points_at_the_fetch_scripts(self):
        """跑一集只读 runbook —— 抓取入口不在那儿，下一集还是手工下载 + 改名 + 丢台账。"""
        doc = RUNBOOK.read_text(encoding='utf-8')
        for token in ('fetch_pexels.py', 'fetch_pixabay.py', '--min-height', '素材台账.md'):
            self.assertIn(token, doc, f'production-runbook.md §4 少了 {token}')
        skill = SKILL_MD.read_text(encoding='utf-8')
        self.assertIn('references/production-runbook.md', skill,
                      '素材抓取入口必须能从 SKILL 找到操作手册')
        self.assertIn('style-pack.md', skill)


class TestStylePackStaysWired(unittest.TestCase):
    def test_pack_documents_the_criteria(self):
        doc = STYLE_PACK.read_text(encoding='utf-8')
        for token in ('--min-height', '素材台账.md', 'min_clip_height', 'faded-film'):
            self.assertIn(token, doc, f'style-pack.md 少了 {token}')

    def test_pack_leaves_region_check_to_humans(self):
        self.assertIn('机器认不出', STYLE_PACK.read_text(encoding='utf-8'),
                      '第 4 条（抽帧看地域）要写明留给人，别让判据假装覆盖它')


GLM = ROOT / 'cli' / 'glm.mjs'
PIPELINE = ROOT / 'cli' / 'lib' / 'pipeline.mjs'
GLM_ENTRY = ROOT / 'cli' / 'glm.mjs'


def _glm(args, cwd):
    return subprocess.run([NODE, str(GLM), *[str(a) for a in args]],
                          cwd=str(cwd), capture_output=True, text=True)


@unittest.skipUnless(NODE, '需要 node')
class TestVisualGateCount(unittest.TestCase):
    """style-pack 准入线的 5 段同时是 VISUAL 闸门（2026-10-08 从 4 抬上来）。

    4 段以前能过闸门，但「每个素材全片只用一次」之后开场吃掉 3 段，剩 1 段
    必然撞「正文素材不够」—— ep004 重跑实案。闸门要在建素材时就拦，不是等合成崩。
    """

    def _project(self, tmp):
        project = Path(tmp) / 'ep'
        r = _glm(['init', str(project), '--title', '闸门测试', '--duration', '54'], tmp)
        self.assertEqual(r.returncode, 0, r.stderr)
        # BRIEF 的判据在人类手里，dry-run 会先停在那儿 —— 逐段确认过去才打素材清点
        for stage, note in (('BRIEF', '选题已定'), ('BENCHMARKS', 'BRIEF 已确认')):
            _glm(['advance', '--to', stage, '--closing-status', '已确认', '--note', note], project)
        (project / 'visual' / 'clips').mkdir(parents=True, exist_ok=True)
        covers = project / 'assets' / 'covers'
        covers.mkdir(parents=True, exist_ok=True)
        for name in ('a.jpg', 'b.jpg'):
            (covers / name).write_text('x', encoding='utf-8')
        return project

    def _add_clips(self, project, count):
        for i in range(count):
            (project / 'visual' / 'clips' / ('c%d.mp4' % i)).write_text('x', encoding='utf-8')

    def _inventory(self, project):
        r = _glm(['run', '--dry-run'], project)
        out = (r.stdout + r.stderr).replace('\x1b[31m', '').replace('\x1b[32m', '')
        for line in out.splitlines():
            # 计划表里也有一行「提示词 + 素材清点」，真判据那行带冒号
            if '素材清点:' in line:
                return line.strip()
        self.fail('dry-run 没打素材清点 —— 闸门判据没跑到：%s' % out[:300])

    def test_four_clips_blocked_five_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = self._project(tmp)
            self._add_clips(project, 4)
            self.assertIn('✗ 不够', self._inventory(project))
            self.assertIn('需 ≥5', self._inventory(project))
            status = _glm(['status'], project).stdout
            self.assertIn('实拍素材 4 段(需 ≥5', status.replace('，', ','),
                          'glm status 的段数口径没跟闸门同源')
            self._add_clips(project, 5)
            line = self._inventory(project)
            self.assertIn('实拍 5 段', line)
            self.assertNotIn('不够', line)

    def test_episode_override_moves_the_gate(self):
        """`visual.min_clip_count` 对闸门和体检同时有效 —— 两处不能各判各的。"""
        with tempfile.TemporaryDirectory() as tmp:
            project = self._project(tmp)
            self._add_clips(project, 3)
            yaml = project / 'episode.yaml'
            yaml.write_text(yaml.read_text(encoding='utf-8')
                            .replace('visual:', 'visual:\n  min_clip_count: 3', 1),
                            encoding='utf-8')
            self.assertIn('✓', self._inventory(project))

    def test_gate_and_status_read_one_constant(self):
        """一个数写三处（闸门 / status / 体检）必然漂移 —— 都指向 MIN_CLIP_COUNT。"""
        for src in (PIPELINE.read_text(encoding='utf-8'), GLM_ENTRY.read_text(encoding='utf-8')):
            self.assertIn('MIN_CLIP_COUNT', src, 'VISUAL 段数下限没引用共享常量')
        self.assertNotIn('clips >= 4', PIPELINE.read_text(encoding='utf-8'))
        self.assertNotIn('nClips >= 4', GLM_ENTRY.read_text(encoding='utf-8'))
        doc = RUNBOOK.read_text(encoding='utf-8')
        self.assertIn('**≥5 段**', doc, 'runbook 的实拍门槛还写着 4 段')
        self.assertIn('MIN_CLIP_COUNT', doc)
        pack = STYLE_PACK.read_text(encoding='utf-8')
        self.assertIn('VISUAL 闸门', pack, 'style-pack 判据表没说 5 段是硬门')
        self.assertNotIn('建议 ≥4 段', COMMANDS.read_text(encoding='utf-8'))



def _assignee(path, name):
    for line in path.read_text(encoding='utf-8').split('\n'):
        if name in line and '=' in line.split('#')[0]:
            value = line.split('=', 1)[1].split('#')[0].strip()
            digits = ''.join(ch for ch in value if ch.isdigit())
            assert digits, f'{path.name}:{line} 里没有数字'
            return digits
    raise AssertionError(f'{path.name} 里找不到 {name}')


if __name__ == '__main__':
    unittest.main()


@unittest.skipUnless(NODE, '需要 node')
class TestColorVerdict(unittest.TestCase):
    """单条素材对着账号基线的判定 —— 2026-10-09 把这条判据从成品端前置到**下载之前**。

    为什么前置：素材 CDN 实测 ~100KB/s，一条 1080 要 1~3 分钟，而判据原来只挂在 `glm check` ——
    下完才被告知"这条 32° 偏暖"= 带宽和时间白烧。图库 API 的缩略图就是那条视频的真实帧
    （187KB / 2.2s），所以 `scripts/color_gate.py` 先测缩略图。
    """

    def _v(self, hue, value=0.5, sat=0.30):
        return _js('colorVerdict', {'hue': hue, 'value': value, 'sat': sat})

    def test_in_window_is_clean(self):
        out = self._v(170)
        self.assertTrue(out['ok'], out['reasons'])
        self.assertEqual([], out['reasons'])

    def test_window_boundaries_are_inclusive(self):
        """边界算"合格"：150/190 是窗口端点，判红要在**出了窗口**之后。"""
        self.assertTrue(self._v(150)['ok'], '下界 150° 被判红 = 判据写错')
        self.assertTrue(self._v(190)['ok'], '上界 190° 被判红 = 判据写错')

    def test_off_window_message_names_the_color_not_a_direction(self):
        """反向判据：旧文案是 `hue < 下界 ? 偏暖 : 偏蓝`，跨零就胡说。

        实测 349.7° 的红滩被报成「偏蓝(丢了治愈的暖)」，100° 的草绿被报成「偏暖」——
        判红本身没错，但**方向说反 = 换素材时往反方向换**。所以只能说色名。
        """
        out = self._v(349.7)
        self.assertFalse(out['ok'])
        self.assertIn('红/品红', out['reasons'][0])
        self.assertNotIn('偏蓝', out['reasons'][0])
        self.assertNotIn('偏暖', out['reasons'][0])

    def test_dark_and_over_saturated_are_caught(self):
        self.assertFalse(self._v(170, value=0.12)['ok'], '暗到网格里认不出必须拦')
        self.assertFalse(self._v(170, sat=0.95)['ok'], '荧光饱和会盖过字幕')


@unittest.skipUnless(NODE, '需要 node')
class TestMotifPackJudge(unittest.TestCase):
    """母题包（style-pack 第 2 层）从纯文档升成配置之后的判定（2026-10-09）。"""

    def _a(self, pack):
        return _js('auditMotifPack', pack)

    def test_unknown_name_blocks(self):
        """名字写错 = 这条口径从没生效，必须阻塞（与 skin 写错抛异常同一道理）。"""
        out = self._a('see')
        self.assertTrue(out['errors'])
        self.assertIn('没有这个母题包', out['errors'][0])

    def test_declared_retired_pack_only_warns(self):
        """拦颜色的是色域判据，不是这条；包与基线冲突只提醒。"""
        out = self._a('rural')
        self.assertEqual([], out['errors'])
        self.assertTrue(any('已出局' in w for w in out['warnings']))

    def test_missing_declaration_warns(self):
        out = self._a('')
        self.assertEqual([], out['errors'])
        self.assertTrue(any('没声明' in w for w in out['warnings']))

    def test_baseline_pack_is_clean(self):
        out = self._a('sea')
        self.assertEqual([], out['errors'])
        self.assertEqual([], out['warnings'])


@unittest.skipUnless(NODE, '需要 node')
class TestLedgerDedupe(unittest.TestCase):
    """台账按源 id 判重（待办 #20，2026-10-09 ep010 实案）。

    `append_ledger()` 原来只做"追加一行"，同一个 id 入账两次就写两行 ——
    而 `glm check` 的跨集查重是**按行数**判的，两行 = 「本集用了 2 遍」= **阻塞出片**，
    只能手工删行。这条护栏盯的是"重复记账不再发生"，不是"多一条提示"。
    """

    @classmethod
    def setUpClass(cls):
        import importlib
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        cls.al = importlib.import_module('asset_ledger')

    def _append(self, path, episode='ep011', **kw):
        return self.al.append_ledger(path, kw.get('filename', 'pixabay_5331.mp4'),
                                     kw.get('source_id', 5331), 1920, 1080, '11.8',
                                     'http://a/x.mp4', 'http://p/x', episode)

    def test_second_append_writes_no_duplicate_row(self):
        d = tempfile.mkdtemp()
        p = os.path.join(d, 'ledger.md')
        _w, dup1 = self._append(p)
        self.assertIsNone(dup1, '第一次入账不该判成重复')
        _w, dup2 = self._append(p)
        self.assertIsNotNone(dup2, '第二次必须被拒（返回已存在的那一行）')
        with open(p, encoding='utf-8') as fp:
            rows = [l for l in fp if l.startswith('| pixabay')]
        self.assertEqual(1, len(rows), '同一个源 id 只许一行')

    def test_reuse_tells_which_episode_already_used_it(self):
        """跨集复用要看得见：拒写重复行的同时，得说清"哪一集已经用过了"。"""
        d = tempfile.mkdtemp()
        p = os.path.join(d, 'ledger.md')
        self._append(p, episode='ep011')
        _w, dup = self._append(p, episode='ep012')
        self.assertEqual('ep011', self.al.episode_col(dup))

    def test_duplicate_row_would_have_blocked_the_episode(self):
        """反证：真出现两行时，`glm check` 的判据确实会**阻塞** —— 这就是判重的代价。"""
        row = '| pixabay_5331.mp4 | 5331 | 1920x1080 | 11.8s | `http://a` | http://p | ep011 |'
        clips = [{'name': 'pixabay_5331.mp4', 'width': 1920, 'height': 1080, 'fps': 30}]
        out = audit(clips, '\n'.join([row, row]), episode='ep011')
        self.assertTrue(any('出现 2 次' in e for e in out['errors']),
                        '判据不拦重复行 = 这条护栏没有代价，测了个空')

    def test_single_row_cross_episode_is_warning_only(self):
        """判重之后剩下的正常形态：一行、入库集是别的集数 → 同质化**提醒**，不阻塞。"""
        row = '| pixabay_5331.mp4 | 5331 | 1920x1080 | 11.8s | `http://a` | http://p | ep010 |'
        clips = [{'name': 'pixabay_5331.mp4', 'width': 1920, 'height': 1080, 'fps': 30}]
        out = audit(clips, row, episode='ep011')
        self.assertEqual([], out['errors'])
        self.assertTrue(any('与其他集数重复' in w for w in out['warnings']))
