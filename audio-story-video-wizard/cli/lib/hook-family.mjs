/**
 * 开场钩子的描述与兼容检查。
 *
 * ep043–045：保留 A 评价式 / B 假设式 / C 断言式按集数轮换。
 * ep046+：默认按独有发现与证据锚选钩子，A/B/C 只作形式描述；显式指定仍核对。
 * 这样避免“为了轮换句式”替代真实的内容变化，也不追溯旧集验收。
 */

export const HOOK_FAMILIES = Object.freeze({
  A: Object.freeze({
    id: 'A',
    name: '评价式',
    // 只认"借他人之口"的框架词,不认泛泛的感叹
    patterns: Object.freeze([/这是我听过最/, /这是我见过最/, /这是我读过最/, /^这得是/, /^这得是多/, /^这得是什么样的/, /^能把.*的人/]),
    template: '这得是多…的人,才…(一句感叹,独立成句)',
    note: '评价/夸夸式:夸"说出这话的人或这种觉悟"。必须是一句话,不许"前缀+正文句"拼接;也不许假装引用("我听过的原话")',
  }),
  B: Object.freeze({
    id: 'B',
    name: '假设式',
    patterns: Object.freeze([/^(如果|要是|假如|倘若)/]),
    template: '如果……,那不是……,是……',
    note: '条件句把人放进情境,不依赖引用',
  }),
  C: Object.freeze({
    id: 'C',
    name: '断言式',
    // 断言式 = 直接给结论。造词钩「有一种X，叫…」也归这里(它同样是断言,不是引用也不是假设)
    patterns: Object.freeze([/^(我|我们|你|人|这|真正|其实|所有|任何|有|没|不|别|要|每|谁|再|越|一段|感情|关系)/]),
    template: '我用了很久才明白:……',
    note: '直接下结论;对标账号A主流,靠判断力建立信任',
  }),
});

export const HOOK_FAMILY_ORDER = Object.freeze(['A', 'B', 'C']);

/**
 * 从一句钩子里认出它属于哪一族。认不出返回 null(交给机检报"句式不属于任何一族")。
 * 注意顺序:A 的框架词最具体,先判;再看 B 的条件句;最后才是 C 的断言起手。
 */
export function detectHookFamily(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (HOOK_FAMILIES.A.patterns.some((re) => re.test(t))) return 'A';
  if (HOOK_FAMILIES.B.patterns.some((re) => re.test(t))) return 'B';
  if (HOOK_FAMILIES.C.patterns.some((re) => re.test(t))) return 'C';
  return null;
}

/**
 * 本集该用哪一族。
 * @param {number} epN      集数(ep042 → 42)
 * @param {string} config   'auto' 或显式 'A'/'B'/'C'
 * 轮换规则仅用于 ep043–045:按集数取模,A→B→C→A…；ep046+ 返回 CONTENT。
 */
export function assignHookFamily(epN, config = 'auto') {
  const explicit = String(config || 'auto').trim().toUpperCase();
  if (explicit !== 'AUTO' && HOOK_FAMILIES[explicit]) return explicit;
  const n = Number(epN);
  if (n >= 46) return 'CONTENT';
  if (!Number.isFinite(n) || n <= 0) return 'C';
  const idx = ((Math.trunc(n) - 1) % 3 + 3) % 3;
  return HOOK_FAMILY_ORDER[idx];
}

/**
 * 机检:本集钩子是否用了该用的那一族。
 * 返回 { assigned, actual, ok, message }。
 */
export function checkHookFamily({ epN, text, config = 'auto' }) {
  const assigned = assignHookFamily(epN, config);
  const explicit = String(config || 'auto').trim().toUpperCase();
  if (assigned === 'CONTENT' && explicit !== 'A' && explicit !== 'B' && explicit !== 'C') {
    const actual = detectHookFamily(text);
    return {
      assigned, actual, ok: true,
      message: `钩子按内容选择${actual ? `（形式 ${actual}，仅记录）` : '（不强行归入 A/B/C）'}；检查对象、立场与近期重复`,
    };
  }
  const actual = detectHookFamily(text);
  const fam = HOOK_FAMILIES[assigned];
  if (actual === assigned) {
    return { assigned, actual, ok: true, message: `钩子族 ${assigned} ${fam.name} ✓` };
  }
  if (actual === null) {
    return {
      assigned, actual, ok: false,
      message: `钩子不属于 A/B/C 任何一族(本集该用 ${assigned} ${fam.name}:「${fam.template}」)`,
    };
  }
  return {
    assigned, actual, ok: false,
    message: `钩子是 ${actual} ${HOOK_FAMILIES[actual].name},本集该用 ${assigned} ${fam.name}(A→B→C 轮换) —— 改成「${fam.template}」这类起手`,
  };
}
