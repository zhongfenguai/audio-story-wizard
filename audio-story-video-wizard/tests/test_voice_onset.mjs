/**
 * 人声起声对齐判据的"本该报错"验证(2026-10-12,规则+判据+测试三件套之测试)。
 *
 * 跑法:node audio-story-video-wizard/tests/test_voice_onset.mjs
 *
 * 两条独立路径(过去都只有文档、没有判据,靠人耳发现):
 *   A. 字幕早到人声 —— cue 边界吸到句间静音中点,字幕先亮;
 *   B. 幻觉音节 —— 引擎在孤立成组的短书名里自补语气音节,句时长虚高。
 *
 * 覆盖:
 *   1. 绿:正常片(每字 0.20s / late 0.25s)→ 0 error 0 warning;
 *   2. 本该报错:A 严重(late >0.9s)→ error;中等(0.45~0.9s)→ warning;
 *   3. 本该报错:B 书名句每字虚高 → **error**(铁律 13f);
 *   4. 分级:B 命中但**不是书名** → 只 warning(引号收尾句可能是正常收尾拖长,不能一棍子打死);
 *   5. 🔴 防误报:每句 late 都卡在 0.44s(阈值下沿)→ 不许报 —— 这条守住的是
 *      "用句首静音**段全长**判"的错口径(那样 ep020 会有 16 句误报);
 *   6. 空/短输入不崩。
 */
import { voiceOnsetErrors } from '../cli/lib/commands.mjs';

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}

// 10 句,每句 10 个中文字 → 每字 0.20s(健康片实测 0.154~0.235,中位 0.202)
const base = Array.from({ length: 10 }, (_, i) => ({
  start: i * 2.4, end: i * 2.4 + 2.0, text: `第${'一二三四五六七八九十'[i]}句共十个汉字`,
}));
const flat = (v) => () => v;
const only = (idx, v, d = 0.25) => (t) => (Math.abs(t - base[idx].start) < 0.01 ? v : d);

// —— 1. 绿 ——
{
  const r = voiceOnsetErrors({ timing: base, lateOf: flat(0.25) });
  check('正常片 → 0 error 0 warning', r.errors.length === 0 && r.warnings.length === 0,
    [...r.errors, ...r.warnings].join(' | '));
}

// —— 2. A 路径:人声晚到 ——
{
  const r = voiceOnsetErrors({ timing: base, lateOf: only(3, 1.0) });
  check('late 1.0s → error「晚到 >0.9s」', r.errors.some((e) => e.includes('晚到 >0.9s')),
    [...r.errors, ...r.warnings].join(' | '));
}
{
  const r = voiceOnsetErrors({ timing: base, lateOf: only(3, 0.6) });
  check('late 0.6s → warning(不到 error)', r.warnings.some((w) => w.includes('晚到 0.45~0.9s'))
    && !r.errors.some((e) => e.includes('晚到')), [...r.errors, ...r.warnings].join(' | '));
}

// —— 3. B 路径:书名幻觉音节 ——
{
  const timing = base.map((s, i) => (i === 4
    ? { start: s.start, end: s.start + 3.0, text: '《老人与海》。' } // 4 字 → 0.30s/字
    : s));
  const r = voiceOnsetErrors({ timing, lateOf: flat(0.1) });
  check('书名句每字 0.30s → error「自补了语气音节」',
    r.errors.some((e) => e.includes('自补了语气音节')), [...r.errors, ...r.warnings].join(' | '));
}

// —— 4. 分级:非书名句同样虚高 → 只 warning ——
{
  const timing = base.map((s, i) => (i === 4 ? { ...s, end: s.start + 3.2 } : s));
  const r = voiceOnsetErrors({ timing, lateOf: flat(0.1) });
  check('非书名句虚高 → 只 warning', r.warnings.some((w) => w.includes('每字时长偏长'))
    && r.errors.length === 0, [...r.errors, ...r.warnings].join(' | '));
}

// —— 5. 防误报:late 卡在阈值下沿(错口径会全片误报) ——
{
  const r = voiceOnsetErrors({ timing: base, lateOf: flat(0.44) });
  check('late 全片 0.44s(阈值下沿)→ 不报', r.errors.length === 0 && r.warnings.length === 0,
    [...r.errors, ...r.warnings].join(' | '));
}

// 孤立短声会让 lateOf 返回 0；仍应要求听审，而不是误判为正常起声。
{
  const r = voiceOnsetErrors({ timing: base, lateOf: flat(0),
    silences: [[0.112417, 0.440625], [1.156292, 1.724292]] });
  check('短声后有明显静音 → error「疑似前导短声」',
    r.errors.some((e) => e.includes('疑似前导短声')), r.errors.join(' | '));
}
{
  const r = voiceOnsetErrors({ timing: base, lateOf: flat(0),
    silences: [[0.09, 0.13], [0.73, 1.03]] });
  check('紧贴主语音的弱起音素 → 不报前导短声',
    !r.errors.some((e) => e.includes('前导短声')), r.errors.join(' | '));
}
{
  const r = voiceOnsetErrors({ timing: base, lateOf: flat(0),
    silences: [[0, 0.9], [1.4, 1.7]] });
  check('正常开头静音和句间停顿 → 不报前导短声',
    !r.errors.some((e) => e.includes('前导短声')), r.errors.join(' | '));
}

// —— 6. 空/短输入不崩 ——
{
  check('timing 为空 → 0 条', voiceOnsetErrors({ timing: [], lateOf: flat(0) }).errors.length === 0);
  check('timing 太短(3 句)→ 跳过',
    voiceOnsetErrors({ timing: base.slice(0, 3), lateOf: flat(1.5) }).errors.length === 0);
  check('lateOf 缺失 → 不崩', voiceOnsetErrors({ timing: base }).errors.length === 0);
}

console.log(failed ? `\n${failed} 项未过` : '\n全部通过');
process.exit(failed ? 1 : 0);
