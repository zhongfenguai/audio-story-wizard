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
    // 2026-10-26：链接化后断链（池被移走/重命名）会让 statSync 抛 ENOENT，
    // 整个指纹计算随之崩溃且没有可读原因。断链按「成员缺失」计入指纹，
    // 让下游得到正常的 PREVIEW_BUILD_STALE，而不是一个裸 ENOENT。
    let stat;
    try { stat = fs.statSync(file); } catch { return [file]; }
    return stat.isDirectory() ? treeFiles(file, nextAncestors) : stat.isFile() ? [file] : [];
  });
}

/**
 * 判断文件是否以「链接」形态存在，覆盖软链与硬链接两种。
 * 写文件前必须先解除：链接态下就地写入会把链接目标（通常是已交付母带）一并改掉。
 * 硬链接的 lstat 仍是普通文件，只能靠 nlink > 1 识别；但对单链接的普通文件返回 false，
 * 所以调用方用它决定「先 unlink 再写」是安全的 —— 解除后路径独立，不影响其他文件。
 */
export function isLinkedFile(file) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return true;
    return fs.statSync(file).nlink > 1;
  } catch { return false; }
}

/**
 * 两个路径是否指向同一个 inode（软链或硬链接都算同一文件）。
 * 用于「已经是同一份内容就别再复制一份」的判断，比 realpath 更可靠。
 */
export function isSameFile(a, b) {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    return sa.ino === sb.ino && sa.dev === sb.dev;
  } catch { return false; }
}

/**
 * 配音试听/淘汰留档：`<stem>.mp3.<unitId>.seed<N>.content-review.wav` 与 `*.rejected.wav`。
 *
 * 这两类文件只服务于 `glm voice review` 的人耳裁决，**不参与成片**：真正进片的是拼好的
 * `<stem>.mp3`。但 `previewInputs()` 原先整目录扫描 `audio/`，把它们也算进指纹 —— 于是
 * 存储治理方案里「配音试听 ~40M 可直接删」并不成立：删了会让所有重出过的集变异味
 * `PREVIEW_BUILD_STALE`，发布闸直接拦下。
 *
 * 判据必须是「对成片有声影响」而不是「文件在不在 audio/ 下」，因此只排除这两类。
 * ⚠️ 任何会改变 `<stem>.mp3` 内容的东西（改稿、换音色、重跑 voice）仍然在指纹里。
 */
const AUDIO_TAKE_FILE = /\.(content-review|rejected)\.wav(\.json)?$/;

/** 预览依赖包含目录成员；增删素材与修改内容都会使构建失效。 */
export function previewInputs(root) {
  // 状态脚本使用真实路径；系统临时目录的软链接不能造成同一输入指纹不同。
  root = fs.realpathSync(root);
  const files = new Set([path.join(root, 'SCRIPT.md')]);
  for (const dir of ['audio', 'visual', 'subtitles', 'assets/covers']) {
    for (const file of treeFiles(path.join(root, dir))) {
      // 只有 audio/ 下的试听留档不参与成片；其余目录一律整目录计入。
      if (dir === 'audio' && AUDIO_TAKE_FILE.test(path.basename(file))) continue;
      files.add(file);
    }
  }
  // 封面渲染独立于视频；纯发布封面代码变化不使视频人工验收失效。
  const coverModules = new Set(['cover.mjs','cover-output.mjs','frame-cover.mjs',
    // 2026-10-26（用户裁决）：`commands.mjs` 是命令编排层 —— CLI 提示文案、参数解析、
    // 子命令分发都在里面，改一句 `log.ok()` 就让全部分集的视频人工验收失效，这个代价与
    // 收益完全不成比例（实测：一次封面写回改动同时判 11 集预览过期，而像素一个都没变）。
    // 真正产像素的混音链在 `audio` 相关模块，配置在 episode.yaml（下面按内容计入），
    // 两者任一变化仍会使指纹失效；编排层的文本改动不再连坐。
    'commands.mjs']);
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
