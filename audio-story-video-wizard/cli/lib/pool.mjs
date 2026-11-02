/** 可选本地候选缓存：按质量选取、复制并记录来源；不决定书目、账号色域或新集取料路线。 */
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_ROOT } from './project.mjs';
import { parseLedger } from './assets.mjs';

export const POOL_ROOT = path.join(SKILL_ROOT, 'assets', 'pool');

const POOL_MEDIA = {
  video: /\.mp4$/i,
  image: /\.(jpe?g|png|webp)$/i,
};

function poolFiles(dir, kind) {
  const re = POOL_MEDIA[kind];
  if (!re) throw new Error(`未知池子媒体类型：${kind}`);
  return fs.readdirSync(dir)
    .filter((f) => re.test(f) && !(kind === 'image' && /_sheet\.png$/i.test(f)))
    .sort();
}

/** 池子目录 / 池子台账（格式与全局台账完全一致，`parseLedger` 直接复用）。 */
export function poolDir(pack) { return path.join(POOL_ROOT, String(pack)); }
export function poolLedger(pack) { return path.join(poolDir(pack), 'POOL.md'); }

/**
 * 池子里「文件 + 账」都齐的条目。
 *
 * `raw` 是 POOL.md 的**原始表格行**：取用时要把整行抄进全局台账，
 * 而 `parseLedger` 只解析了 4 列（丢了直链/页面/时长）—— 所以这里自己收整行。
 *
 * @param {string} [o.kind]      'video'（默认）| 'image' —— 决定从池子里取哪种媒体
 * @returns {{entries: Array, missingLedger: string[], files: string[]}}
 *          entries[i] = {file, abs, id, width, height, raw, kind}
 */
export function listPool(pack, { kind = 'video' } = {}) {
  const dir = poolDir(pack);
  if (!fs.existsSync(dir)) return { entries: [], missingLedger: [], files: [] };
  const files = poolFiles(dir, kind);
  let text = '';
  try { text = fs.readFileSync(poolLedger(pack), 'utf8'); } catch { /* 没台账 = 全缺账 */ }
  const rows = parseLedger(text);
  const rawOf = new Map();
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cell0 = t.slice(1).split('|')[0].trim().replace(/^`|`$/g, '');
    if (cell0 && cell0 !== '文件' && !/^[-: ]+$/.test(cell0)) rawOf.set(cell0, t);
  }
  const byFile = new Map(rows.map((r) => [r.file, r]));
  const entries = [];
  const missingLedger = [];
  for (const f of files) {
    const r = byFile.get(f);
    if (r) entries.push({ file: f, abs: path.join(dir, f), id: r.id, width: r.width, height: r.height, raw: rawOf.get(f) || '', kind });
    else missingLedger.push(f);
  }
  return { entries, missingLedger, files };
}

/**
 * 从池子挑 need 条给本集。
 *
 * 优先挑**没被任何集用过**的（fresh）；不够才退而用别人用过的（reused，带 `reusedIn`）。
 * 「一条素材间隔 ≥10 集」这条纪律由**池子大小**保证（≥ 6×10 = 60 条/pack），不靠人记。
 *
 * 🔴 `colorOk` 是**硬过滤**，不是排序偏好（2026-10-12 ep021 实测补）：以前只按 fresh→reused
 * 的顺序取，池子里越窗的素材（ep021 那轮 8 条里 4 条：125.7°/144.6°/149.7°/194.4°）照样被抓进
 * `visual/clips/`，越窗要到 `glm check` 才被发现 —— 那时素材已复制、台账已写、集已成型。
 * 判据口径与 `glm color` / `glm check` 同一个 `colorVerdict`，不另写一套数。
 *
 * @param {object} o
 * @param {string} o.pack        本集母题包（episode.yaml 的 visual.motif_pack）
 * @param {number} o.need        要几条
 * @param {string} o.ledgerText  全局台账正文（判断谁被用过）
 * @param {string} o.episode     本集集数（如 ep012）
 * @param {string} [o.kind]      'video'（默认）| 'image'
 * @param {Set<string>} [o.exclude] 额外排除的文件名（本集 clips/ 或 images/ 里已有的）
 * @param {(e: {file: string}) => boolean} [o.colorOk] 单条是否落在账号色域窗口；缺省 = 不判色
 * @param {(e: {abs: string}) => boolean} [o.durationOk] 单条片长是否够用；缺省 = 不限制（图片不判时长）
 * @param {(e: object) => number} [o.hueOf] 素材色相；配合 maxSpread 控制整集跨度
 * @param {number} [o.maxSpread] 整集色相跨度上限
 */
