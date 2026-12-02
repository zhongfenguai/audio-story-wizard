#!/usr/bin/env node
/**
 * 从 SCRIPT.md 生成发布 spec（body 走对标账号A结构口径）。
 *
 * 2026-10-26 重构 —— 与旧版的关键差异：
 *
 *   旧版：正文 = 「## 旁白」全文清洗 + 末尾补「作者《书名》」书锚。
 *         结果是正文长度跟着旁白走（平均 280 字），而且必带书名号，
 *         与对标账号（对标账号A 57 条：中位 88 字、3 句、零书名号）是两种内容品类。
 *
 *   新版：正文 = `## 发布信息` 段里手写的「文案」，旁白**只用于核对**。
 *         文案本来就该是另一段独立创作的短文案，而不是旁白的压缩版；
 *         取手写文案意味着结构由写作者按 desc.cjs 的规则把控，程序只做校验。
 *
 *   为什么要分开：旁白是给耳朵听的故事，正文是给眼睛扫的短文案。
 *   把旁白塞进正文，等于让读者读一份逐字稿。
 *
 * 用法：
 *   node build_spec_from_script.cjs ep033 [ep034 ...]          # 只体检，打印结果
 *   node build_spec_from_script.cjs ep036 --write              # 写 spec/ep036.json
 *   node build_spec_from_script.cjs ep036 --write --force      # 覆盖已存在的 spec
 */
const fs = require('fs');
const path = require('path');
const { descErrors, descProfile, DESC_RULES } = require('../autopublish/desc.cjs');

const ROOT = path.resolve(__dirname, '..');
const SPEC_DIR = path.join(__dirname, 'spec');

/** 从 SCRIPT.md 抽旁白纯文本（仅用于核对，不进正文） */
function extractNarration(scriptMd) {
  const lines = scriptMd.split('\n');
  const start = lines.findIndex((l) => /^##\s*旁白/.test(l));
  if (start < 0) throw new Error('NO_NARRATION_SECTION');
  const out = [];
  for (const raw of lines.slice(start + 1)) {
    let line = raw.trim();
    if (/^###/.test(line)) continue;
    if (/^##\s/.test(line)) break;
    if (!line) continue;
    line = line.replace(/\[\+[\d.]+\]/g, '').replace(/\s{2,}/g, '');
    if (line) out.push(line);
  }
  return out.join('');
}

/** 解析「发布信息」段：文案 + 标签 */
function extractPublishInfo(scriptMd) {
  const lines = scriptMd.split('\n');
  const start = lines.findIndex((l) => /^##\s*发布信息/.test(l));
  if (start < 0) return { copy: '', tags: [] };
  let copy = '';
  let tags = [];
  for (const raw of lines.slice(start + 1)) {
    const l = raw.trim();
    if (/^##\s/.test(l)) break;
    const mCopy = l.match(/^-\s*文案[:：]\s*(.+)$/);
    if (mCopy) copy = mCopy[1].trim();
    const mTags = l.match(/^-\s*标签[:：]\s*(.+)$/);
    if (mTags) tags = mTags[1].trim().split(/\s+/).filter(Boolean);
  }
  return { copy, tags };
}

/** 从 episode.yaml 取书名 / 作者 */
function readBook(yaml) {
  const nameM = yaml.match(/book:\s*\n\s*name:\s*["']?([^"'\n]+)["']?/);
  const authorM = yaml.match(/author:\s*["']?([^"'\n]+)["']?/);
  return { book: nameM ? nameM[1].trim() : null, author: authorM ? authorM[1].trim() : '' };
}

function build(id) {
  const dir = path.join(ROOT, 'episodes', id);
  const scriptPath = path.join(dir, 'SCRIPT.md');
  const yamlPath = path.join(dir, 'episode.yaml');
  if (!fs.existsSync(scriptPath)) throw new Error('NO_SCRIPT ' + id);
  if (!fs.existsSync(yamlPath)) throw new Error('NO_EPISODE_YAML ' + id);

  const md = fs.readFileSync(scriptPath, 'utf8');
  const { book, author } = readBook(fs.readFileSync(yamlPath, 'utf8'));
  if (!book) throw new Error('NO_BOOK ' + id);

  const { copy, tags } = extractPublishInfo(md);
  if (!copy) throw new Error('NO_COPY_SECTION ' + id + ' —— 「## 发布信息」里缺少「- 文案:」行');

  const narration = extractNarration(md);
  const profile = descProfile(copy);
  const errors = descErrors(copy);
  const video = path.join(dir, 'renders', `${id}.mp4`);

  return {
    id,
    spec: {
      video: fs.existsSync(video) ? path.relative(path.join(ROOT, 'channels-autopublish'), video) : null,
      hook: copy.split(/(?<=[。！？])/)[0] || copy,
      book,
      author,
      body: copy,
      tags,
    },
    profile,
    errors,
    narrationChars: [...narration].length,
    videoExists: fs.existsSync(video),
  };
}

function report(r) {
  console.log('=== ' + r.id + ' 《' + r.spec.book + '》 ' + (r.spec.author || ''));
  console.log('  母带:', r.videoExists ? (r.spec.video || '有') : '无');
  console.log(`  正文 ${r.profile.chars} 字 / ${r.profile.sentences} 句 / 最长句 ${r.profile.longest} 字`
    + `  ${r.profile.inTargetRange ? '(命中 ' + DESC_RULES.targetChars.join('–') + ' 字主区间)' : '(不在主区间)'}`);
  console.log('  旁白原长:', r.narrationChars, '字（仅核对，不进正文）');
  console.log('  结构:', r.errors.length ? '✗ ' + r.errors.join(',') : '✓ 达标');
  console.log('  正文:', r.spec.body);
  console.log('  标签:', r.spec.tags.join(' '));
  console.log();
}

module.exports = { build, extractNarration, extractPublishInfo, readBook };

if (require.main === module) {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const force = args.includes('--force');
  const ids = args.filter((a) => !a.startsWith('--'));
  if (!ids.length) {
    console.error('用法: node build_spec_from_script.cjs ep033 [ep034 ...] [--write] [--force]');
    process.exit(1);
  }
  let failed = 0;
  for (const id of ids) {
    try {
      const r = build(id);
      report(r);
      if (write) {
        if (r.errors.length && !force) {
          console.error(`  ✗ ${id} 结构未达标，拒绝写入（--force 可强制）\n`);
          failed++;
          continue;
        }
        const outFile = path.join(SPEC_DIR, `${id}.json`);
        if (fs.existsSync(outFile) && !force) {
          console.error(`  ✗ ${outFile} 已存在（--force 可覆盖）\n`);
          failed++;
          continue;
        }
        fs.mkdirSync(SPEC_DIR, { recursive: true });
        fs.writeFileSync(outFile, JSON.stringify(r.spec, null, 2) + '\n');
        console.log('  → 已写入', path.relative(ROOT, outFile), '\n');
      }
    } catch (e) {
      console.error('  ✗ ' + id + ': ' + e.message + '\n');
      failed++;
    }
  }
  process.exit(failed ? 2 : 0);
}
