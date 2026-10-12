/**
 * 多账号注册表 —— 一个抖音号 = 一个 Chrome 实例
 *
 * 为什么必须一实例一号（2026-10-08 实测核实）：
 *   creator.douyin.com 是同域，cookie 只能存一套 → 同一个 profile 里切号会串登录态
 *   （症状是"刚登录 A，B 页面变成 A 的数据"）。所以「多号」= 多个 Chrome 实例，
 *   各占一个 --remote-debugging-port + 一个 --user-data-dir，绝不共实例。
 *
 * 账号身份 = { port, profileDir, outDir } 三元组，登记在 accounts.json。
 * 所有脚本经 lib/config.cjs 自动拿到"本次操作的账号"，不用各自解析参数。
 *
 * 用法：命令行加 --account "<账号名>"（抖音号 / uid / 端口号 也能匹配）。
 *      发布类脚本（publish.cjs / do_publish.cjs）**必须显式给**，不给就列出账号并退出 —— 绝不猜。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'accounts.json');

let _doc = null;
let _picked = null;

function doc() {
  if (_doc) return _doc;
  if (!fs.existsSync(FILE)) {
    console.error('ACCOUNTS_FILE_MISSING ' + FILE);
    process.exit(2);
  }
  try {
    _doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    console.error('ACCOUNTS_FILE_BAD_JSON ' + e.message);
    process.exit(2);
  }
  if (!Array.isArray(_doc.accounts) || !_doc.accounts.length) {
    console.error('ACCOUNTS_EMPTY 请在 accounts.json 里登记至少一个账号');
    process.exit(2);
  }
  check(_doc.accounts);
  return _doc;
}

/**
 * ⚠️ 端口 / profile 目录 撞车 = 两个号互相串登录态，且症状极隐蔽
 *    （脚本不报错，只是"发到了另一个号上"）。所以在读配置时就拦死。
 */
function check(list) {
  const ports = new Map();
  const dirs = new Map();
  for (const a of list) {
    if (!a.name) { console.error('ACCOUNT_NO_NAME', JSON.stringify(a)); process.exit(2); }
    if (!a.port) { console.error('ACCOUNT_NO_PORT', a.name); process.exit(2); }
    if (!a.profileDir) { console.error('ACCOUNT_NO_PROFILE_DIR', a.name); process.exit(2); }
    if (ports.has(a.port)) { console.error('ACCOUNT_PORT_DUPLICATE', `${a.port}: ${ports.get(a.port)} vs ${a.name}`); process.exit(2); }
    if (dirs.has(a.profileDir)) { console.error('ACCOUNT_PROFILE_DUPLICATE', `${a.profileDir}: ${dirs.get(a.profileDir)} vs ${a.name}`); process.exit(2); }
    ports.set(a.port, a.name);
    dirs.set(a.profileDir, a.name);
  }
}

function all() { return doc().accounts; }

function defaultAccount() {
  const d = doc().default;
  return all().find((a) => a.name === d) || all()[0];
}

/** 取 --account 的值；写了 flag 但没跟值 → 返回 true（当"缺失"处理） */
function accountArg() {
  const i = process.argv.indexOf('--account');
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

/** 按 名称 / 抖音号 / uid / 端口 匹配（都能用，方便记不住名字时用数字） */
function resolve(key) {
  if (!key || key === true) return null;
  const k = String(key).trim();
  return all().find((a) =>
    a.name === k || String(a.douyinId) === k || String(a.uid) === k || String(a.port) === k
  ) || null;
}

function table() {
  return all().map((a) =>
    `  ${a.name}  抖音号 ${a.douyinId || '未登记'}  uid ${a.uid || '未登记'}  端口 ${a.port}  登录态 ${a.profileDir}/  截图 ${a.outDir}/`
  ).join('\n');
}

/**
 * 本次操作选中的账号。
 * required=true（发布类脚本）：没给 --account 直接退出，绝不替你猜。
 * ⚠️ 即使已经选过也要重新校验 required —— 否则 config.cjs 先选了默认值，
 *    后面 requireExplicit() 会拿到默认值然后"静默通过"，门控就是假的。
 */
function pick(required) {
  const key = accountArg();
  if (!key && required) {
    console.error('ACCOUNT_REQUIRED 发布类脚本必须显式指定账号，不会替你猜。\n'
      + '  用法：加  --account "<账号名>"\n'
      + '  已登记账号：\n' + table());
    process.exit(2);
  }
  if (_picked) return _picked;
  if (key) {
    const a = resolve(key);
    if (!a) {
      console.error(`ACCOUNT_NOT_FOUND "${key}"\n已登记账号：\n${table()}`);
      process.exit(2);
    }
    _picked = a;
    return a;
  }
  _picked = defaultAccount();
  return _picked;
}

/** 发布 / 改发布设置类脚本第一行调用 */
function requireExplicit() { return pick(true); }

function paths(a) {
  const acct = a || pick();
  return {
    profile: path.join(ROOT, acct.profileDir),
    out: path.join(ROOT, acct.outDir),
    cdp: `http://127.0.0.1:${acct.port}`,
  };
}

/** 把线上查到的身份回填进 accounts.json（只改本地登记表，不动账号） */
function bindIdentity(account, id) {
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const target = (raw.accounts || []).find((a) => a.name === account.name);
  if (!target) return false;
  let changed = false;
  if (id.uid && target.uid !== String(id.uid)) { target.uid = String(id.uid); changed = true; }
  if (id.douyinId && target.douyinId !== String(id.douyinId)) { target.douyinId = String(id.douyinId); changed = true; }
  if (!changed) return false;
  fs.writeFileSync(FILE, JSON.stringify(raw, null, 2) + '\n');
  return true;
}

/**
 * 醒目横幅 —— 发布前给人看的最后一眼。
 * 参数能写错、端口能配错，但这一行是照着 accounts.json 打出来的，看它比看命令可靠。
 */
function banner(a, action) {
  const line = '─'.repeat(52);
  return [
    '',
    line,
    `  ${action}：${a.name}`,
    `  抖音号 ${a.douyinId || '未登记'}   uid ${a.uid || '未登记'}   端口 ${a.port}`,
    line,
    '',
  ].join('\n');
}

module.exports = {
  ROOT, FILE,
  all, defaultAccount, resolve, pick, requireExplicit, paths, table, accountArg, bindIdentity, banner,
};
