/** 重建当前账号的视频号后台标签页，供批处理复用。 */
const { resetTab } = require('./lib/rawcdp.cjs');
const { PORT } = require('./lib/config.cjs');
resetTab(PORT).then((result) => console.log('RESET', JSON.stringify(result))).catch((error) => {
  console.error('RESET_FAILED', error.message);
  process.exit(1);
});
