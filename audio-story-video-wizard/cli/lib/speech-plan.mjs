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
  // 破折号仍是句界(2026-10-12 实案:模型会一口气读完、破折号处不停顿)。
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

  // 2026-10-30 根因修复:合成单元从"分句"改成"整句"。
  // 分句切会让每 7 个字就单独合成一次 —— 每段重新起调、各带首尾静音,拼起来就是"断断续续"。
  // 现在一句一单元(超过 maxUnit 字才按逗号打包),句内停顿交给 TTS 自己处理。
  const maxUnit = Math.max(12, Number(voice.max_unit_chars ?? defaults.max_unit_chars ?? 40));
  const packSentence = (text) => {
    if (Array.from(text).length <= maxUnit) return [text];
    const clauses = text.split(/(?<=[，：；、])/u).filter(Boolean);
    const out = []; let cur = '';
    for (const clause of clauses) {
      if (cur && Array.from(cur + clause).length > maxUnit) { out.push(cur); cur = clause; }
      else cur += clause;
    }
    if (cur) out.push(cur);
    return out.length ? out : [text];
  };
  const units = [];
  for (const sentence of sentences) {
    const parts = packSentence(sentence.text);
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
  const pronunciations = voice.pronunciation_overrides ?? defaults.pronunciation_overrides;
  if (!Array.isArray(pronunciations)) throw new Error('pronunciation_overrides 必须是对象列表');
  for (const rule of pronunciations) {
    if (!rule || Object.keys(rule).some((key) => !['text', 'from', 'to', 'all'].includes(key))
        || !['text', 'from', 'to'].every((key) => typeof rule[key] === 'string' && rule[key].trim())
        || (rule.all !== undefined && typeof rule.all !== 'boolean')) {
      throw new Error('读音覆盖需要完整单元 text，以及 from、to');
    }
    const hits = units.filter((unit) => unit.text === normalize(rule.text));
    const from = rule.from.trim(), to = rule.to.trim();
    if (!hits.length || (hits.length !== 1 && !rule.all)
        || hits.some((unit) => unit.text.split(from).length !== 2)) {
      throw new Error('读音覆盖必须唯一匹配单元，且 from 在单元中只出现一次');
    }
    for (const unit of hits) {
      const rules = unit.pronunciations ?? [];
      if (rules.some((r) => r.from.includes(from) || from.includes(r.from)
          || r.to.includes(from) || to.includes(r.from))) throw new Error('读音覆盖不能重叠或串联');
      rules.push({ from, to });
      unit.pronunciations = rules;
      unit.tts_text = (unit.tts_text ?? unit.text).replace(from, to);
    }
  }
  const synthesis = voice.unit_overrides ?? defaults.unit_overrides;
  if (!Array.isArray(synthesis)) throw new Error('unit_overrides 必须是对象列表');
  for (const rule of synthesis) {
    if (!rule || Object.keys(rule).some((key) => !['text', 'duration_s', 'guidance', 'num_step', 'seed'].includes(key))
        || typeof rule.text !== 'string' || !rule.text.trim()
        || ['duration_s', 'guidance', 'num_step', 'seed'].every((key) => rule[key] === undefined)
        || (rule.duration_s !== undefined && (!Number.isFinite(rule.duration_s) || rule.duration_s < 0.2 || rule.duration_s > 30))
        || (rule.guidance !== undefined && (!Number.isFinite(rule.guidance) || rule.guidance <= 0 || rule.guidance > 10))
        || (rule.num_step !== undefined && (!Number.isInteger(rule.num_step) || rule.num_step < 8 || rule.num_step > 128))
        || (rule.seed !== undefined && (!Number.isInteger(rule.seed) || rule.seed < 0 || rule.seed > 2147483647))) {
      throw new Error('单元生成参数需要完整 text；duration_s 为 0.2~30，guidance 为 (0,10]，num_step 为 8~128 整数，seed 为非负整数');
    }
    const hits = units.filter((unit) => unit.text === normalize(rule.text));
    if (hits.length !== 1 || hits[0].synth_override) {
      throw new Error('单元生成参数必须唯一匹配，且不能重复设置');
    }
    hits[0].synth_override = true;
    if (rule.duration_s !== undefined) hits[0].synth_duration_s = rule.duration_s;
    if (rule.guidance !== undefined) hits[0].synth_guidance = rule.guidance;
    if (rule.num_step !== undefined) hits[0].synth_num_step = rule.num_step;
    if (rule.seed !== undefined) hits[0].synth_seed = rule.seed;
  }
  const plan = { version: 1, strategy: 'semantic-units', source_text: source,
    pace: pace > 0 ? pace : 1, sentences, units };
  return { ...plan, hash: createHash('sha256').update(JSON.stringify(plan)).digest('hex') };
}

/** 字幕和机检只接受与当前计划相符的样本级时间轴。
 *  shiftS:开场仪式把时间轴整体平移(headS),首句间隔锚点随之从 0 挪到 shiftS;单元差值判据平移不变。 */
export function speechTimingErrors(plan, cues, { shiftS = 0 } = {}) {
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
    const previousEnd = index ? Number(cues[index - 1].end) : shiftS;
    const expectedGap = unit.pause_before_s / plan.pace;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < previousEnd || end <= start
        || Math.abs(start - previousEnd - expectedGap) > 0.025) {
      errors.push(`朗读单元 ${unit.id} 的实测时间或语义间隔不匹配`);
    }
  }
  return errors;
}