export function pickForEpisode({ pack, need, ledgerText = '', episode = '', kind = 'video', exclude = new Set(), include = null, colorOk, durationOk, hueOf, maxSpread, fixedHues = [], peopleOf, minPeople = 0 }) {
  const { entries, missingLedger, files } = listPool(pack, { kind });
  // 源 id → 用过它的集（排除 `pool` 这个「还在池子里」的伪集）
  const usedBy = new Map();
  for (const r of parseLedger(ledgerText)) {
    const id = String(r.id || '').trim();
    if (!id) continue;
    const ep = String(r.episode || '').trim();
    if (!ep || ep === 'pool') continue;
    if (!usedBy.has(id)) usedBy.set(id, new Set());
    usedBy.get(id).add(ep);
  }
  const avail = entries.filter((e) => !exclude.has(e.file))
    .filter((e) => !include || include.has(e.file));   // --include 人审名单:只在名单内选(禁忌/配比由名单上游把关)
  const inWindow = colorOk ? avail.filter((e) => colorOk(e)) : avail;
  const dropped = avail.length - inWindow.length;
  // 片长是准入条件，先过滤再区分新料与复用料，不能用短新料挤掉合格长料。
  const eligible = durationOk ? inWindow.filter(durationOk) : inWindow;
  const fresh = [];
  const reused = [];
  for (const e of eligible) {
    const others = [...(usedBy.get(String(e.id).trim()) || [])].filter((x) => x !== episode);
    if (others.length) reused.push({ ...e, reusedIn: others });
    else fresh.push({ ...e, reusedIn: null });
  }
  const picked = enforcePeopleQuota({
    picked: chooseFromPool({ fresh, reused, need, hueOf, maxSpread, fixedHues }),
    // 必须传**带 reusedIn 的**两部分，不能传原始 eligible：
    //  ① quota 注入的复用图要能被 `cmdPool` 的复用警告认出来（raw eligible 没有 reusedIn）；
    //  ② 候选顺序按「新鲜 → 最久未用」排，避免每集都从池头抓同一批人物图。
    eligible: [...fresh, ...reused], peopleOf, minPeople,
  });
  return {
    picked,
    poolSize: entries.length,
    freshCount: fresh.length,
    reusedCount: reused.length,
    // 人物配额是静图取料的硬瓶颈：新鲜人物图不够 minPeople 时，本集必然复用旧图。
    freshPeopleCount: typeof peopleOf === 'function'
      ? fresh.filter((e) => (Number(peopleOf(e)) || 0) >= 1).length
      : 0,
    outOfWindow: dropped,
    tooShort: inWindow.length - eligible.length,
    shortfall: Math.max(0, need - picked.length),
    missingLedger,
    files,
  };
}

/** 复用素材的「最久未用」排序：上次用的集数早 → 复用次数少 → 文件名。 */
function reusedPreference(a, b) {
  const lastUsed = (entry) => {
    const eps = Array.isArray(entry.reusedIn) ? entry.reusedIn : [];
    const nums = eps.map((ep) => Number(String(ep).replace(/^ep/i, ''))).filter(Number.isFinite);
    return nums.length ? Math.max(...nums) : Number.POSITIVE_INFINITY;
  };
  return lastUsed(a) - lastUsed(b)
    || (Array.isArray(a.reusedIn) ? a.reusedIn.length : 0)
      - (Array.isArray(b.reusedIn) ? b.reusedIn.length : 0)
    || String(a.file).localeCompare(String(b.file));
}

/**
 * fresh 优先、reused 兜底，凑满 need 条 —— 纯函数（不碰磁盘），给单测留的口。
 *
 * @param {{fresh: Array, reused: Array, need: number}} o
 * @returns {Array} picked
 */
