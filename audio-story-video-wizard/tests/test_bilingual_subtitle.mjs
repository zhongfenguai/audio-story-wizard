/**
 * 双语字幕的落地判据 + 对齐口径(2026-10-12,ep017/ep019 实案)。
 *
 * 跑法:node audio-story-video-wizard/tests/test_bilingual_subtitle.mjs
 *
 * 实案:ep017 / ep019 的 `en.json`(48 / 49 条)翻译做好了,ASS 里 EN 轨却是 **0 行**,
 * 母片照出、照发。根因 = `glm subtitle` 旧写法「条数不等 → 整份忽略 + 只 warn + 退出码 0」,
 * 而 `glm check` 只有"英文没翻译"一条,看不见"翻译了没并进成片"。6 集里中过 3 集。
 *
 * 覆盖:
 *   1. alignEnglishByZh —— 纯数组等长(按位)/ 不等长(报缺不整份丢)/ at 锚漂移免疫 /
 *      zh 锚标点大小写不敏感 / 重复句按序各取一条;
 *   2. bilingualSubtitleErrors —— 该报错的三种(bilingual 却零英文、只并了一半、没声明双语时不许误报);
 *   3. 🔴 拿**存量真数据**跑:ep017/ep019 必须红、ep016/ep018/ep021 必须绿
 *      (单测绿 ≠ 判据生效,这条是本项目立过的规矩)。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { alignEnglishByZh, bilingualSubtitleErrors } from '../cli/lib/commands.mjs';

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}

const here = path.dirname(fileURLToPath(import.meta.url));
const EPISODES = path.resolve(here, '..', '..', 'episodes');
const cue = (start, end, zh) => ({ start, end, zh, en: '' });

/* ---------- 1. alignEnglishByZh ---------- */
console.log('alignEnglishByZh:');
{
  const cues = [cue(0, 1, '甲'), cue(1, 2, '乙'), cue(2, 3, '丙')];

  const a = alignEnglishByZh(cues, ['A', 'B', 'C']);
  check('纯数组等长 → 按位置全配上', a.en.join(',') === 'A,B,C' && !a.uncovered.length, JSON.stringify(a.en));
  check('等长时不报漂移', a.drift === false);

  // 句数漂了：字幕 4 句、翻译只有 3 条，且没带任何锚
  // → 函数只报信号(anchored=0 + uncovered 非空)，**调用方必须拒绝**：
  //   旧写法「整份丢」= 少一半字幕；只补 uncovered 又变成「按位置硬凑」= 错一位整条挂错英文。
  const drifted = alignEnglishByZh([...cues, cue(3, 4, '丁')], ['A', 'B', 'C']);
  check('漂一句时给出信号：anchored=0（纯按位置）+ uncovered 非空 → 调用方据此报错',
    drifted.anchored === 0 && drifted.uncovered.join(',') === '丁', JSON.stringify(drifted));
  check('漂移被标出来', drifted.drift === true);
  check('条数不等 + 无锚 → 调用方的判据成立（countOff）',
    drifted.anchored === 0 && 3 !== 4 && drifted.uncovered.length > 0);

  // 等长的纯数组仍可用（只是脆），anchored=0 但 uncovered 空 → 放行 + warn
  const equalPlain = alignEnglishByZh(cues, ['A', 'B', 'C']);
  check('等长纯数组放行（带漂移警告），不因"没锚"就误拦',
    equalPlain.uncovered.length === 0 && equalPlain.drift === false);

  const short = alignEnglishByZh(cues, ['A', 'B', 'C', 'D', 'E']);
  check('翻译多于字幕 → 多出来的进 unused', short.unused.join(',') === 'D,E', JSON.stringify(short.unused));

  // at 锚：字幕顺序/句数怎么漂都认得回来
  const anchored = alignEnglishByZh(
    [cue(7.885, 9.0, '新婚才四个月 母亲病重'), cue(20.1, 21.0, '他管妻子叫三三')],
    [{ at: 20.1, en: 'He called his wife Sansan' }, { at: 7.9, en: 'married only four months' }],
  );
  check('at 锚按起声时间配对（顺序打乱也无所谓）',
    anchored.en[0] === 'married only four months' && anchored.en[1] === 'He called his wife Sansan',
    JSON.stringify(anchored.en));
  check('at 锚全配上 → uncovered 空、不报漂移', !anchored.uncovered.length && anchored.drift === false);

  const zhAnchored = alignEnglishByZh(
    [cue(0, 1, '船在河里走 冷得不行')],
    [{ zh: '船在河里走，冷得不行。', en: 'the boat crawled up the river, bitter cold' }],
  );
  check('zh 锚忽略标点差异也能配上', zhAnchored.en[0]?.startsWith('the boat'), JSON.stringify(zhAnchored.en));

  const caseless = alignEnglishByZh(
    [cue(0, 1, '甲')],
    [{ at: 0, en: 'Hello There' }],
  );
  check('at 命中后英文原样保留(不改大小写)', caseless.en[0] === 'Hello There', JSON.stringify(caseless.en));

  const dup = alignEnglishByZh(
    [cue(0, 1, '好的'), cue(5, 6, '好的')],
    [{ at: 0, en: 'ok' }, { at: 5, en: 'alright' }],
  );
  check('重复句按 at 各归各，不会两条抢同一句', dup.en.join(',') === 'ok,alright', JSON.stringify(dup.en));
}

