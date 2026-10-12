#!/usr/bin/env node
/**
 * 生成一张底图(智谱 CogView)。
 *
 * 为什么单独一个脚本:密钥在 ~/.zshrc 里,只有交互式 shell 才加载。
 * 由 `zsh -ic "node gen_image.mjs ..."` 调用,密钥只存在于**子进程环境**,
 * 不进入 glm 主进程、不落盘、不进日志。本脚本只打印状态与字节数,绝不回显密钥或原始响应。
 *
 * 用法: node gen_image.mjs --prompt-file <f> --size 864x1152 --out <path> [--model cogview-3-flash]
 * 输出: 一行 JSON {ok, status, bytes, file, model, size, error?}
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};

const model = flag('model', 'cogview-3-flash');
const size = flag('size', '864x1152');
const out = flag('out');
const promptFile = flag('prompt-file');
const timeoutMs = Number(flag('timeout', 120000));

function done(payload, code = 0) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exit(code);
}

const key = process.env.ZHIPUAI_API_KEY;
if (!key) done({ ok: false, status: 'no-key', error: 'ZHIPUAI_API_KEY 未在交互式 shell 环境里设置' }, 2);
if (!out || !promptFile) done({ ok: false, status: 'usage', error: '需要 --prompt-file 与 --out' }, 2);

const prompt = fs.readFileSync(promptFile, 'utf8').trim();
if (!prompt) done({ ok: false, status: 'empty-prompt', error: '提示词为空' }, 2);

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);

try {
  const res = await fetch('https://open.bigmodel.cn/api/paas/v4/images/generations', {
    method: 'POST',
    signal: controller.signal,
    headers: {
      // 密钥只在这里出现,且只作为请求头 —— 不打印、不落盘
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model, prompt, size }),
  });

  if (!res.ok) {
    // 只回报状态码,不回显响应体(可能含请求回显)
    done({ ok: false, status: res.status, error: `HTTP ${res.status}`, model, size }, 1);
  }

  const data = await res.json();
  const item = data && data.data && data.data[0];
  if (!item) done({ ok: false, status: 'empty', error: '响应里没有图片数据', model, size }, 1);

  let bytes;
  if (item.b64_json) {
    bytes = Buffer.from(item.b64_json, 'base64');
  } else if (item.url) {
    const img = await fetch(item.url, { signal: controller.signal });
    if (!img.ok) done({ ok: false, status: img.status, error: `下载图片失败 HTTP ${img.status}` }, 1);
    bytes = Buffer.from(await img.arrayBuffer());
  } else {
    done({ ok: false, status: 'no-image', error: '响应既无 b64_json 也无 url' }, 1);
  }

  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, bytes);
  done({ ok: true, status: 200, bytes: bytes.length, file: out, model, size });
} catch (err) {
  done({ ok: false, status: 'exception', error: String(err.message || err).slice(0, 160), model, size }, 1);
} finally {
  clearTimeout(timer);
}