export function chooseFromPool({ fresh = [], reused = [], need = 0, hueOf, maxSpread, fixedHues = [] }) {
  if (hueOf && Number.isFinite(maxSpread)) {
    const entries = [...fresh, ...reused];
    const fixed = fixedHues.filter(Number.isFinite);
    const starts = [...new Set([...entries.map(hueOf), ...fixed].filter(Number.isFinite))].sort((a, b) => a - b);
    const freshSet = new Set(fresh);
    let best = [];
    let bestFresh = -1;
    let bestSpan = Infinity;
    // 单条合格仍可能整集跨色域；比较候选窗口，先凑足，再保新料和更小跨度。
    for (const lower of starts) {
      if (fixed.some((hue) => hue < lower || hue > lower + maxSpread)) continue;
      const inWindow = (entry) => {
        const hue = hueOf(entry);
        return Number.isFinite(hue) && hue >= lower && hue <= lower + maxSpread;
      };
      const picked = chooseFromPool({ fresh: fresh.filter(inWindow), reused: reused.filter(inWindow), need });
      const freshCount = picked.filter((entry) => freshSet.has(entry)).length;
      const hues = [...picked.map(hueOf), ...fixed];
      const span = hues.length ? Math.max(...hues) - Math.min(...hues) : 0;
      if (picked.length > best.length || (picked.length === best.length
          && (freshCount > bestFresh || (freshCount === bestFresh && span < bestSpan)))) {
        best = picked;
        bestFresh = freshCount;
        bestSpan = span;
      }
    }
    return best;
  }
  const picked = fresh.slice(0, need);
  const shortfall = Math.max(0, need - picked.length);
  // reused 兜底也不能按池子文件名顺序抓：那会永远抓同一批池头旧图（ep041/042 撞图实案）。
  if (shortfall) picked.push(...[...reused].sort(reusedPreference).slice(0, shortfall));
  return picked;
}

/**
 * 池级色域缓存 `assets/pool/<pack>/COLOR.json`。
 *
 * 为什么要有缓存：色相要抽帧实测（一条 ~1s），而取料是每集都做的事。
 * 缓存键 = 文件名，值带 size/mtime —— 文件被换过（同名重下）就重测，不拿旧数判新料。
 * 测不出色相的（抽帧失败/全片过暗/黑白）记 `null`，下次仍重测（别把坏帧永久钉死）。
 * 扫描**视频和摄影图**两种媒体：只为图片取料时也不能把视频的缓存条目清掉。
 *
 * @param {string} pack 母题包
 * @param {(abs: string) => (null | {hue:number,sat:number,value:number})} measure 注入的实测函数
 * @returns {{cache: Record<string, object|null>, measured: number}} measured = 本次新测了几条
 */
export function poolColorCache(pack, measure) {
  const dir = poolDir(pack);
  const file = path.join(dir, 'COLOR.json');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* 首次 = 空缓存 */ }
  let files = [];
  try { files = [...poolFiles(dir, 'video'), ...poolFiles(dir, 'image')].sort(); } catch { return { cache, measured: 0 }; }
  let dirty = false;
  let measured = 0;
  for (const f of files) {
    const st = fs.statSync(path.join(dir, f));
    const old = cache[f];
    if (old && old.hue != null && old.size === st.size && old.mtime === Math.round(st.mtimeMs)) continue;
    const m = measure(path.join(dir, f)) || null;
    cache[f] = m ? { ...m, size: st.size, mtime: Math.round(st.mtimeMs) } : null;
    dirty = true;
    measured += 1;
  }
  for (const f of Object.keys(cache)) {
    if (!files.includes(f)) { delete cache[f]; dirty = true; }
  }
  if (dirty) { try { fs.writeFileSync(file, JSON.stringify(cache, null, 0) + '\n'); } catch { /* 只读池 = 不缓存，本集内内存里照样能用 */ } }
  return { cache, measured };
}

/**
 * 池内**所有**文件名（跨全部母题包）—— `glm check` 第 6 条「素材是否来自池子」的取值端。
 *
 * 为什么按**文件名**判而不是按台账源 id：`glm pool` 取用是 `copyFileSync(p.abs, dest)`
 * **保名复制** —— 「clips 里有这个名字」=「它从池子来」。按 id 判要先信任全局台账那一列，
 * 而「台账缺行」本身是另一条阻塞 —— 两条判据不能互为前提，否则缺账时两条同时瞎。
 *
 * @returns {{names: Set<string>, packs: string[]}} names = 池内全部 *.mp4 文件名；packs = 有池目录的母题包
 */
