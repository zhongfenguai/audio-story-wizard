#!/usr/bin/env node
/**
 * 从 SCRIPT.md 的「旁白」段落生成发布正文（body）。
 *
 * 口径对齐 ep024 之后的 spec：
 *   1. 只取 `## 旁白` 下的内容，「发布信息」段不进正文
 *   2. 去掉 `### 节拍 N · xxx` 小标题
 *   3. 去掉 [+1.9] 这类时间码 / 停顿标记
 *   4. 去掉开头报名语「今天分享的是。书名。」（节拍 1 整段）
 *   5. 末尾补书锚「作者《书名》」
 *
 * 用法：node build_spec_from_script.cjs ep033 [ep034 ...]
 */
const fs = require('fs');
const path = require('path');

const ROOT = '<repo>';

/** 从 SCRIPT.md 抽旁白纯文本 */
function extractNarration(scriptMd) {
  const lines = scriptMd.split('\n');
  const start = lines.findIndex((l) => /^##\s*旁白/.test(l));
  if (start < 0) throw new Error('NO_NARRATION_SECTION');
  const body = lines.slice(start + 1);
  const out = [];
  for (const raw of body) {
    let line = raw.trim();
    if (/^###/.test(line)) continue;          // 节拍小标题
    if (/^##\s/.test(line)) break;            // 下一个大段落
    if (!line) continue;
    line = line.replace(/\[\+[\d.]+\]/g, ''); // 时间码
    line = line.replace(/\s{2,}/g, '');
    if (line) out.push(line);
  }
  return out.join('');
}

/** 去掉开头的报名语段落 */
function dropIntro(text, book) {
  // 形如：今天分享的是。自在独行。  /  今天分享的是。[+1.9]自在独行。
  const patterns = [
    /^今天分享的是。?\s*[^。！？]*。?/,
    /^今天分享的是[，,。]?\s*/,
  ];
  let t = text;
  for (const re of patterns) {
    const m = t.match(re);
    if (m && m[0].includes(book)) { t = t.slice(m[0].length); break; }
    if (m && /^今天分享的是/.test(m[0])) { t = t.slice(m[0].length); break; }
  }
  return t.trim();
}

/** 补书锚：末尾若无《书名》则追加，正文最后一句缺句号时先补句号 */
function addAnchor(text, author, book) {
  const mark = `《${book}》`;
  if (text.includes(mark)) return text;
  const clean = text.replace(/\s+$/, '');
  const needsStop = !/[。！？…」』）)]$/.test(clean);
  return `${clean}${needsStop ? '。' : ''}${author || ''}${mark}`;
}

/** 解析「发布信息」段里单独写的文案与标签（作对照用，不进正文） */
function extractPublishInfo(scriptMd) {
  const lines = scriptMd.split('\n');
  const start = lines.findIndex((l) => /^##\s*发布信息/.test(l));
  if (start < 0) return { copy: '', tags: [] };
  let copy = '';
  let tags = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^##\s/.test(l)) break;
    const mCopy = l.match(/^-\s*文案[:：]\s*(.+)$/);
    if (mCopy) copy = mCopy[1].trim();
    const mTags = l.match(/^-\s*标签[:：]\s*(.+)$/);
    if (mTags) tags = mTags[1].trim().split(/\s+/).filter(Boolean);
  }
  return { copy, tags };
}

function build(id) {
  const dir = path.join(ROOT, 'episodes', id);
  const scriptPath = path.join(dir, 'SCRIPT.md');
  const yamlPath = path.join(dir, 'episode.yaml');
  if (!fs.existsSync(scriptPath)) throw new Error('NO_SCRIPT ' + id);

  const md = fs.readFileSync(scriptPath, 'utf8');
  const yaml = fs.readFileSync(yamlPath, 'utf8');
  const nameM = yaml.match(/book:\s*\n\s*name:\s*["']?([^"'\n]+)["']?/);
  const authorM = yaml.match(/author:\s*["']?([^"'\n]+)["']?/);
  const book = nameM ? nameM[1].trim() : null;
  const author = authorM ? authorM[1].trim() : '';
  if (!book) throw new Error('NO_BOOK ' + id);

  const narration = extractNarration(md);
  const cleaned = dropIntro(narration, book);
  const body = addAnchor(cleaned, author, book);
  const info = extractPublishInfo(md);
  const video = path.join(dir, 'renders', `${id}.mp4`);

  return {
    id, book, author, body,
    publishCopy: info.copy, publishTags: info.tags,
    videoExists: fs.existsSync(video), video,
    narrationRaw: narration.length,
  };
}

module.exports = { build, extractNarration, dropIntro, addAnchor, extractPublishInfo };

if (require.main === module) {
  const ids = process.argv.slice(2);
  if (!ids.length) { console.error('用法: node build_spec_from_script.cjs ep033 [ep034 ...]'); process.exit(1); }
  for (const id of ids) {
    const r = build(id);
    console.log('=== ' + id + ' 《' + r.book + '》 ' + r.author);
    console.log('母带:', r.videoExists ? '有' : '无');
    console.log('旁白原长:', r.narrationRaw, '→ 正文:', r.body.length, '字');
    console.log('正文:', r.body);
    if (r.publishCopy) console.log('发布信息文案(对照):', r.publishCopy);
    console.log('发布信息标签:', r.publishTags.join(' '));
    console.log();
  }
}
