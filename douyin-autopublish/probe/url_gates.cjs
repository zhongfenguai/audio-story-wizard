#!/usr/bin/env node
/**
 * 页面判据回归 —— 拿 2026-10-12 真实日志里出现过的 URL 跑 publish.cjs 的两道闸。
 *
 * 那天踩的坑：登录后的 creator 标签页里 goto(/content/upload) 被 SPA 跳到 /content/manage，
 * 视频注进 manage 页的隐藏 file input，随后跳的是 ep019（已有作品）的编辑页 —— 整轮白跑。
 * 用法：node probe/url_gates.cjs   （不碰浏览器，纯字符串判据）
 */
const { UPLOAD_URL } = require('../lib/config.cjs');
const { isUploadPage, existingWorkIid } = require('../lib/publish_extras.cjs');

const CASES = [
  // [判据, 页面 URL, 应否放行, 这条是哪晚的现场]
  ['upload', 'https://creator.douyin.com/creator-micro/content/manage', false, '被重定向到 manage（当晚的故障现场）'],
  ['upload', 'https://creator.douyin.com/creator-micro/content/upload', true, '正常上传页'],
  ['upload', 'https://creator.douyin.com/creator-micro/content/upload?x=1', true, '上传页带 query'],
  ['edit', 'https://creator.douyin.com/creator-micro/content/post/video?iid=1000000000000000000&enter_from=manage', false, 'ep019 的编辑页，带 iid'],
  ['edit', 'https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page', true, '新上传的表单，无 iid'],
];

let bad = 0;
for (const [gate, url, want, why] of CASES) {
  const pass = gate === 'upload' ? isUploadPage(url, UPLOAD_URL) : !existingWorkIid(url);
  if (pass !== want) bad += 1;
  console.log(`${pass === want ? '✓' : '✗'} ${url.replace('https://creator.douyin.com/creator-micro', '')} → ${pass ? '放行' : '拦下'}（期望 ${want ? '放行' : '拦下'}：${why}）`);
}
console.log(bad ? `URL_GATES_FAIL ${bad}` : 'URL_GATES_OK 5/5');
process.exit(bad ? 1 : 0);
