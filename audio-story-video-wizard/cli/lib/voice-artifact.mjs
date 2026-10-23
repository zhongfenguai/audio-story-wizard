import path from 'node:path';
import { EPISODE_DEFAULTS, SKILL_ROOT, loadEpisode } from './project.mjs';
import { hashFile } from './cache.mjs';
import { fileURLToPath } from 'node:url';
import { fingerprint, readArtifactRecord } from './artifact-contract.mjs';

/** 生成配置与处理实现独立于语义计划，涵盖影响声音和验收的全部依赖。 */
export function voiceGenerationInputs(voice = {}) {
  const config = { ...EPISODE_DEFAULTS.voice, ...voice };
  // 存量模式别名进入同一个语义单元流程。
  if (['semantic', 'group', 'sentence'].includes(config.mode)) config.mode = 'semantic';
  const files = ['voice_identity.py', 'voicestudio_tts.py', 'regulate_pauses.py', 'voice_content.py', 'voice_secondary.py']
    .map((file) => path.join(SKILL_ROOT, 'scripts', file));
  files.push(path.join(SKILL_ROOT, 'assets', 'voice-cache', 'rejected-takes.json'), fileURLToPath(import.meta.url));
  return fingerprint({ config,
    code: Object.fromEntries(files.map((file) => [file, hashFile(file)])),
    secondary_model: process.env.VOICE_SECONDARY_MODEL || null });
}

export function voiceGenerationVersion(inputs, context, policy) {
  return fingerprint({ inputs, context, policy });
}

/** 配音下游只接受与当前音频、计划及检测代码绑定的内容验收。 */
export function voiceQualityErrors(root, stem, plan, policy = null, voice = loadEpisode(root)?.voice) {
  const audio = path.join(root, 'audio', `${stem}.mp3`);
  const report = readArtifactRecord(`${audio}.quality.json`, null);
  // 'accepted' = 识别器词表外的音节机器判不了，由绑定音频指纹的人工确认放行
  //（见 glm voice-accept）；它不是免验收标记——仍要求 checker/plan/音频指纹一致。
  const ok = (unit) => unit.status === 'pass'
    || (unit.status === 'accepted' && unit.accept
        && typeof unit.accept.reason === 'string' && unit.accept.reason.trim());
  const inputs = voiceGenerationInputs(voice);
  if (report?.generation_inputs !== inputs || !report.generation_context || !report.quality_policy
      || report.generation_version !== voiceGenerationVersion(inputs, report.generation_context, report.quality_policy)) {
    return ['配音生成配置或处理判据已变化，缺少当前版本的内容验收，请重跑 glm voice'];
  }
  if (report?.version !== 1 || report.audio_sha256 !== hashFile(audio)
      || report.speech_plan_hash !== plan.hash
      || report.checker_sha256 !== hashFile(path.join(SKILL_ROOT, 'scripts', 'voice_content.py'))
      || !Array.isArray(report.units) || report.units.length !== plan.units.length
      || (policy && report.quality_policy !== policy)
      || report.units.some((unit, index) => !ok(unit) || unit.policy !== report.quality_policy
        || unit.unit_id !== plan.units[index].id)) {
    return ['配音内容缺少有效验收或仍有疑点，请重跑 glm voice；未通过的候选保留供试听'];
  }
  return [];
}

// 只读巡检与生产下游使用同一判据，不把缺少生成指纹的旧报告标成最新。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = path.resolve(process.argv[2]), stem = process.argv[3];
    const plan = readArtifactRecord(path.join(root, 'audio', `${stem}.speech-plan.json`));
    const errors = plan?.units ? voiceQualityErrors(root, stem, plan) : ['缺少朗读计划'];
    console.log(JSON.stringify(errors));
  } catch (error) { console.log(JSON.stringify([error.message])); }
}
