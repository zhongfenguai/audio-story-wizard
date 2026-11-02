/**
 * 取料端色域窗口判据的"本该报错"验证(2026-10-12,ep021 实案)。
 *
 * 跑法:node audio-story-video-wizard/tests/test_pool_color_window.mjs
 *
 * 实案背景:ep021 第一轮 `glm pool --n 8` 从 sea 包取到 8 条,其中 4 条越出账号窗口
 * (125.7° / 144.6° / 149.7° / 194.4°),越窗要到 `glm check` 才暴露 —— 那时素材已复制、
 * 台账已写、集已成型。本测试锁的是**取料这一层就拦住**。
 *
 * 覆盖:
 *   1. chooseFromPool 纯函数:fresh 优先、reused 兜底、缺口如实报;
 *   2. pickForEpisode 的 colorOk 是**硬过滤** —— 越窗的 fresh 不许把在窗的 reused 挤掉;
 *   3. 不传 colorOk = 不判色(老调用方零介入);
 *   3b. 摄影图与视频分 kind 取用，预览图不进池，色域缓存覆盖两种媒体;
 *   4. poolColorCache:只测缺项、未变不重测、同名换文件要重测、删掉的要清账、
 *      测不出色相不许钉死(下次仍重测)。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chooseFromPool, enforcePeopleQuota, listPool, pickForEpisode, poolColorCache, poolDir } from '../cli/lib/pool.mjs';

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}

const here = path.dirname(fileURLToPath(import.meta.url));
const TMP_PACK = '_test_pool_color';

/* ---------- 1. chooseFromPool ---------- */
console.log('chooseFromPool:');
{
  const fresh = [{ file: 'f1' }, { file: 'f2' }];
  const reused = [{ file: 'r1' }, { file: 'r2' }];
  check('够用时只取 fresh', JSON.stringify(chooseFromPool({ fresh, reused, need: 2 }).map((p) => p.file)) === '["f1","f2"]');
  check('不够才退 reused', JSON.stringify(chooseFromPool({ fresh, reused, need: 3 }).map((p) => p.file)) === '["f1","f2","r1"]');
  check('need=0 取空', chooseFromPool({ fresh, reused, need: 0 }).length === 0);
  const aged = [{ file: 'r_late.jpg', reusedIn: ['ep010'] }, { file: 'r_early.jpg', reusedIn: ['ep003'] }];
  check('reused 兜底按最久未用取（不许按池子文件名抓池头）',
    chooseFromPool({ fresh: [], reused: aged, need: 1 })[0]?.file === 'r_early.jpg');
  const colors = [
    { file: 'fresh_a', hue: 176 }, { file: 'fresh_b', hue: 186 },
  ];
  const old = [{ file: 'old_warm', hue: 158 }, { file: 'old_teal', hue: 180 }];
  const picked = chooseFromPool({ fresh: colors, reused: old, need: 3, hueOf: (entry) => entry.hue, maxSpread: 25 });
  check('逐条合格的素材仍须满足整集跨度',
    JSON.stringify(picked.map((entry) => entry.file)) === '["fresh_a","fresh_b","old_teal"]');
  const starved = chooseFromPool({ fresh: colors, reused: [old[0]], need: 3, hueOf: (entry) => entry.hue, maxSpread: 25 });
  check('不能跨窗口硬凑数量', starved.length === 2);
  const refill = chooseFromPool({ fresh: [old[0]], reused: [old[1]], need: 1,
    hueOf: (entry) => entry.hue, maxSpread: 25, fixedHues: [186] });
  check('补料必须兼容本集已有素材色相', refill[0]?.file === 'old_teal');
}

