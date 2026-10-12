const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'accounts.json');

function readDoc() {
  if (!fs.existsSync(FILE)) { console.error('ACCOUNTS_FILE_MISSING ' + FILE); process.exit(2); }
  let d;
  try { d = JSON.parse(fs.readFileSync(FILE, 'utf8')); }
  catch (e) { console.error('ACCOUNTS_FILE_BAD_JSON ' + e.message); process.exit(2); }
  if (!Array.isArray(d.accounts) || !d.accounts.length) { console.error('ACCOUNTS_EMPTY'); process.exit(2); }
  return d;
}

const DOC = readDoc();
const LIST = DOC.accounts;

function accountArg() {
  const i = process.argv.indexOf('--account');
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function resolve(key) {
  if (!key || key === true) return null;
  const k = String(key).trim();
  return LIST.find((a) => a.name === k || String(a.finderId) === k || String(a.port) === k) || null;
}

// 视频号基本只有一个号：给了 --account 就按它匹配（匹配不到直接停），没给用 default。
function pick() {
  const key = accountArg();
  if (key) {
    const a = resolve(key);
    if (!a) {
      console.error(`ACCOUNT_NOT_FOUND "${key}"\n已登记：\n${LIST.map((x) => '  ' + x.name + '  端口 ' + x.port).join('\n')}`);
      process.exit(2);
    }
    return a;
  }
  return LIST.find((a) => a.name === DOC.default) || LIST[0];
}

const ACCOUNT = pick();
const PROFILE = path.isAbsolute(ACCOUNT.profileDir) ? ACCOUNT.profileDir : path.join(ROOT, ACCOUNT.profileDir);
const OUT = path.isAbsolute(ACCOUNT.outDir) ? ACCOUNT.outDir : path.join(ROOT, ACCOUNT.outDir);

module.exports = {
  ROOT,
  ACCOUNT,
  ACCOUNT_NAME: ACCOUNT.name,
  FINDER_ID: ACCOUNT.finderId || '',
  PORT: ACCOUNT.port,
  PROFILE,
  OUT,
  CDP: `http://127.0.0.1:${ACCOUNT.port}`,
  CHROME:
    process.env.CHROME_BIN ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  // 发布页：外层是壳，真表单在同域 iframe 里
  POST_URL: 'https://channels.weixin.qq.com/platform/post/create',
  FORM_FRAME_RE: /channels\.weixin\.qq\.com\/micro\/content\/post\/create/,
  HOME_URL: 'https://channels.weixin.qq.com/platform',
};