/* ---------- 2. bilingualSubtitleErrors ---------- */
console.log('bilingualSubtitleErrors:');
{
  const mixed = [
    { zh: '甲', en: 'A' },
    { zh: '乙', en: '' },
    { zh: '丙', en: 'C' },
  ];
  check('bilingual=true 且 EN 轨=0 → 报错',
    bilingualSubtitleErrors({ bilingual: true, subTiming: [{ zh: '甲', en: '' }, { zh: '乙', en: '' }] }).length === 1);
  check('半并进去(2/3)也报错',
    bilingualSubtitleErrors({ bilingual: true, subTiming: mixed }).length === 1,
    JSON.stringify(bilingualSubtitleErrors({ bilingual: true, subTiming: mixed })));
  check('全配上 → 不报',
    bilingualSubtitleErrors({ bilingual: true, subTiming: [{ zh: '甲', en: 'A' }] }).length === 0);
  check('明确关掉双语 → 不许误报',
    bilingualSubtitleErrors({ bilingual: false, subTiming: [{ zh: '甲', en: '' }] }).length === 0);
  check('字幕还没生成 → 不在这条判据里报',
    bilingualSubtitleErrors({ bilingual: true, subTiming: [] }).length === 0);
  const ass = 'Dialogue: 0,0:00:01.00,0:00:02.00,ZH,,0,0,0,,甲\n'
    + 'Dialogue: 0,0:00:01.00,0:00:02.00,EN,,0,0,0,,A\n';
  check('只有 ASS 时按 ASS 判(双语齐 → 不报)',
    bilingualSubtitleErrors({ bilingual: true, assText: ass }).length === 0);
  check('只有 ASS 时按 ASS 判(缺 EN → 报)',
    bilingualSubtitleErrors({ bilingual: true, assText: ass.replace(',EN,', ',XX,') }).length === 1);
}

/* ---------- 3. 拿存量真数据跑（判据不跑"本该报错"的存量 = 白立） ---------- */
console.log('存量真数据:');
{
  const read = (e) => {
    const f = path.join(EPISODES, e, 'subtitles', `${e}.timing.json`);
    if (fs.existsSync(f)) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* 走 ASS */ } }
    const ass = path.join(EPISODES, e, 'subtitles', `${e}.ass`);
    return { assText: fs.existsSync(ass) ? fs.readFileSync(ass, 'utf8') : '' };
  };
  const verdict = (e) => {
    const d = read(e);
    const errs = bilingualSubtitleErrors({
      bilingual: true, subTiming: Array.isArray(d) ? d : undefined, assText: d.assText,
    });
    return errs.length;
  };
  // 2026-10-30 ep011–ep040 已删除(存量作品目录清理),真数据用例改为"有目录才跑"。
  const has = (e) => fs.existsSync(path.join(EPISODES, e, 'subtitles'));
  const red = ['ep017', 'ep019', 'ep020'].filter(has);
  const green = ['ep016', 'ep018', 'ep021'].filter(has);
  for (const e of red) check(`${e} 只烧了中文 → 判据必须红`, verdict(e) === 1, `实际 ${verdict(e)}`);
  for (const e of green) check(`${e} 双语齐全 → 判据必须绿`, verdict(e) === 0, `实际 ${verdict(e)}`);
  if (!red.length && !green.length) console.log('  · 存量双语实案目录已清理,本用例仅保留合成夹具部分');
}

console.log(failed ? `\n✗ ${failed} 项失败` : '\n✓ 全部通过');
process.exit(failed ? 1 : 0);
