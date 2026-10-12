const path = require('path');
const accounts = require('./accounts.cjs');

const ROOT = path.join(__dirname, '..');

// 本次操作作用于哪个账号 —— 由 --account 决定（见 lib/accounts.cjs），缺省取 accounts.json 的 default。
// 在 require 时解析一次，之后 login / publish / do_publish / create_collection / bench / serve
// 全部通过 PORT / PROFILE / OUT 自动跟随，各自不用改一行。这就是"加号只改一个文件"的机制。
const ACCOUNT = accounts.pick();
const P = accounts.paths(ACCOUNT);

module.exports = {
  ROOT,
  // 账号
  ACCOUNT,
  ACCOUNT_NAME: ACCOUNT.name,
  ACCOUNTS: accounts,
  // 账号隔离的三个值（一个号一套，绝不共用）
  PORT: ACCOUNT.port,
  PROFILE: P.profile,
  OUT: P.out,
  CDP: P.cdp,
  // 浏览器
  CHROME:
    process.env.CHROME_BIN ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  // 创作者平台入口
  CREATOR_HOME: 'https://creator.douyin.com/creator-micro/home',
  UPLOAD_URL: 'https://creator.douyin.com/creator-micro/content/upload',
  LOGIN_URL: 'https://creator.douyin.com/',
  // 登录态 cookie 名（抖音系）
  AUTH_COOKIES: ['sessionid', 'sessionid_ss', 'sid_tt'],
};
