/** 交付审核页(2026-10-24 立):完整制作后生成 renders/delivery.html 集中审核材料。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildDeliveryPage } from '../cli/lib/delivery.mjs';

test('交付页包含审核所需的全部区块与相对路径引用', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-'));
  fs.writeFileSync(path.join(root, 'episode.yaml'), [
    'episode: ep000',
    'title: "第0集·测试书"',
    'book:',
    '  name: "测试书"',
    '  author: "作者"',
    'duration_s: 65',
    'wpm: 248',
    'audio:',
    '  bgm:',
    '    track: old-old-love-1038.mp3',
  ].join('\n'));
  fs.mkdirSync(path.join(root, 'renders'), { recursive: true });
  fs.writeFileSync(path.join(root, 'renders', 'preview.mp4'), 'x');
  fs.writeFileSync(path.join(root, 'renders', 'cover_vertical.jpg'), 'x');
  fs.mkdirSync(path.join(root, 'visual', 'images'), { recursive: true });
  fs.writeFileSync(path.join(root, 'visual', 'images', 'a.jpg'), 'x');
  fs.writeFileSync(path.join(root, 'SCRIPT.md'), [
    '## 发布信息(不进旁白)', '',
    '- 文案:你不是不合群，是不想陪笑。不用向谁解释。',
    '- 标签:好书分享 测试书', '',
    '## 旁白', '',
    '### 节拍 1 · 开场', '',
    '你不是不合群，是不想陪笑。「一句可核的原句。」不用向谁解释。',
  ].join('\n'));
  const html = buildDeliveryPage(root, { duration: 64.2, loudness: '-14 LUFS' });
  const needles = ['发布面（单一文案工件）', '你不是不合群', '一句可核的原句', '标签', 'preview.mp4',
    'cover_vertical.jpg', 'visual/images/a.jpg', '人工审核清单', '64.2s 实测'];
  const sfxTrack = path.join(import.meta.dirname, '..', 'assets', 'sfx', 'old-old-love-1038.mp3');
  if (fs.existsSync(sfxTrack)) needles.push('old-old-love');
  for (const needle of needles) {
    assert.ok(html.includes(needle), `页面缺「${needle}」`);
  }
  // 相对路径从 renders/ 出发,不带集根前缀
  assert.ok(!html.includes('src="/'), '引用不许绝对路径');
  assert.ok(html.includes('src="preview.mp4"'), '成片引用应为相对路径');
  // 机检区块在场(error/warning 至少渲染一种容器)
  assert.ok(html.includes('机检（glm script --check'));
});
