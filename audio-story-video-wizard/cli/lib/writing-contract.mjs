import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFile, sha256 } from './cache.mjs';
import { loadEpisode, deriveBudget } from './project.mjs';
import {
  parseScript, validateScript, isContentV2, validateEvidenceArtifact, newStructure, STRUCTURE_FLOOR,
} from './text.mjs';

export { STRUCTURE_FLOOR } from './text.mjs';

/**
 * 写作结构的生效边界（见 text.mjs::STRUCTURE_FLOOR 的单一真源）。
 * ep050 起不再要求主任务/独有发现/证据锚/组织线/6 槽骨架/审稿结论；
 * ep041–049 一律沿用各自已确认口径，不追溯、不回填。
 */
export function legacyStructure(episode) {
  return !newStructure(episode);
}

function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

/**
 * 2026-11-10 起不再生成写作包：新集只需 BRIEF.md、SCRIPT.md 与 review/QUOTE_CHECK.md。
 * 旧集（ep041–049）的写作包已封存在各自分集目录，不重建、不校验。
 */
export function writingPackErrors() {
  return [];
}

const LEGACY_CONCLUSIONS = ['认领/指认结论', '来源与选书关联结论', '复核结论'];

/** 旧集（ep041–049）仍按各自已确认的审稿口径回看；ep050 起不再要求审稿。 */
export function scriptReviewErrors(root, episode = loadEpisode(root)) {
  if (!isContentV2(episode) || !legacyStructure(episode)) return [];
  const source = read(path.join(root, 'review', 'SCRIPT-REVIEW.md')).trim();
  if (!source) return ['缺 review/SCRIPT-REVIEW.md，需完成结构化审稿'];
  const errors = [];
  const field = (label) => source.match(new RegExp(`^\\s*[-*]?\\s*${label}\\s*[:：]\\s*(.+?)\\s*$`, 'm'))?.[1]?.trim() || '';
  for (const label of LEGACY_CONCLUSIONS) {
    const value = field(label);
    if (!['通过', '需修改'].includes(value)) errors.push(`审稿字段 ${label} 必须为“通过”或“需修改”`);
    if (value === '需修改') errors.push(`审稿 ${label} 尚未通过`);
  }
  const blockers = field('阻塞项');
  if (!blockers || /^\{.+\}$/.test(blockers)) errors.push('审稿缺明确“阻塞项：无”或具体未关闭问题');
  else if (blockers !== '无') errors.push(`审稿有未关闭阻塞项：${blockers}`);
  if (!/判定依据/.test(source) || /^\{.+\}$/m.test(source)) errors.push('审稿缺实际判定依据，不能只留模板占位');
  const basis = source.split(/^##\s*判定依据\s*$/m)[1]?.split(/^##\s+/m)[0]?.trim();
  if (!basis || basis === '{动作与补写内心是否分开；是否指定动机、缺陷或进步。生活材料如何支持独有发现，书目与处境的真实关联是什么。机器检查不代替这些判断。}') {
    errors.push('审稿“判定依据”不能为空');
  }
  return errors;
}

/**
 * ep050+ 的文稿契约：SCRIPT.md 非空、安全门通过、引文/事实有 QUOTE_CHECK。
 * 不再要求写作包与审稿；版本只绑定 SCRIPT、BRIEF 与 QUOTE_CHECK，改任一项旧确认失效。
 */
export function writingContract(root, episode = loadEpisode(root)) {
  if (legacyStructure(episode)) return { errors: [], version: null };
  if (!isContentV2(episode)) return { errors: [], version: null };
  const errors = [];
  const briefFile = path.join(root, 'BRIEF.md');
  if (!read(briefFile).trim()) errors.push('缺 BRIEF.md —— 先确认书目、版本、时长与授权');
  const scriptFile = path.join(root, 'SCRIPT.md');
  const source = read(scriptFile);
  if (!source.trim()) errors.push('缺 SCRIPT.md 或正文为空');
  else {
    const script = parseScript(source);
    const verdict = validateScript(script, episode, deriveBudget(episode));
    errors.push(...verdict.errors);
  }
  const quoteFile = path.join(root, 'review', 'QUOTE_CHECK.md');
  const quoteText = read(quoteFile);
  if (!quoteText.trim()) {
    errors.push('缺 review/QUOTE_CHECK.md —— 新集每句原句都要逐字核，状态「已核」才进口播');
  } else {
    const script = parseScript(source);
    errors.push(...validateEvidenceArtifact(script, episode, quoteText).errors);
  }
  const files = [
    scriptFile,
    briefFile,
    quoteFile,
  ];
  const version = sha256(JSON.stringify({
    schema_version: 3,
    files: [...new Set(files)].sort().map((file) => [path.relative(root, file), hashFile(file)]),
  }));
  return { errors: [...new Set(errors)], version };
}

export function approvedScriptVersion(root, state, episode = loadEpisode(root)) {
  if (legacyStructure(episode)) return null;
  if (!isContentV2(episode)) return null;
  const contract = writingContract(root, episode);
  if (contract.errors.length) throw new Error(contract.errors.join('；'));
  const confirmation = state.stage_history.filter((entry) => entry.stage === 'SCRIPT').at(-1);
  if (!['已确认', '已跳过'].includes(confirmation?.status)
      || (state.current_stage === 'SCRIPT' && state.stage_status === '需要返工')
      || confirmation.artifact_version !== contract.version) {
    throw new Error('当前正文或来源材料已变化，请在 SCRIPT 重新确认后再配音');
  }
  return contract.version;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = path.resolve(process.argv[2]);
    const contract = process.argv[3] === 'approve'
      ? { version: approvedScriptVersion(root, JSON.parse(read(path.join(root, 'PROJECT_STATE.json')))) }
      : writingContract(root);
    if (contract.errors?.length) {
      console.error(contract.errors.join('\n'));
      process.exitCode = 3;
    } else console.log(contract.version || 'LEGACY');
  } catch (error) { console.error(error.message); process.exitCode = 3; }
}