/* ---------- 1b. enforcePeopleQuota（2026-11-02 撞图实案） ---------- */
console.log('enforcePeopleQuota:');
{
  const entry = (file, people, reusedIn) => ({ file, people, reusedIn });
  const peopleOf = (e) => e.people;

  // picked 里没有人物图；候选同时有 fresh 人物和池头 reused 人物
  const mixed = [
    entry('a_reused_p.jpg', 1, ['ep001']),
    entry('b_fresh_np.jpg', 0, null),
    entry('c_fresh_np.jpg', 0, null),
    entry('d_fresh_p.jpg', 1, null),
  ];
  const freshPick = enforcePeopleQuota({
    picked: [mixed[1], mixed[2]], eligible: mixed, peopleOf, minPeople: 1,
  });
  check('quota 候选新鲜优先（不被池头复用图截胡）',
    freshPick.some((e) => e.file === 'd_fresh_p.jpg') && !freshPick.some((e) => e.file === 'a_reused_p.jpg'),
    JSON.stringify(freshPick.map((e) => e.file)));

  // 没有新鲜人物图时，按最久未用取；且注入项必须保留 reusedIn
  const onlyReused = [
    entry('old_a_p.jpg', 1, ['ep001']),
    entry('old_b_p.jpg', 1, ['ep010']),
    entry('x_np.jpg', 0, null),
    entry('y_np.jpg', 0, null),
  ];
  const reusedPick = enforcePeopleQuota({
    picked: [onlyReused[2], onlyReused[3]], eligible: onlyReused, peopleOf, minPeople: 1,
  });
  check('没有新鲜人物图时按「最久未用」取（ep001 先于 ep010）',
    reusedPick.some((e) => e.file === 'old_a_p.jpg') && !reusedPick.some((e) => e.file === 'old_b_p.jpg'),
    JSON.stringify(reusedPick.map((e) => e.file)));
  check('注入的复用人像保留 reusedIn（上层才报得出复用）',
    reusedPick.find((e) => e.file === 'old_a_p.jpg')?.reusedIn?.join(',') === 'ep001',
    JSON.stringify(reusedPick.find((e) => e.file === 'old_a_p.jpg')));
  check('minPeople=0 原样返回',
    enforcePeopleQuota({ picked: [onlyReused[2]], eligible: onlyReused, peopleOf, minPeople: 0 }).length === 1);
}

