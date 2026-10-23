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
