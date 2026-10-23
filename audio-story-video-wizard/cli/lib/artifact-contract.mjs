import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFile, sha256 } from './cache.mjs';
import { loadEpisode, SKILL_ROOT } from './project.mjs';

/** 对象键排序后计算指纹，避免 YAML 字段顺序改变版本语义。 */
export function fingerprint(value) {
  const canonical = (item) => Array.isArray(item) ? item.map(canonical)
    : item && typeof item === 'object'
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, canonical(item[key])])) : item;
  return sha256(JSON.stringify(canonical(value)));
}

/** 同目录原子提交记录，执行中断不留下半份版本证据。 */
export function writeArtifactRecord(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const pending = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(pending, JSON.stringify(record, null, 2) + '\n');
    fs.renameSync(pending, file);
  } finally { fs.rmSync(pending, { force: true }); }
}

export function readArtifactRecord(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** 目录软链也参与清点，祖先检查防止循环引用。 */
function treeFiles(dir, ancestors = new Set()) {
  if (!fs.existsSync(dir)) return [];
  const realDir = fs.realpathSync(dir);
  if (ancestors.has(realDir)) return [];
  const nextAncestors = new Set([...ancestors, realDir]);
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    const stat = fs.statSync(file);
    return stat.isDirectory() ? treeFiles(file, nextAncestors) : stat.isFile() ? [file] : [];
  });
}

/** 预览依赖包含目录成员；增删素材与修改内容都会使构建失效。 */
export function previewInputs(root) {
  // 状态脚本使用真实路径；系统临时目录的软链接不能造成同一输入指纹不同。
  root = fs.realpathSync(root);
  const files = new Set([path.join(root, 'SCRIPT.md')]);
  for (const dir of ['audio', 'visual', 'subtitles', 'assets/covers']) {
    for (const file of treeFiles(path.join(root, dir))) files.add(file);
  }
  // 封面渲染独立于视频；纯发布封面代码变化不使视频人工验收失效。
  const coverModules = new Set(['cover.mjs','cover-output.mjs','frame-cover.mjs']);
  for (const file of treeFiles(path.join(SKILL_ROOT, 'cli', 'lib'))) {
    if (!coverModules.has(path.basename(file))) files.add(file);
  }
  for (const file of ['voice_content.py', 'voice_identity.py', 'voice_secondary.py', 'voicestudio_tts.py', 'regulate_pauses.py', 'render_bookplate.py']) {
    files.add(path.join(SKILL_ROOT, 'scripts', file));
  }
  // 音轨、音效、垫底乐都可引用共享资产，不能只校验分集目录中的副本。
  // assets/bgm 必须在这里：曲库候选写作 `candidates/x.mp3`，只按 assets/sfx 解析会
  // 落到 sfx/candidates（旧副本）或直接落空 —— 那样换掉同名 mp3 不算指纹变化。
  const collectReferences = (value) => {
    if (typeof value === 'string') {
      for (const base of [root, SKILL_ROOT, path.join(SKILL_ROOT, 'assets', 'bgm'),
        path.join(SKILL_ROOT, 'assets', 'sfx')]) {
        const file = path.resolve(base, value);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) files.add(file);
      }
    } else if (value && typeof value === 'object') Object.values(value).forEach(collectReferences);
  };
  const episode = loadEpisode(root);
  const renderConfig = structuredClone(episode);
  delete renderConfig.cover;
  delete renderConfig.cover_hook;
  for (const key of ['cover_style','cover_source','cover_frames','cover']) {
    if (renderConfig.publish) delete renderConfig.publish[key];
  }
  collectReferences(episode?.audio);
  collectReferences(episode?.visual);
  return { '@render-config':fingerprint(renderConfig),
    ...Object.fromEntries([...files].sort().map((file) => [file, hashFile(file)])) };
}

export function previewRecordPath(root, kind) {
  return path.join(root, '.cache', `preview-${kind}.json`);
}

/** 版本绑定构建输入和预览内容，单纯替换同名文件不能沿用旧证据。 */
export function recordPreviewBuild(root, inputs) {
  if (fingerprint(inputs) !== fingerprint(previewInputs(root))) {
    throw new Error('合成期间输入发生变化，请重新 assemble');
  }
  const record = { schema_version: 1, inputs,
    preview_sha256: hashFile(path.join(root, 'renders', 'preview.mp4')) };
  record.version = fingerprint(record);
  writeArtifactRecord(previewRecordPath(root, 'build'), record);
  return record.version;
}

/** 记录自洽且仍指向当前预览文件；不比较构建输入是否变化。 */
function recordedPreviewVersion(root) {
  const record = readArtifactRecord(previewRecordPath(root, 'build'));
  if (!record || record.schema_version !== 1) throw new Error('预览缺少构建版本，请先 assemble');
  const { version, ...payload } = record;
  if (version !== fingerprint(payload)
      || record.preview_sha256 !== hashFile(path.join(root, 'renders', 'preview.mp4'))) {
    throw new Error('预览或构建输入已变化，请重新 assemble、check 并验收');
  }
  return { version, inputs: record.inputs };
}

export function previewBuildVersion(root) {
  const { version, inputs } = recordedPreviewVersion(root);
  if (fingerprint(inputs) !== fingerprint(previewInputs(root))) {
    throw new Error('预览或构建输入已变化，请重新 assemble、check 并验收');
  }
  return version;
}

function assertChecked(root, version) {
  const check = readArtifactRecord(previewRecordPath(root, 'check'));
  if (check?.schema_version !== 1 || check.version !== version || check.result !== 'pass') {
    throw new Error('当前预览未通过机检，请先 check');
  }
}

export function checkedPreviewVersion(root) {
  const version = previewBuildVersion(root);
  assertChecked(root, version);
  return version;
}

function assertApproved(state, version) {
  const confirmation = state.stage_history.filter((entry) => entry.stage === 'PREVIEW').at(-1);
  if (!['已确认', '已跳过'].includes(confirmation?.status)
      || (state.current_stage === 'PREVIEW' && state.stage_status === '需要返工')
      || confirmation.artifact_version !== version) {
    throw new Error('当前预览尚未人工验收，请在 PREVIEW 重新确认');
  }
}

/** 人工确认只对当前通过机检的预览有效，流程推进不得替新版本补确认。 */
export function approvedPreviewVersion(root, state) {
  const version = checkedPreviewVersion(root);
  assertApproved(state, version);
  return version;
}

/**
 * 发布端显式放行「已验收预览的构建输入后来变化」时使用：预览文件仍是记录中的那一版，
 * 且那一版曾通过机检与人工确认。未机检、未验收或预览被替换照旧拦截。
 */
export function previouslyApprovedPreviewVersion(root, state) {
  const { version } = recordedPreviewVersion(root);
  assertChecked(root, version);
  assertApproved(state, version);
  return version;
}

// 状态机复用同一验证入口；Python 仍是阶段历史的唯一写入者。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(checkedPreviewVersion(path.resolve(process.argv[2]))); }
  catch (error) { console.error(error.message); process.exitCode = 3; }
}
