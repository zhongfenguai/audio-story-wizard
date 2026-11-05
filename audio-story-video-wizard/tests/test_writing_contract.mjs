import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scriptReviewErrors, writingContract, writingPackErrors, approvedScriptVersion,
} from '../cli/lib/writing-contract.mjs';
import { defaultEpisode } from '../cli/lib/project.mjs';

function project(episode = 'ep046') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-writing-'));
  fs.mkdirSync(path.join(root, 'review'), { recursive: true });
  fs.mkdirSync(path.join(root, 'writing-pack'), { recursive: true });
  const ep = defaultEpisode(episode, '测试');
  fs.writeFileSync(path.join(root, 'episode.yaml'), `episode: ${episode}\n`);
  fs.writeFileSync(path.join(root, 'BRIEF.md'), [
    '| 种子ID | RT-01 |', '| 心理任务 | 被理解 |', '| 欲望 | 想被理解 |',
    '| 冲突 | 想开口 ↔ 怕打扰 |', '| 规律 | 讲述有时帮助整理 |',
    '| 独有发现 | 把感受讲出次序 |', '| 证据锚 | 聊天框写了又删 |',
    '| 选书理由 | 本书讨论讲述与理解的真实关联 |',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), '## 旁白\n\n### 节拍 1\n一句完整的话。\n');
  return { root, ep };
}

function validReview(root) {
  fs.writeFileSync(path.join(root, 'review', 'SCRIPT-REVIEW.md'), [
    '- 认领/指认结论：通过',
    '- 来源与选书关联结论：通过',
    '- 阻塞项：无',
    '- 复核结论：通过',
    '',
    '## 判定依据',
    '正文只写可观察动作，材料支持发现，选书理由有真实关联。',
  ].join('\n'));
}

test('审稿必须有明确结论且关闭阻塞项，不能用待核文本交终稿', () => {
  const { root } = project();
  assert.ok(scriptReviewErrors(root).some((error) => error.includes('SCRIPT-REVIEW')));
  fs.writeFileSync(path.join(root, 'review', 'SCRIPT-REVIEW.md'),
    '- 认领/指认结论：通过\n- 来源与选书关联结论：通过\n- 阻塞项：选书咬合待判断\n- 复核结论：通过\n');
  assert.ok(scriptReviewErrors(root).some((error) => error.includes('阻塞项')));
  validReview(root);
  assert.deepEqual(scriptReviewErrors(root), []);
  fs.writeFileSync(path.join(root, 'review', 'SCRIPT-REVIEW.md'),
    '- 认领/指认结论：通过\n- 来源与选书关联结论：通过\n- 阻塞项：无\n- 复核结论：通过\n\n## 判定依据\n');
  assert.ok(scriptReviewErrors(root).some((error) => error.includes('判定依据')));
});

test('写作确认绑定包、稿和审稿；修改任一项后旧确认失效', () => {
  const { root, ep } = project();
  fs.writeFileSync(path.join(root, 'writing-pack', 'manifest.md'), 'pack_version: v5\n占位\n');
  validReview(root);
  assert.ok(writingPackErrors(root, ep).some((error) => error.includes('本集种子')));
  for (const name of ['writer-rules.md', 'script-review-checklist.md', 'selection.md',
    'content-sources.md', 'narration-craft.md', 'script-review-template.md']) {
    fs.writeFileSync(path.join(root, 'writing-pack', name), `# ${name}\n`);
  }
  fs.writeFileSync(path.join(root, 'writing-pack', 'manifest.md'), [
    'pack_version: v5', '- 种子ID：RT-01', '- 独有发现：把感受讲出次序', '- 证据锚：聊天框写了又删',
  ].join('\n'));
  const version = writingContract(root, ep).version;
  const state = { current_stage: 'VOICE', stage_history: [{ stage: 'SCRIPT', status: '已确认', artifact_version: version }] };
  assert.equal(approvedScriptVersion(root, state, ep), version);
  fs.appendFileSync(path.join(root, 'SCRIPT.md'), '\n另一句。\n');
  assert.throws(() => approvedScriptVersion(root, state, ep), /重新确认/);
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), '## 旁白\n\n### 节拍 1\n一句完整的话。\n');
  assert.equal(approvedScriptVersion(root, state, ep), version);
  fs.writeFileSync(path.join(root, 'review', 'QUOTE_CHECK.md'),
    '书目：测试书\n版本：合法版本\n章节/上下文：第一章\n转述：选择\n证据状态：已核\n');
  assert.throws(() => approvedScriptVersion(root, state, ep), /重新确认/);
});

test('重复打包的生成时间不属于写作版本', () => {
  const { root, ep } = project();
  for (const name of ['writer-rules.md', 'script-review-checklist.md', 'selection.md',
    'content-sources.md', 'narration-craft.md', 'script-review-template.md']) {
    fs.writeFileSync(path.join(root, 'writing-pack', name), `# ${name}\n`);
  }
  const manifest = ['pack_version: v5', '- 生成时间:2026-11-05T00:00:00Z',
    '- 种子ID：RT-01', '- 独有发现：把感受讲出次序', '- 证据锚：聊天框写了又删'].join('\n');
  fs.writeFileSync(path.join(root, 'writing-pack', 'manifest.md'), manifest);
  validReview(root);
  const version = writingContract(root, ep).version;
  fs.writeFileSync(path.join(root, 'writing-pack', 'manifest.md'), manifest.replace('T00:00:00Z', 'T01:00:00Z'));
  assert.equal(writingContract(root, ep).version, version);
});

test('旧分集不追溯补写作契约', () => {
  const { root, ep } = project('ep045');
  assert.deepEqual(writingContract(root, ep).errors, []);
});
