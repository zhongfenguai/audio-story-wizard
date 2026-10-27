import fs from 'node:fs';
import path from 'node:path';
import { hashFile } from './cache.mjs';
import { writeArtifactRecord } from './artifact-contract.mjs';

export const COVER_SPECS = [
  { name: 'vertical', w: 1080, h: 1440, ratio: '3:4', crop: 'crop=ih*3/4:ih,scale=1080:1440' },
  { name: 'horizontal', w: 1440, h: 1080, ratio: '4:3', crop: 'crop=ih*4/3:ih,scale=1440:1080' },
];

export function coverPaths(outDir, suffix = '') {
  if (typeof suffix !== 'string' || /[/\\]/.test(suffix)) throw new Error('封面suffix不能包含目录分隔符');
  return COVER_SPECS.map((spec) => ({ spec, file: path.join(outDir, `cover_${spec.name}${suffix}.jpg`) }));
}

export function coverManifestPath(file) {
  const suffix = path.basename(file).replace(/^cover_(vertical|horizontal)/, '').replace(/\.jpg$/, '');
  return path.join(path.dirname(file), `cover_manifest${suffix}.json`);
}

/**
 * 把封面选帧秒数写回 episode.yaml 的 publish.cover_frames。
 *
 * 为什么必须有这一步：`glm cover --at-v 6 --at-h 6` 出的是对的图，但配置停在默认 6.5，
 * 交付页 / `glm status` 读的是 yaml —— 于是审核人拿着错误秒数去核封面（ep036 实案）。
 * 产物与配置脱节比没有功能更坏：它看起来是「用了 6s」，其实记录里是 6.5s。
 *
 * 只做**逐行文本替换**，不整份重写：episode.yaml 里有大段注释（voice 参数说明、
 * visual 的每字段来历），saveEpisode() 整份 stringify 会把注释抹掉。
 * 结构不认识时返回 false，由调用方明确告知而不是静默跳过。
 *
 * @param {string} root 项目根目录
 * @param {{vertical?:{at?:number,crop?:any},horizontal?:{at?:number,crop?:any}}} frames
 * @returns {boolean} true = 已写入；false = 找不到 cover_frames 块（调用方需回退/告警）
 */
export function patchCoverFramesBlock(root, frames) {
  const file = path.join(root, 'episode.yaml');
  if (!fs.existsSync(file)) return false;
  const lines = fs.readFileSync(file, 'utf8').split('\n');

  // cover_frames 缩在 publish: 之下，不能锚 ^cover_frames:（顶层写法也要能认，故不限缩进）
  const header = lines.findIndex((l) => /^(\s*)cover_frames:\s*(#.*)?$/.test(l));
  if (header < 0) return false;
  const at = header;
  const framesIndent = lines[at].match(/^(\s*)/)[1].length;

  // 块范围：到下一个不缩进的非空行为止
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (l.match(/^(\s*)/)[1].length <= framesIndent) { end = i; break; }
  }

  let touched = 0;
  for (const key of ['vertical', 'horizontal']) {
    const want = frames?.[key];
    if (!want) continue;
    const keyAt = lines.findIndex((l, i) => i > at && i < end
      && new RegExp(`^\\s+${key}:\\s*(#.*)?$`).test(l));
    if (keyAt < 0) continue;
    const indent = lines[keyAt].match(/^(\s+)/)[1];
    // 子键范围
    let subEnd = end;
    for (let i = keyAt + 1; i < end; i += 1) {
      const l = lines[i];
      if (!l.trim()) continue;
      if (l.match(/^(\s*)/)[1].length <= indent.length) { subEnd = i; break; }
    }
    const subIndent = `${indent}  `;
    const patchSub = (subKey, value) => {
      const line = `${subIndent}${subKey}: ${value === null ? 'null' : value}`;
      const idx = lines.findIndex((l, i) => i > keyAt && i < subEnd
        && new RegExp(`^\\s+${subKey}:`).test(l));
      if (idx >= 0) {
        // 已有该子键：原地替换这一行
        lines[idx] = line;
        return true;
      }
      // 没有：插在该子块最后一个键行之后（不插到块尾注释后面）
      let pos = keyAt + 1;
      for (let i = subEnd - 1; i > keyAt; i -= 1) {
        if (/^\s+[A-Za-z_][\w-]*:/.test(lines[i])) { pos = i + 1; break; }
      }
      lines.splice(pos, 0, line);
      subEnd += 1;
      end += 1;
      return true;
    };

    if (want.at !== undefined && Number.isFinite(Number(want.at))) {
      if (patchSub('at', Number(want.at))) touched += 1;
    }
    if (want.crop !== undefined) {
      const crop = Array.isArray(want.crop) && want.crop.length === 4
        ? `[${want.crop.join(', ')}]`
        : 'null';
      if (patchSub('crop', crop)) touched += 1;
    }
  }
  if (!touched) return false;
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return true;
}

/** 双图先验证再提交；清单最后写入，中断时指纹使半组产物失效。 */
export function commitCoverPair({ outDir, suffix = '', style, render, validate, evidence }) {
  const outputs = coverPaths(outDir, suffix);
  fs.mkdirSync(outDir, { recursive: true });
  const pendingDir = fs.mkdtempSync(path.join(outDir, '.cover-pending-'));
  const backups = new Map(), committed = [];
  try {
    for (const { spec, file } of outputs) {
      const pending = path.join(pendingDir, path.basename(file));
      render(spec, pending);
      validate(pending);
      if (fs.existsSync(file)) {
        const backup = path.join(pendingDir, `${path.basename(file)}.backup`);
        fs.copyFileSync(file, backup);
        backups.set(file, backup);
      }
    }
    const record = evidence();
    for (const { file } of outputs) {
      fs.renameSync(path.join(pendingDir, path.basename(file)), file);
      committed.push(file);
    }
    writeArtifactRecord(coverManifestPath(outputs[0].file), {
      ...record, style,
      outputs: Object.fromEntries(outputs.map(({ file }) => [path.basename(file), hashFile(file)])),
    });
    return outputs.map((output) => ({ ...output, style, ok: true }));
  } catch (error) {
    for (const file of committed) {
      if (backups.has(file)) fs.copyFileSync(backups.get(file), file);
      else fs.rmSync(file, { force: true });
    }
    throw error;
  } finally { fs.rmSync(pendingDir, { recursive: true, force: true }); }
}
