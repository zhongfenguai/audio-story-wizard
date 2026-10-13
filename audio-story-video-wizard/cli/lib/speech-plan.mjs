import { createHash } from 'node:crypto';
import { EPISODE_DEFAULTS } from './project.mjs';

const SPOKEN = /[\p{L}\p{N}]/u;
const MARK = /\[\+(\d+(?:\.\d+)?)\]/gu;
const normalize = (text) => String(text).replace(/\s+/gu, '');

/** 生产配置统一使用语义单元，接收存量分集的 group、sentence 写法。 */
export function productionSpeechMode(value = EPISODE_DEFAULTS.voice.mode) {
  if (!['semantic', 'group', 'sentence'].includes(value)) {
    throw new Error('VoiceStudio 生产配音使用 semantic 朗读计划，不支持整篇估算切句');
  }
  return 'semantic';
}

/** 标点决定朗读边界；长度只影响显示，不能把词按字数截成合成单元。 */
export function buildSpeechPlan(narration, voice = {}) {
  const source = normalize(narration);
  const defaults = EPISODE_DEFAULTS.voice;
  const gap = Number(voice.clause_gap ?? defaults.clause_gap);
  const minimum = Number(voice.min_sentence_gap ?? defaults.min_sentence_gap);
  const baseGap = Number(voice.gap ?? defaults.gap);
  const pad = Number(voice.group_gap_pad ?? defaults.group_gap_pad);
  const pace = Number(voice.pace ?? defaults.pace);
  if (![gap, minimum, baseGap, pad, pace].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new Error('朗读间隔和 pace 必须是非负有限数字');
  }
  const sentenceGap = Math.max(minimum, baseGap + pad);
  const sentences = [];
  let pending = '', explicit = null;
  for (const piece of source.split(/(?<=[。！？!?…；;—–―])|(?=\[\+\d+(?:\.\d+)?\])/u)) {
    let text = pending + piece;
    const mark = text.match(/^([」』”]*)\[\+(\d+(?:\.\d+)?)\]/u);
    if (mark) {
      if (explicit !== null) throw new Error('连续留白标记缺少朗读内容');
      explicit = Number(mark[2]);
      text = mark[1] + text.slice(mark[0].length);
    }
    if (!SPOKEN.test(text)) { pending = text; continue; }
    sentences.push({ id: `s${sentences.length + 1}`, text, explicit });
    pending = '';
    explicit = null;
  }
  if (SPOKEN.test(pending) || explicit !== null) throw new Error('末尾留白标记缺少朗读内容');
  if (pending && sentences.length) sentences.at(-1).text += pending;
  if (!sentences.length) throw new Error('没有可朗读的内容');

  const overrides = voice.sentence_overrides ?? [];
  if (!Array.isArray(overrides)) throw new Error('sentence_overrides 必须是对象列表');
  const rules = new Map();
  for (const rule of overrides) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)
        || Object.keys(rule).some((key) => !['text', 'pace', 'preserve_pauses'].includes(key))
        || typeof rule.text !== 'string' || !rule.text.trim()) {
      throw new Error('局部节奏需要完整句子 text，只支持 pace、preserve_pauses');
    }
    const hits = sentences.filter((sentence) => sentence.text === normalize(rule.text));
    if (hits.length !== 1) throw new Error(`局部节奏句子必须唯一匹配，实际匹配 ${hits.length} 处: ${rule.text}`);
    const localPace = rule.pace ?? 1;
    if (typeof localPace !== 'number' || !Number.isFinite(localPace) || localPace < 0.5 || localPace > 2
        || (rule.preserve_pauses !== undefined && typeof rule.preserve_pauses !== 'boolean')) {
      throw new Error('局部 pace 必须为 0.5~2，preserve_pauses 必须为布尔值');
    }
    if (rules.has(hits[0].id)) throw new Error('局部节奏重复配置同一句');
    rules.set(hits[0].id, { pace: localPace, preserve_pauses: rule.preserve_pauses ?? false });
  }

  const units = [];
  for (const sentence of sentences) {
    const parts = [];
    let prefix = '';
    for (const piece of sentence.text.split(/(?<=[，：。！？!?…；;—–―])|(?<=[,:])(?!\d)|(?<=\D[,:])|(?=[「『“])/u)) {
      const text = prefix + piece;
      if (!SPOKEN.test(text)) { prefix = text; continue; }
      parts.push(text);
      prefix = '';
    }
    if (prefix) parts[parts.length - 1] += prefix;
    for (const [index, text] of parts.entries()) {
      const boundary = units.length === 0 ? 'start'
        : index > 0 ? 'clause' : sentence.explicit !== null ? 'explicit' : 'sentence';
      const pause = index === 0 && sentence.explicit !== null ? sentence.explicit
        : boundary === 'start' ? 0 : boundary === 'clause' ? gap : sentenceGap;
      units.push({ id: `u${units.length + 1}`, sentence_id: sentence.id, text,
        boundary, pause_before_s: pause, pace: 1, preserve_pauses: false, ...rules.get(sentence.id) });
    }
  }
  if (units.map((unit) => unit.text).join('') !== source.replace(MARK, '')) {
    throw new Error('朗读计划改变了文稿内容');
  }
  const plan = { version: 1, strategy: 'semantic-units', source_text: source,
    pace: pace > 0 ? pace : 1, sentences, units };
  return { ...plan, hash: createHash('sha256').update(JSON.stringify(plan)).digest('hex') };
}

/** 字幕和机检只接受与当前计划相符的样本级时间轴。 */
export function speechTimingErrors(plan, cues) {
  if (!plan || plan.version !== 1 || plan.strategy !== 'semantic-units' || !Array.isArray(plan.units)) {
    return ['缺少有效朗读计划，请重跑 glm voice'];
  }
  const { hash, ...payload } = plan;
  if (createHash('sha256').update(JSON.stringify(payload)).digest('hex') !== hash) {
    return ['朗读计划内容与指纹不一致，请重跑 glm voice'];
  }
  if (!Array.isArray(cues) || cues.length !== plan.units.length) return ['配音单元数量与朗读计划不一致'];
  const errors = [];
  for (const [index, unit] of plan.units.entries()) {
    const cue = cues[index];
    if (cue.unit_id !== unit.id || cue.sentence_id !== unit.sentence_id || cue.text !== unit.text
        || cue.speech_plan_hash !== plan.hash || cue.timing_source !== 'samples'
        || (cue.preserve_pauses ?? false) !== unit.preserve_pauses) {
      errors.push(`朗读单元 ${unit.id} 的时间轴来源或内容不匹配`);
      continue;
    }
    const start = Number(cue.start), end = Number(cue.end);
    const previousEnd = index ? Number(cues[index - 1].end) : 0;
    const expectedGap = unit.pause_before_s / plan.pace;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < previousEnd || end <= start
        || Math.abs(start - previousEnd - expectedGap) > 0.025) {
      errors.push(`朗读单元 ${unit.id} 的实测时间或语义间隔不匹配`);
    }
  }
  return errors;
}
