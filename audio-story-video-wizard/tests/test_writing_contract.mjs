import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scriptReviewErrors, writingContract, writingPackErrors, approvedScriptVersion,
  legacyStructure, STRUCTURE_FLOOR,
} from '../cli/lib/writing-contract.mjs';
import { defaultEpisode } from '../cli/lib/project.mjs';

/** ep046–ep049 旧口径 fixture：BRIEF 带选题卡、审稿 3 结论、写作包 v5。 */
function legacyProject(episode = 'ep046') {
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

/** ep050+ 最小口径 fixture：BRIEF 无选题卡、审稿只两栏、写作包 v6。 */
function minimalProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-writing-'));
  fs.mkdirSync(path.join(root, 'review'), { recursive: true });
  fs.mkdirSync(path.join(root, 'writing-pack'), { recursive: true });
  const ep = defaultEpisode('ep050', '测试');
  fs.writeFileSync(path.join(root, 'episode.yaml'), 'episode: ep050\n');
  fs.writeFileSync(path.join(root, 'BRIEF.md'), [
    '| 书目与作者 | 测试书，某作者，某版本 |',
    '| 计划时长与语速 | 65 秒、248 字/分 |',
    '| 备选书目 | 另一本（落选：题材不合） |',
    '| 失败条件 | 版本不可核 → 换书 |',
    '| 发布授权 | 仅草稿 |',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'review', 'QUOTE_CHECK.md'), [
    '# QUOTE_CHECK — 测试书',
    '',
    '- 书目：测试书',
    '- 版本：v1',
    '- 章节/上下文：第一章',
    '- 证据状态：已核',
    '',
    '| 旁白原句 | 分类 | 原书位置 | 核验结论 |',
    '|---|---|---|---|',
    '| 一句完整的话。 | 原文 | 第一章 | 逐字一致 |',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), '## 旁白\n\n### 段落 1\n一句完整的话。\n');
  return { root, ep };
}

function legacyReview(root) {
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

// —— 边界：ep041–049 一律不追溯，ep050 起才走新口径 ——

test('STRUCTURE_FLOOR=50，旧集全部判为 legacy', () => {
  assert.equal(STRUCTURE_FLOOR, 50);
  for (const id of ['ep041', 'ep045', 'ep046', 'ep047', 'ep048', 'ep049']) {
    assert.equal(legacyStructure({ episode: id }), true, `${id} 应为 legacy`);
  }
  assert.equal(legacyStructure({ episode: 'ep050' }), false);
  assert.equal(legacyStructure({ episode: 'ep051' }), false);
});

test('旧集写作契约完全不校验，重跑 VOICE 不会被新口径拦', () => {
  for (const id of ['ep045', 'ep046', 'ep047', 'ep048', 'ep049']) {
    const { root, ep } = legacyProject(id);
    const contract = writingContract(root, ep);
    assert.deepEqual(contract.errors, [], `${id} 不应产生任何 error`);
    assert.equal(contract.version, null, `${id} 不应重新计算版本`);
    assert.equal(approvedScriptVersion(root, { stage_history: [] }, ep), null);
  }
});

// —— 旧口径（ep046–049）仍按 3 结论审稿 ——

test('旧集审稿必须有明确结论且关闭阻塞项', () => {
  const { root, ep } = legacyProject('ep046');
  assert.ok(scriptReviewErrors(root, ep).some((error) => error.includes('SCRIPT-REVIEW')));
  fs.writeFileSync(path.join(root, 'review', 'SCRIPT-REVIEW.md'),
    '- 认领/指认结论：通过\n- 来源与选书关联结论：通过\n- 阻塞项：选书咬合待判断\n- 复核结论：通过\n');
  assert.ok(scriptReviewErrors(root, ep).some((error) => error.includes('阻塞项')));
  legacyReview(root);
  assert.deepEqual(scriptReviewErrors(root, ep), []);
});

test('旧集审稿缺判定依据不能交终稿', () => {
  const { root, ep } = legacyProject('ep046');
  fs.writeFileSync(path.join(root, 'review', 'SCRIPT-REVIEW.md'),
    '- 认领/指认结论：通过\n- 来源与选书关联结论：通过\n- 阻塞项：无\n- 复核结论：通过\n\n## 判定依据\n');
  assert.ok(scriptReviewErrors(root, ep).some((error) => error.includes('判定依据')));
});

// —— 新口径（ep050+）：只需 SCRIPT + BRIEF + QUOTE_CHECK ——

test('ep050 不要求写作包与审稿，正文过了即可', () => {
  const { root, ep } = minimalProject();
  assert.deepEqual(writingContract(root, ep).errors, []);
  assert.deepEqual(scriptReviewErrors(root, ep), []);
  assert.equal(writingPackErrors(root, ep).length, 0);
});

test('ep050 缺 QUOTE_CHECK 直接拒绝', () => {
  const { root, ep } = minimalProject();
  fs.rmSync(path.join(root, 'review', 'QUOTE_CHECK.md'));
  assert.ok(writingContract(root, ep).errors.some((error) => error.includes('QUOTE_CHECK')));
});

test('ep050 空旁白不能确认 SCRIPT', () => {
  const { root, ep } = minimalProject();
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), '## 旁白\n\n### 段落 1\n');
  assert.ok(writingContract(root, ep).errors.some((error) => error.includes('旁白为空')));
});

test('ep050 缺 SCRIPT 仍是 error', () => {
  const { root, ep } = minimalProject();
  fs.rmSync(path.join(root, 'SCRIPT.md'));
  assert.ok(writingContract(root, ep).errors.some((error) => error.includes('SCRIPT.md')));
});

test('ep050 改正文或 BRIEF 会让旧 SCRIPT 确认失效', () => {
  const { root, ep } = minimalProject();
  const version = writingContract(root, ep).version;
  assert.equal(version.length, 64);
  const state = {
    current_stage: 'VOICE',
    stage_history: [{ stage: 'SCRIPT', status: '已确认', artifact_version: version }],
  };
  assert.equal(approvedScriptVersion(root, state, ep), version);
  fs.appendFileSync(path.join(root, 'SCRIPT.md'), '\n另一句。\n');
  assert.throws(() => approvedScriptVersion(root, state, ep), /重新确认/);
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), '## 旁白\n\n### 段落 1\n一句完整的话。\n');
  assert.equal(approvedScriptVersion(root, state, ep), version);
  fs.appendFileSync(path.join(root, 'BRIEF.md'), '\n- 补充说明\n');
  assert.throws(() => approvedScriptVersion(root, state, ep), /重新确认/);
  fs.writeFileSync(path.join(root, 'BRIEF.md'), [
    '| 书目与作者 | 测试书，某作者，某版本 |',
    '| 计划时长与语速 | 65 秒、248 字/分 |',
    '| 备选书目 | 另一本（落选：题材不合） |',
    '| 失败条件 | 版本不可核 → 换书 |',
    '| 发布授权 | 仅草稿 |',
  ].join('\n'));
  fs.appendFileSync(path.join(root, 'review', 'QUOTE_CHECK.md'), '\n| 补充 | 原文 | 第二章 | 逐字一致 |\n');
  assert.throws(() => approvedScriptVersion(root, state, ep), /重新确认/);
});
