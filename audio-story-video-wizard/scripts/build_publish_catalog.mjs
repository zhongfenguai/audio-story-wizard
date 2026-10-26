import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEpisode, buildTags, SKILL_ROOT } from '../cli/lib/project.mjs';
import { parseScript } from '../cli/lib/text.mjs';

/** 只扫描分集发布信息与已存在的母片，预览文件不能冒充可发布成片。 */
export function buildCatalog(workspace) {
  const episodes = path.join(workspace, 'episodes');
  const data = {};
  for (const dir of fs.readdirSync(episodes, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!dir.isDirectory() || !/^ep\d+$/.test(dir.name)) continue;
    const root = path.join(episodes, dir.name);
    const episode = loadEpisode(root);
    const script = path.join(root, 'SCRIPT.md');
    if (!episode || !fs.existsSync(script)) continue;
    const { meta } = parseScript(fs.readFileSync(script, 'utf8'));
    const master = path.join(root, 'renders', `${episode.episode || dir.name}.mp4`);
    const isMaster = fs.existsSync(master) && fs.statSync(master).isFile() && fs.statSync(master).size > 0;
    const themeKey = Object.keys(meta).find((key) => key.startsWith('主题句'));
    data[dir.name] = {
      // 发布面单一「文案」工件(2026-10-24):title 字段为展示用兜底;新集发布以「文案」行(旁白摘录)为准。
      title: meta['文案'] || meta['标题'] || episode.title || '',
      desc: meta['文案'] || '',
      tags: meta['标签'] ? meta['标签'].split(/[,，\s#]+/u).filter(Boolean) : buildTags(episode),
      theme: themeKey ? meta[themeKey] : '',
      book: episode.book?.name || '',
      author: episode.book?.author || '',
      video: isMaster ? master : null,
      status: isMaster ? '已出片' : (fs.existsSync(path.join(root, 'renders', 'preview.mp4')) ? '待验收' : '未出片'),
    };
  }
  return data;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const workspace = path.resolve(process.argv[2] || path.join(SKILL_ROOT, '..'));
  const output = path.join(workspace, 'publish-catalog.js');
  const data = buildCatalog(workspace);
  fs.writeFileSync(output, '// 由 build_publish_catalog.mjs 生成，发布信息以分集文件为准。\n'
    + `window.GLM_EPISODES = ${JSON.stringify(data, null, 2)};\n`, 'utf8');
  console.log(`已生成 ${Object.keys(data).length} 集发布信息：${output}`);
}
