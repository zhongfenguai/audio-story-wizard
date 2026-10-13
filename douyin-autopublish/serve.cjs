/** 按账号常驻抖音浏览器；--headed 用于扫码，--headless --restart 切回后台。 */
const { serveBrowser } = require('../autopublish/browser.cjs');
serveBrowser(require('./lib/config.cjs')).catch((error) => {
  console.error('SERVE_FAILED', error.message);
  process.exit(1);
});