export function poolClipNames() {
  const names = new Set();
  const packs = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(POOL_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return { names, packs }; } // 没建过池 = 空集，判据侧会说「先建池」
  for (const p of dirs) {
    packs.push(p);
    let files = [];
    try { files = fs.readdirSync(path.join(POOL_ROOT, p)); } catch { continue; }
    for (const f of files) if (f.endsWith('.mp4')) names.add(f);
  }
  return { names, packs };
}

/**
 * 池级人物标注索引（C6b,2026-10-26 对标账号A对照收尾）。
 *
 * 数据底座 = `assets/pool/<pack>/PEOPLE.json`（scripts 侧 people.swift / macOS Vision
 * VNDetectHumanRectanglesRequest 生成,人工补标写同一文件）。格式：`{ "<文件名>": people数量 }`。
 * 对标账号A 62s 新片实测过半帧位有人物（85%+ 背影侧影）,报告 C6b 门槛 = 每集人物素材 ≥3 张。
 * 按**文件名**建索引（跨全部母题包）—— 取料是保名复制,与 poolClipNames 同一套口径。
 *
 * @param {string} [root] 池根目录（默认 POOL_ROOT;测试注入用）
 * @returns {Map<string, number>} 文件名 → 人物数（无标注的文件不在表里）
 */
export function peopleIndex(root = POOL_ROOT) {
  const index = new Map();
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return index; }
  for (const p of dirs) {
    let data = null;
    try { data = JSON.parse(fs.readFileSync(path.join(root, p, 'PEOPLE.json'), 'utf8')); } catch { continue; }
    if (!data || typeof data !== 'object') continue;
    for (const [name, count] of Object.entries(data)) {
      const n = Number(count);
      if (Number.isFinite(n) && n >= 0) index.set(name, Math.floor(n));
    }
  }
  return index;
}

/**
 * 人物配额执行（纯函数）—— 从已选集合出发,用同窗口合格池里的人物素材**原位替换**尾部非人物项,
 * 直到配额满足或无人选。替换保持 picked 顺序（picked 顺序即成片出场顺序）。
 *
 * 候选顺序(2026-11-02 修):**新鲜图优先 → 最久未用 → 复用次数少 → 文件名**。
 * 旧实现直接按池子文件名顺序取,而 `eligible` 里混着已被别的集用过的图 ——
 * 人物图快用完时,每集都会抓同一批池头图(ep041/042 实案:n06_13/n08_13/n09_34 连续撞图),
 * 且注入项来自原始 eligible、没有 `reusedIn`,上层复用警告完全看不见。
 *
 * @param {{picked: Array, eligible: Array, peopleOf?: (entry) => number, minPeople?: number}} o
 *   eligible 应带 `reusedIn`：`null` = 新鲜，非空数组 = 已在这些集用过。
 */
export function enforcePeopleQuota({ picked = [], eligible = [], peopleOf, minPeople = 0 }) {
  if (typeof peopleOf !== 'function' || !(minPeople > 0)) return picked;
  const hasPeople = (e) => (Number(peopleOf(e)) || 0) >= 1;
  const result = [...picked];
  const chosen = new Set(result);
  let have = result.filter(hasPeople).length;
  if (have >= minPeople) return result;

  // 新鲜(null)在前；未知(undefined，直接调用方传原始条目)排最后，不假装新鲜。
  const freshness = (entry) => (entry.reusedIn === null ? 0 : 1);
  const candidates = eligible
    .filter((e) => hasPeople(e) && !chosen.has(e))
    .sort((a, b) => freshness(a) - freshness(b) || reusedPreference(a, b));

  // 从尾往前换：chooseFromPool 的头部是色域滑窗的最优解,牺牲尾部最少伤整集观感。
  for (let i = result.length - 1; i >= 0 && have < minPeople && candidates.length; i -= 1) {
    if (hasPeople(result[i])) continue;
    result[i] = candidates.shift();
    have += 1;
  }
  return result;
}

/**
 * 把 POOL.md 的原始行改写成「本集取用行」—— 只换最后一列（入库集）`pool` → `epNNN`。
 * 列宽/其余列原样保留，`glm check` 按 `|` 切，改列数会判错。
 */
export function relabelRow(raw, episode) {
  const cells = String(raw).replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  if (!cells.length) return '';
  cells[cells.length - 1] = String(episode);
  return `| ${cells.join(' | ')} |`;
}
