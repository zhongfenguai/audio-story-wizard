/**
 * 稿子 2.0 判据的"本该报错"验证(2026-10-11,规则+判据+测试三件套之测试)。
 *
 * 跑法:node audio-story-video-wizard/tests/test_framework2_checks.mjs
 *
 * 覆盖:
 *   1. 样稿绿:ep017(证词型)/ep018(物串型)在 framework:2 下 errors 为空;
 *   2. 本该报错:ep016(老六拍)被强制 framework:2 时必须报「认知槽缺失」——
 *      判据不跑"本该报错"的存量,单测绿了也可能是判据根本没生效;
 *   3. 默认值翻转(2026-10-11 用户拍板「后续所有的稿子都走 2.0」):
 *      episode 不写 framework 时默认按 2.0 判(ep016 裸配置 → 报认知槽);
 *      老集回退路径:显式写 framework:1 → 2.0 判据一条都不许动;
 *   4. 落点轮换:伪造连续两集同型历史 → 本集第三集同型必须报警告;
 *   5. 落点声明:末拍标题不含三选型 → 报警告;同时留两个候选名 → 也报警告;
 *   6. 骨架:object-chain 预设自带认知槽拍,且末拍占位会教写手"只能留一个";
 *   7. 骨架默认:episode 不写 script 键 → renderScriptTemplate 也出 2.0 槽位骨架。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseScript, validateScript, renderScriptTemplate } from '../cli/lib/text.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const EPISODES = path.resolve(here, '..', '..', 'episodes');
const budget = { beats: 6, char_budget: 335, duration_s: 81, wpm: 248 };

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}
function load(ep) {
  return parseScript(fs.readFileSync(path.join(EPISODES, ep, 'SCRIPT.md'), 'utf8'));
}
const ep2 = (template) => ({
  beats: 6, wpm: 248, subtitle: { max_chars: 12 }, visual: {},
  script: { framework: 2, template },
});

// 1. 样稿绿:两集在 framework:2 下无 error
for (const [ep, template] of [['ep017', 'testimony'], ['ep018', 'object-chain']]) {
  const v = validateScript(load(ep), ep2(template), budget, { endingHistory: [] });
  check(`${ep}(${template})framework:2 errors 为空`, v.errors.length === 0, v.errors.join(' | '));
}

// 2. 本该报错:ep016(老六拍)强制 framework:2 → 必须报认知槽缺失
{
  const v = validateScript(load('ep016'), ep2('six-beat'), budget, { endingHistory: [] });
  check('ep016 强制 2.0 → 报「认知槽缺失」', v.errors.some((e) => e.includes('认知槽')), v.errors.join(' | ') || '(无 error)');
}

// 3a. 默认值翻转(2026-10-11):ep016 不写 framework → 默认按 2.0 判,必须报认知槽
{
  const v = validateScript(load('ep016'), { beats: 6, wpm: 248, subtitle: {}, visual: {} }, budget);
  check('ep016 不带 framework → 默认 2.0 生效(报认知槽)',
    v.errors.some((e) => e.includes('认知槽')), v.errors.join(' | ') || '(无 error)');
}

// 3b. 老集回退:ep016 显式 framework:1 → 2.0 判据零介入
{
  const legacy = { beats: 6, wpm: 248, subtitle: {}, visual: {}, script: { framework: 1 } };
  const v = validateScript(load('ep016'), legacy, budget);
  const leaked = [...v.errors, ...v.warnings].filter((m) => m.includes('稿子 2.0') || m.includes('落点型'));
  check('ep016 显式 framework:1 → 无 2.0 判据消息(回退路径)', leaked.length === 0, leaked.join(' | '));
}

// 4. 落点轮换:历史已有两集「回环」→ 本集(ep018,回环)必须报警告
{
  const history = [{ episode: 'ep0x1', type: '回环' }, { episode: 'ep0x2', type: '回环' }];
  const v = validateScript(load('ep018'), ep2('object-chain'), budget, { endingHistory: history });
  check('连续三集同落点型 → 报警告', v.warnings.some((w) => w.includes('已连续 3 集')));
  const mixed = validateScript(load('ep018'), ep2('object-chain'), budget,
    { endingHistory: [{ episode: 'ep0x1', type: '反问' }, { episode: 'ep0x2', type: '回环' }] });
  check('前两集不同型 → 不报轮换', !mixed.warnings.some((w) => w.includes('已连续 3 集')));
}

// 5. 落点声明:抹掉末拍标题的三选型 → 报"没声明";塞两个候选名 → 报"只能留一个"
{
  const s = load('ep018');
  s.beats[s.beats.length - 1].title = '节拍 6 · 情绪落点(梦的回文)';
  const none = validateScript(s, ep2('object-chain'), budget, { endingHistory: [] });
  check('末拍标题无三选型 → 报"没声明"', none.warnings.some((w) => w.includes('没声明落点型')));
  const s2 = load('ep018');
  s2.beats[s2.beats.length - 1].title = '节拍 6 · 情绪落点(回环/陈述留白)';
  const two = validateScript(s2, ep2('object-chain'), budget, { endingHistory: [] });
  check('末拍标题留两个候选 → 报"只能留一个"', two.warnings.some((w) => w.includes('只能留一个')));
}

// 6. 骨架:object-chain 预设必须自带认知槽拍;末拍占位同时含三个候选名 → 被判"只能留一个"(教写手提名)
{
  const md = renderScriptTemplate(ep2('object-chain'), budget);
  const skeleton = parseScript(md);
  check('object-chain 骨架含「认知」拍', skeleton.beats.some((b) => b.title.includes('认知')));
  const v = validateScript(skeleton, ep2('object-chain'), budget, { endingHistory: [] });
  check('骨架末拍占位 → 报"只能留一个"(逼写手提名)', v.warnings.some((w) => w.includes('只能留一个')));
}

// 7. 骨架默认翻转:episode 连 script 键都不写 → renderScriptTemplate 也出 2.0 槽位骨架(含认知拍)
{
  const bare = { beats: 6, wpm: 248, subtitle: { max_chars: 12 }, visual: {} };
  const md = renderScriptTemplate(bare, budget);
  const skeleton = parseScript(md);
  check('裸 episode → 骨架默认 2.0(含「认知」拍)', skeleton.beats.some((b) => b.title.includes('认知')),
    skeleton.beats.map((b) => b.title).join(' | '));
  // framework:1 回退时骨架也回旧六拍(对比组,防"判据退了骨架没退")
  const md1 = renderScriptTemplate({ ...bare, script: { framework: 1 } }, budget);
  check('framework:1 → 骨架回旧六拍(无「认知」拍)',
    !parseScript(md1).beats.some((b) => b.title.includes('认知')));
}

console.log(failed ? `\n${failed} 项未过` : '\n全部通过');
process.exit(failed ? 1 : 0);