/* ---------- 1c. pickForEpisode 的人物配额接线 ---------- */
console.log('pickForEpisode 的人物配额:');
{
  const dir = poolDir(TMP_PACK);
  fs.mkdirSync(dir, { recursive: true });
  const files = ['a_used_p.jpg', 'b_fresh_np.jpg', 'c_fresh_np.jpg', 'd_fresh_np.jpg', 'e_fresh_p.jpg'];
  for (const f of files) fs.writeFileSync(path.join(dir, f), 'x');
  fs.writeFileSync(path.join(dir, 'POOL.md'), [
    '| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |',
    '|---|---|---|---|---|---|---|',
    ...files.map((f, i) => `| ${f} | 8${i}01 | 1080x1440 | 0s | sha256:x${i} | http://p | pool |`),
    '',
  ].join('\n'));
  const ledger = '| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |\n|---|---|---|---|---|---|---|\n'
    + '| a_used_p.jpg | 8001 | 1080x1440 | 0s | sha256:x0 | http://p | ep001 |\n';
  const people = { 'a_used_p.jpg': 1, 'e_fresh_p.jpg': 1 };
  const peopleOf = (e) => people[e.file] ?? 0;

  const freshPick = pickForEpisode({
    pack: TMP_PACK, need: 3, ledgerText: ledger, episode: 'ep041', kind: 'image', peopleOf, minPeople: 1,
  });
  check('pickForEpisode 在新鲜人物图够用时不会注入复用图',
    freshPick.picked.some((e) => e.file === 'e_fresh_p.jpg')
      && !freshPick.picked.some((e) => e.file === 'a_used_p.jpg'),
    JSON.stringify(freshPick.picked.map((e) => e.file)));
  check('报出新鲜人物图库存（供 cmdPool 提前警告）', freshPick.freshPeopleCount === 1,
    `freshPeopleCount=${freshPick.freshPeopleCount}`);

  const forced = pickForEpisode({
    pack: TMP_PACK, need: 3, ledgerText: ledger, episode: 'ep041', kind: 'image',
    peopleOf: (e) => (e.file === 'a_used_p.jpg' ? 1 : 0), minPeople: 1,
  });
  const injected = forced.picked.find((e) => e.file === 'a_used_p.jpg');
  check('新鲜人物图不够时才注入复用图', Boolean(injected),
    JSON.stringify(forced.picked.map((e) => e.file)));
  check('注入项带 reusedIn，cmdPool 的复用警告能命中',
    injected?.reusedIn?.join(',') === 'ep001', JSON.stringify(injected));
  check('没有新鲜人物图时库存报 0', forced.freshPeopleCount === 0,
    `freshPeopleCount=${forced.freshPeopleCount}`);

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 2/3. pickForEpisode + colorOk（真池目录 + 临时台账） ---------- */
console.log('pickForEpisode 的色域硬过滤:');
{
  const dir = poolDir(TMP_PACK);
  fs.mkdirSync(dir, { recursive: true });
  const files = ['a_teal.mp4', 'b_gold.mp4', 'c_teal.mp4'];
  for (const f of files) fs.writeFileSync(path.join(dir, f), 'x');
  // 池子台账：三条都在池内（入库集 = pool）；全局台账：b 被别的集用过 → b 是 reused
  fs.writeFileSync(path.join(dir, 'POOL.md'), [
    '| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |',
    '|---|---|---|---|---|---|---|',
    ...files.map((f, i) => `| ${f} | 9${i}00 | 1920x1080 | 20.0s | \`http://x\` | http://p | pool |`),
    '',
  ].join('\n'));
  const globalLedger = '| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |\n|---|---|---|---|---|---|---|\n| b_gold.mp4 | 9100 | 1920x1080 | 20.0s | `http://x` | http://p | ep020 |\n';
  const hueOf = { 'a_teal.mp4': 170, 'b_gold.mp4': 128, 'c_teal.mp4': 180 };
  const colorOk = (e) => hueOf[e.file] >= 150 && hueOf[e.file] <= 190;

  const noFilter = pickForEpisode({ pack: TMP_PACK, need: 3, ledgerText: globalLedger, episode: 'ep021' });
  check('不传 colorOk 时越窗的照样被取（旧行为，回归基线）',
    noFilter.picked.some((p) => p.file === 'b_gold.mp4'), JSON.stringify(noFilter.picked.map((p) => p.file)));

  const filtered = pickForEpisode({
    pack: TMP_PACK, need: 2, ledgerText: globalLedger, episode: 'ep021', colorOk,
  });
  check('越窗的 fresh 不许进 picked', !filtered.picked.some((p) => p.file === 'b_gold.mp4'),
    JSON.stringify(filtered.picked.map((p) => p.file)));
  check('报出越窗条数', filtered.outOfWindow === 1, `outOfWindow=${filtered.outOfWindow}`);
  check('在窗的 reused 能补上缺口', filtered.picked.length === 2 && filtered.shortfall === 0,
    JSON.stringify(filtered.picked.map((p) => p.file)));

  const starved = pickForEpisode({
    pack: TMP_PACK, need: 5, ledgerText: globalLedger, episode: 'ep021', colorOk,
  });
  check('在窗不够时 shortfall 如实报（不许拿越窗的凑数）',
    starved.picked.length === 2 && starved.shortfall === 3, `picked=${starved.picked.length} shortfall=${starved.shortfall}`);

  const lengths = { 'a_teal.mp4': 8, 'b_gold.mp4': 24, 'c_teal.mp4': 30 };
  const longEnough = pickForEpisode({
    pack: TMP_PACK, need: 2, ledgerText: globalLedger, episode: 'ep021',
    durationOk: (entry) => lengths[entry.file] >= 20,
  });
  check('短新料不能挤掉足长复用料',
    JSON.stringify(longEnough.picked.map((entry) => entry.file)) === '["c_teal.mp4","b_gold.mp4"]');
  check('片长缺口与色域分别报告', longEnough.tooShort === 1 && longEnough.outOfWindow === 0);
  const both = pickForEpisode({
    pack: TMP_PACK, need: 2, ledgerText: globalLedger, episode: 'ep021', colorOk,
    durationOk: (entry) => lengths[entry.file] >= 20,
  });
  check('片长与色域均为硬过滤', both.picked.length === 1 && both.shortfall === 1
    && both.tooShort === 1 && both.outOfWindow === 1);
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 3b. 摄影图与视频分开取 ---------- */
console.log('摄影图取料:');
{
  const dir = poolDir(TMP_PACK);
  fs.mkdirSync(dir, { recursive: true });
  const videos = ['v1.mp4'];
  const images = ['p1.jpg', 'p2.jpg'];
  const sheets = ['_sheet.png'];
  for (const f of [...videos, ...images, ...sheets]) fs.writeFileSync(path.join(dir, f), 'x');
  fs.writeFileSync(path.join(dir, 'POOL.md'), [
    '| 文件 | 源 id | 分辨率 | 时长 | 直链 | 页面 | 入库集 |',
    '|---|---|---|---|---|---|---|',
    '| v1.mp4 | 7001 | 1920x1080 | 20.0s | `http://x` | http://p | pool |',
    '| p1.jpg | 7002 | 1080x1440 | 0s | sha256:aa | http://p | pool |',
    '| p2.jpg | 7003 | 1080x1440 | 0s | sha256:bb | http://p | pool |',
    '',
  ].join('\n'));

  const videoPool = listPool(TMP_PACK);
  check('默认只列视频', JSON.stringify(videoPool.files) === '["v1.mp4"]', videoPool.files.join(','));
  const imagePool = listPool(TMP_PACK, { kind: 'image' });
  check('--images 只列摄影图', JSON.stringify(imagePool.files) === '["p1.jpg","p2.jpg"]', imagePool.files.join(','));
  check('_sheet.png 不算可用素材', !imagePool.files.includes('_sheet.png'));
  check('图片条目带 kind', imagePool.entries.every((entry) => entry.kind === 'image'));

  const picked = pickForEpisode({ pack: TMP_PACK, need: 2, ledgerText: '', episode: 'ep021', kind: 'image' });
  check('图片取料只从图片里挑', JSON.stringify(picked.picked.map((entry) => entry.file)) === '["p1.jpg","p2.jpg"]',
    picked.picked.map((entry) => entry.file).join(','));
  check('图片池容量按图片数', picked.poolSize === 2, `poolSize=${picked.poolSize}`);

  const measured = [];
  const colors = poolColorCache(TMP_PACK, (abs) => {
    measured.push(path.basename(abs));
    return { hue: 30, sat: 0.3, value: 0.5 };
  });
  check('色域缓存同时覆盖视频与图片', measured.sort().join(',') === 'p1.jpg,p2.jpg,v1.mp4', measured.join(','));
  check('色域缓存不把预览图当素材', !('_sheet.png' in colors.cache));

  fs.rmSync(path.join(dir, 'p1.jpg'));
  const afterDelete = poolColorCache(TMP_PACK, () => null);
  check('删图只清该图缓存', !('p1.jpg' in afterDelete.cache) && 'p2.jpg' in afterDelete.cache && 'v1.mp4' in afterDelete.cache,
    JSON.stringify(Object.keys(afterDelete.cache)));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 4. poolColorCache ---------- */
console.log('poolColorCache:');
{
  const dir = poolDir(TMP_PACK);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'one.mp4'), 'aaa');
  fs.writeFileSync(path.join(dir, 'two.mp4'), 'bbb');
  let calls = [];
  const measure = (abs) => { calls.push(path.basename(abs)); return { hue: 170, sat: 0.3, value: 0.5 }; };

  const r1 = poolColorCache(TMP_PACK, measure);
  check('首次两条都实测', calls.slice().sort().join(',') === 'one.mp4,two.mp4', calls.join(','));
  check('实测结果落盘 COLOR.json', fs.existsSync(path.join(dir, 'COLOR.json')));
  check('缓存带 hue', r1.cache['one.mp4'].hue === 170);

  calls = [];
  const r2 = poolColorCache(TMP_PACK, measure);
  check('文件未变 → 一条都不重测', calls.length === 0, calls.join(','));
  check('未变时仍返回全部条目', Object.keys(r2.cache).length === 2);

  fs.writeFileSync(path.join(dir, 'one.mp4'), 'aaaaaaaaaa');   // 同名换文件（size 变）
  calls = [];
  poolColorCache(TMP_PACK, measure);
  check('同名文件被换过 → 重测那一条', calls.join(',') === 'one.mp4', calls.join(','));

  calls = [];
  fs.rmSync(path.join(dir, 'two.mp4'));
  const r3 = poolColorCache(TMP_PACK, () => { calls.push('x'); return null; });
  check('池里删掉的条目从缓存清账', !('two.mp4' in r3.cache));

  fs.writeFileSync(path.join(dir, 'three.mp4'), 'ccc');
  calls = [];
  const r4 = poolColorCache(TMP_PACK, (abs) => { calls.push(path.basename(abs)); return null; });
  check('测不出色相 → 记 null', r4.cache['three.mp4'] === null, JSON.stringify(r4.cache['three.mp4']));
  calls = [];
  const r5 = poolColorCache(TMP_PACK, (abs) => { calls.push(path.basename(abs)); return { hue: 171, sat: 0.3, value: 0.5 }; });
  check('null 不钉死：下次仍重测并转正',
    calls.join(',') === 'three.mp4' && r5.cache['three.mp4'].hue === 171, calls.join(','));

  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? `\n✗ ${failed} 项失败` : '\n✓ 全部通过');
process.exit(failed ? 1 : 0);
