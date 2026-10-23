const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

function digest(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file,'r'), buffer = Buffer.allocUnsafe(1<<20);
  try { let size; while ((size=fs.readSync(fd,buffer,0,buffer.length,null))>0) hash.update(buffer.subarray(0,size)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

/** 定位分集；只读取配置与生成证据，不修改制作状态。 */
function projectRoot(video) {
  if (!video) return null;
  let dir=path.dirname(path.resolve(video));
  for (;;) {
    if (fs.existsSync(path.join(dir,'episode.yaml'))) return dir;
    const parent=path.dirname(dir); if (parent===dir) return null; dir=parent;
  }
}

async function managedFrameRoot(video) {
  const root=projectRoot(video);
  if (!root) return null;
  const module=await import(pathToFileURL(path.resolve(__dirname,'../audio-story-video-wizard/cli/lib/project.mjs')).href);
  return module.loadEpisode(root)?.publish?.cover_style==='video-frame' ? root : null;
}

/** 发布准备绑定源视频、封面组及选帧记录，防止填表后被同名新文件替换。 */
async function captureMediaEvidence(video, covers=[], {smartCover=false,requiredDirections=[],allowStalePreview=false}={}) {
  if (!video) throw new Error('MEDIA_VIDEO_REQUIRED');
  const root=await managedFrameRoot(video);
  const warnings=[];
  let previewGate='ok';
  const files=[path.resolve(video),...covers.filter(Boolean).map((file)=>path.resolve(file))];
  if (root) {
    if (smartCover) throw new Error('FRAME_COVER_SMART_CONFLICT 当前分集使用本地视频选帧，不能由平台智能封面覆盖');
    if (!covers.filter(Boolean).length) throw new Error('FRAME_COVER_REQUIRED');
    if (requiredDirections.length && (covers.length!==requiredDirections.length || covers.some((file)=>!file))) {
      throw new Error('FRAME_COVER_DIRECTIONS_REQUIRED '+requiredDirections.join(','));
    }
    const {approvedPreviewVersion,previouslyApprovedPreviewVersion}=await import(pathToFileURL(path.resolve(__dirname,'../audio-story-video-wizard/cli/lib/artifact-contract.mjs')).href);
    const state=JSON.parse(fs.readFileSync(path.join(root,'PROJECT_STATE.json'),'utf8'));
    // 只有「流水线代码/渲染配置版本变了」这一类溯源失效可以被显式放行：
    // 记录中的那版预览必须曾通过机检和人工确认，未机检/未验收/预览被替换照旧拦截；
    // 素材本身的绑定（封面清单 source_sha256 == 母片指纹）在下面照旧强校验，不放宽。
    try {
      approvedPreviewVersion(root,state);
    } catch (err) {
      if (!allowStalePreview) throw err;
      previouslyApprovedPreviewVersion(root,state);
      previewGate='stale:'+err.message;
      warnings.push('PREVIEW_BUILD_STALE');
      console.log('⚠️ PREVIEW_BUILD_STALE', err.message, '—— 已按 --accept-stale-preview 放行溯源校验，封面与母片绑定仍强校验');
    }
    const {auditCover}=await import(pathToFileURL(path.resolve(__dirname,'../audio-story-video-wizard/cli/lib/cover.mjs')).href);
    // 封面审计里唯一允许被放行的是「预览版本过期」这一类文案；
    // 尺寸/亮度/指纹/选帧配置等真实缺陷一律照旧拦截。
    const stalePreviewReason=(reason)=>reason.includes('预览或构建输入已变化')
      || reason.includes('选帧源视频或构建输入已变化')
      || reason.includes('请重新 assemble');
    for (const [index,file] of covers.filter(Boolean).entries()) {
      const result=auditCover(path.resolve(file),{style:'video-frame'});
      if (!result.ok) {
        const staleOnly=allowStalePreview && result.reasons.every(stalePreviewReason);
        if (!staleOnly) throw new Error('FRAME_COVER_INVALID '+result.reasons.join(';'));
        warnings.push('FRAME_COVER_STALE_PREVIEW');
        console.log('⚠️ FRAME_COVER_STALE_PREVIEW', path.basename(file), '—— 仅预览溯源过期，封面尺寸/指纹/选帧配置校验均通过');
      }
      // 校验上传槽位的实际图像方向，避免重复传竖图或把横竖参数写反。
      if (requiredDirections[index] && result.spec?.name!==requiredDirections[index]) {
        throw new Error('FRAME_COVER_DIRECTION_MISMATCH '+requiredDirections[index]);
      }
    }
    const {coverManifestPath}=await import(pathToFileURL(path.resolve(__dirname,'../audio-story-video-wizard/cli/lib/cover-output.mjs')).href);
    const manifest=coverManifestPath(path.resolve(covers.find(Boolean)));
    if (covers.filter(Boolean).some((file)=>coverManifestPath(path.resolve(file))!==manifest)) throw new Error('FRAME_COVER_PAIR_MISMATCH');
    const record=JSON.parse(fs.readFileSync(manifest,'utf8'));
    if (record.project_root!==fs.realpathSync(root)) throw new Error('FRAME_COVER_PROJECT_MISMATCH');
    if (digest(path.resolve(video))!==record.source_sha256) throw new Error('FRAME_COVER_VIDEO_MISMATCH');
    files.push(manifest);
  }
  return {schema_version:1,video:path.resolve(video),covers:covers.filter(Boolean).map((file)=>path.resolve(file)),
    managed:!!root,requiredDirections,previewGate,warnings,
    files:Object.fromEntries([...new Set(files)].map((file)=>[file,digest(file)]))};
}

async function assertMediaEvidence(evidence, {allowStalePreview=false}={}) {
  if (!evidence || evidence.schema_version!==1 || !evidence.video || !evidence.files) throw new Error('MEDIA_EVIDENCE_MISSING');
  // 填表时若已显式放行溯源（证据里留了 previewGate=stale:），提交端沿用同一判定，
  // 不再要求第二次人工开关；素材指纹仍然逐项强校验。
  const allow=allowStalePreview || String(evidence.previewGate||'').startsWith('stale:');
  if (allow && String(evidence.previewGate||'').startsWith('stale:')) {
    console.log('⚠️ PREVIEW_BUILD_STALE 已沿用填表时的放行记录，素材指纹照旧校验');
  }
  for (const [file,hash] of Object.entries(evidence.files)) {
    if (!fs.existsSync(file) || digest(file)!==hash) throw new Error('MEDIA_CHANGED '+path.basename(file));
  }
  const current=await captureMediaEvidence(evidence.video,evidence.covers,{requiredDirections:evidence.requiredDirections,allowStalePreview:allow});
  if (JSON.stringify(current.files)!==JSON.stringify(evidence.files)) throw new Error('MEDIA_RECEIPT_CHANGED');
}

module.exports={captureMediaEvidence,assertMediaEvidence,managedFrameRoot};
