import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFile, sha256 } from './cache.mjs';
import { loadEpisode, deriveBudget } from './project.mjs';
import {
  parseScript, validateScript, parseBriefSeed, briefContentGaps,
  isContentV2, validateEvidenceArtifact,
} from './text.mjs';

function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function packFiles(root) {
  const dir = path.join(root, 'writing-pack');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? packFiles(file) : entry.isFile() ? [file] : [];
  });
}

/** 写作包引用必须是可读的本地文件；外部 URL 与锚点不参与。 */
export function writingPackLinkErrors(root) {
  const errors = [];
  for (const file of packFiles(root).filter((name) => name.endsWith('.md'))) {
    const markdown = read(file);
    for (const match of markdown.matchAll(/\]\(([^)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^[a-z]+:/i.test(target)) continue;
      const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
      if (!fs.existsSync(resolved)) errors.push(`写作包死链:${path.relative(root, file)} → ${target}`);
    }
  }
  return errors;
}

export function writingPackErrors(root, episode = loadEpisode(root), { legacy = false } = {}) {
  if (!isContentV2(episode)) return [];
  const errors = [];
  const required = legacy ? ['manifest.md'] : ['manifest.md', 'writer-rules.md', 'script-review-checklist.md',
    'selection.md', 'content-sources.md', 'narration-craft.md', 'script-review-template.md'];
  for (const name of required) {
    if (!read(path.join(root, 'writing-pack', name)).trim()) errors.push(`写作包缺 ${name}，请先 script --pack-only`);
  }
  const seed = parseBriefSeed(read(path.join(root, 'BRIEF.md')));
  for (const gap of briefContentGaps(seed).filter((gap) => !legacy || gap !== '选书理由')) errors.push(`BRIEF 缺 ${gap}`);
  const manifest = read(path.join(root, 'writing-pack', 'manifest.md'));
  if (!/pack_version:\s*v5/.test(manifest)) errors.push('写作包 manifest 版本缺失');
  if (seed) {
    for (const [label, value] of [['本集种子', seed.id], ['独有发现', seed.finding], ['证据锚', seed.evidence]]) {
      if (value && !manifest.includes(value)) errors.push(`写作包未包含当前${label}`);
    }
  }
  errors.push(...writingPackLinkErrors(root));
  return [...new Set(errors)];
}

const CONCLUSIONS = ['认领/指认结论', '来源与选书关联结论', '复核结论'];

export function scriptReviewErrors(root) {
  const source = read(path.join(root, 'review', 'SCRIPT-REVIEW.md')).trim();
  if (!source) return ['缺 review/SCRIPT-REVIEW.md，需完成结构化审稿'];
  const errors = [];
  const field = (label) => source.match(new RegExp(`^\\s*[-*]?\\s*${label}\\s*[:：]\\s*(.+?)\\s*$`, 'm'))?.[1]?.trim() || '';
  for (const label of CONCLUSIONS) {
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

export function writingContract(root, episode = loadEpisode(root), { legacy = false } = {}) {
  if (!isContentV2(episode)) return { errors: [], version: null };
  const errors = writingPackErrors(root, episode, { legacy });
  const scriptFile = path.join(root, 'SCRIPT.md');
  const source = read(scriptFile);
  if (!source.trim()) errors.push('缺 SCRIPT.md 或正文为空');
  else {
    const script = parseScript(source);
    const verdict = validateScript(script, episode, deriveBudget(episode));
    errors.push(...verdict.errors);
    const quoteFile = path.join(root, 'review', 'QUOTE_CHECK.md');
    errors.push(...validateEvidenceArtifact(script, episode, read(quoteFile)).errors);
  }
  errors.push(...(legacy ? [] : scriptReviewErrors(root)));
  const files = [
    ...packFiles(root).filter((file) => path.basename(file) !== 'manifest.md'), scriptFile,
    path.join(root, 'BRIEF.md'), path.join(root, 'review', 'SCRIPT-REVIEW.md'),
    path.join(root, 'review', 'QUOTE_CHECK.md'),
  ];
  const manifest = read(path.join(root, 'writing-pack', 'manifest.md'))
    .split('\n').filter((line) => !line.startsWith('- 生成时间:')).join('\n');
  const version = sha256(JSON.stringify({
    schema_version: 1,
    manifest,
    files: [...new Set(files)].sort().map((file) => [path.relative(root, file), hashFile(file)]),
  }));
  return { errors: [...new Set(errors)], version };
}

export function approvedScriptVersion(root, state, episode = loadEpisode(root)) {
  if (!isContentV2(episode)) return null;
  const contract = writingContract(root, episode);
  if (contract.errors.length) throw new Error(contract.errors.join('；'));
  const confirmation = state.stage_history.filter((entry) => entry.stage === 'SCRIPT').at(-1);
  if (!['已确认', '已跳过'].includes(confirmation?.status)
      || (state.current_stage === 'SCRIPT' && state.stage_status === '需要返工')
      || confirmation.artifact_version !== contract.version) {
    throw new Error('当前写作包、正文或审稿已变化，请在 SCRIPT 重新确认后再配音');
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
