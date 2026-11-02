/**
 * 品牌资产层（Brand Assets）。
 *
 * 为什么单独一层：固定开场是**账号资产**，不是分集参数。以前它挂在
 * `EPISODE_DEFAULTS.visual.intro_clip` 上，本质是"默认值"——任何一集在
 * episode.yaml 里写一行就能悄悄换掉，管线事后无法分辨"这是品牌要求"还是"这集手滑"。
 *
 * 现在改成：`assets/brand/opening.json` 是唯一真源，管线只读它。
 * 分集想覆盖，必须显式写 `visual.brand_override: true`，否则忽略并告警 ——
 * 让"换掉品牌开场"这件事不可能静默发生。
 */

import fs from 'node:fs';
import path from 'node:path';
import { SKILL_ROOT } from './project.mjs';

export const BRAND_DIR = path.join(SKILL_ROOT, 'assets', 'brand');
export const OPENING_MANIFEST = path.join(BRAND_DIR, 'opening.json');

const DEFAULTS = Object.freeze({
  clip: '',
  in: 0,
  out: 0,
  crop: 'center',
});

/**
 * 读品牌开场清单。缺文件 = 没有固定开场（返回 null），不是错误 ——
 * 存量集/测试环境不该因为少了品牌目录就炸。
 */
export function readOpeningManifest(file = OPENING_MANIFEST) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`品牌开场清单不是合法 JSON：${file}（${error.message}）`);
  }
  const clip = String(data.clip ?? '').trim();
  if (!clip) return null;
  const inS = Math.max(0, Number(data.in ?? DEFAULTS.in) || 0);
  const outS = Math.max(0, Number(data.out ?? DEFAULTS.out) || 0);
  if (outS > 0 && outS <= inS) {
    throw new Error(`品牌开场清单的 out(${outS}) 必须大于 in(${inS})：${file}`);
  }
  return {
    clip,
    in: inS,
    out: outS,
    crop: String(data.crop ?? DEFAULTS.crop),
    note: String(data.note ?? ''),
    file,
  };
}

/**
 * 本集实际生效的开场配置。
 *
 * 优先级（刻意做成单向）：
 *   1. 品牌清单存在 → 用品牌清单；分集写了不同的 intro_clip 且没开 brand_override → 忽略 + 告警
 *   2. 品牌清单不存在 → 才退回分集 visual.intro_clip（兼容老环境）
 *   3. 分集写 intro_clip: "" → 这一集不要开场（显式关闭仍允许，但要告警说明"偏离品牌"）
 *
 * @returns {{clip:string, in:number, out:number, crop:string, source:'brand'|'episode'|'none',
 *            ignoredEpisodeValue:string|null, disabled:boolean}}
 */
export function resolveOpening(episode = {}, manifest = readOpeningManifest()) {
  const visual = episode.visual || {};
  const episodeClip = visual.intro_clip === undefined || visual.intro_clip === null
    ? null
    : String(visual.intro_clip).trim();
  const episodeIn = Number(visual.intro_clip_in ?? NaN);
  const episodeOut = Number(visual.intro_clip_out ?? NaN);
  const override = visual.brand_override === true;

  // 没有品牌清单：退回分集配置（老环境/测试）
  if (!manifest) {
    if (!episodeClip) {
      return { clip: '', in: 0, out: 0, crop: 'center', source: 'none', ignoredEpisodeValue: null, disabled: true };
    }
    return {
      clip: episodeClip,
      in: Number.isFinite(episodeIn) ? Math.max(0, episodeIn) : 0,
      out: Number.isFinite(episodeOut) ? Math.max(0, episodeOut) : 0,
      crop: 'center',
      source: 'episode',
      ignoredEpisodeValue: null,
      disabled: false,
    };
  }

  // 有品牌清单：默认强制用品牌
  if (override) {
    if (!episodeClip) {
      // 显式 override 但没写 clip = 明确要关掉
      return { clip: '', in: 0, out: 0, crop: 'center', source: 'episode', ignoredEpisodeValue: null, disabled: true };
    }
    return {
      clip: episodeClip,
      in: Number.isFinite(episodeIn) ? Math.max(0, episodeIn) : manifest.in,
      out: Number.isFinite(episodeOut) ? Math.max(0, episodeOut) : manifest.out,
      crop: 'center',
      source: 'episode',
      ignoredEpisodeValue: null,
      disabled: false,
    };
  }

  const diverged = episodeClip !== null && episodeClip !== manifest.clip;
  return {
    clip: manifest.clip,
    in: manifest.in,
    out: manifest.out,
    crop: manifest.crop,
    source: 'brand',
    ignoredEpisodeValue: diverged ? episodeClip : null,
    disabled: false,
  };
}
