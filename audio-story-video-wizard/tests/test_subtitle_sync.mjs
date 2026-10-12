/**
 * 字幕同步判据的"本该报错"验证(2026-10-12,规则+判据+测试三件套之测试)。
 *
 * 跑法:node audio-story-video-wizard/tests/test_subtitle_sync.mjs
 *
 * 背景(ep020 实案):改 `[+X]` 留白 → 人声整体平移 → `glm assemble` 复用旧 ASS,
 * 成片字幕比人声晚 1.19s,用户听出来才发现的。这里把判据的三种输入都跑一遍:
 *   1. 绿:字幕时间轴新于配音 + 句句对得上 → 0 error;
 *   2. 本该报错:字幕 mtime 早于配音(mtime 级)→ 必须报;
 *   3. 本该报错:字幕 mtime 不旧但起声整体错位(touch 绕过 / 手改 ASS)→ 必须报;
 *   4. 容差:只有 3 句对不上(钩子白字 / 栏目语 / 书名开窗**故意让位**)→ 不许报。
 * 判据也得能"该绿时绿" —— 只测红灯会把容差调坏的写法一起放过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { subtitleSyncErrors } from '../cli/lib/commands.mjs';

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'subsync-'));
const voiceFile = path.join(tmp, 'epXXX.timing.json');
const subFile = path.join(tmp, 'epXXX.timing.json.sub');

// 配音:5 句,起声 0 / 1.5 / 3.0 / 4.5 / 6.0
const voice = Array.from({ length: 5 }, (_, i) => ({
  start: i * 1.5, end: i * 1.5 + 1.2, text: `第${i + 1}句`,
}));
// 字幕:每句切成 2 条 cue(start 与 start+0.6),与配音同刻起步
const cuesFrom = (offsets) => offsets.flatMap((t) => [
  { start: t, end: t + 0.6, zh: '前半' },
  { start: t + 0.6, end: t + 1.2, zh: '后半' },
]);
const sub = cuesFrom([0, 1.5, 3.0, 4.5, 6.0]);

fs.writeFileSync(voiceFile, JSON.stringify(voice));
fs.writeFileSync(subFile, JSON.stringify(sub));

const base = () => ({ voiceTimingFile: voiceFile, subTimingFile: subFile, voiceTiming: voice });

// —— 1. 绿:字幕比配音新 ——
{
  fs.utimesSync(voiceFile, new Date(1000 * 1000), new Date(1000 * 1000));
  fs.utimesSync(subFile, new Date(1000 * 2000), new Date(1000 * 2000));
  const errs = subtitleSyncErrors({ ...base(), subTiming: sub });
  check('同步且字幕更新 → 0 error', errs.length === 0, errs.join(' | '));
}

// —— 2. 本该报错:字幕比配音旧 ——
{
  fs.utimesSync(subFile, new Date(1000 * 1000), new Date(1000 * 1000));
  fs.utimesSync(voiceFile, new Date(1000 * 5000), new Date(1000 * 5000));
  const errs = subtitleSyncErrors({ ...base(), subTiming: sub });
  check('字幕旧于配音 → 报「字幕比配音旧」', errs.some((e) => e.includes('字幕比配音旧')), errs.join(' | '));
}

// —— 3. 本该报错:mtime 过关但内容整体错位(模拟 touch 绕过) ——
{
  fs.utimesSync(voiceFile, new Date(1000 * 1000), new Date(1000 * 1000));
  fs.utimesSync(subFile, new Date(1000 * 9000), new Date(1000 * 9000));
  const stale = cuesFrom([0.35, 1.85, 3.35, 4.85, 6.35]); // 整体晚 0.35s = 旧的 [+2.0] 留白
  const errs = subtitleSyncErrors({ ...base(), subTiming: stale });
  check('起声整体错位 → 报「找不到同刻 cue」', errs.some((e) => e.includes('找不到同刻 cue')), errs.join(' | '));
}

// —— 4. 容差:3 句让位(钩子白字 / 栏目语 / 书名开窗)不许报 ——
{
  fs.writeFileSync(subFile, JSON.stringify(sub));
  fs.utimesSync(voiceFile, new Date(1000 * 1000), new Date(1000 * 1000));
  fs.utimesSync(subFile, new Date(1000 * 2000), new Date(1000 * 2000));
  const suppressed = cuesFrom([3.0, 4.5]); // 前 3 句的底部字幕故意让位
  const errs = subtitleSyncErrors({ ...base(), subTiming: suppressed });
  check('3 句让位(容差内)→ 不报', errs.length === 0, errs.join(' | '));
}

// —— 5. 容差边界:4 句让位 → 必须报 ——
{
  const suppressed = cuesFrom([4.5]);
  const errs = subtitleSyncErrors({ ...base(), subTiming: suppressed });
  check('4 句让位(超容差)→ 报', errs.some((e) => e.includes('找不到同刻 cue')), errs.join(' | '));
}

// —— 6. 空输入不崩 ——
{
  check('配音时间轴为空 → 0 error', subtitleSyncErrors({ ...base(), voiceTiming: [], subTiming: sub }).length === 0);
  check('字幕为空 → 0 error', subtitleSyncErrors({ ...base(), subTiming: [] }).length === 0);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} 项未过` : '\n全部通过');
process.exit(failed ? 1 : 0);
