/**
 * 视频号「去定位」——在已经填好的发布表单上把位置改成「不显示位置」。
 * publish.cjs 现在会自己做这一步。本脚本留给填表中途失败后的补跑。
 *
 *   node nolocation_raw.cjs
 */
const { connect, evalMain, sleep, frameSrc } = require('./lib/rawcdp.cjs');
const { clearLocation } = require('./lib/location.cjs');
const { PORT } = require('./lib/config.cjs');

const FORM = frameSrc('micro/content/post/create');

(async () => {
  const cdp = await connect(PORT, 'post/create');
  await sleep(1200);
  let formOk = false;
  for (let i = 0; i < 20; i++) {
    if (await evalMain(cdp, `(function(){const f=${FORM};return !!(f&&f.contentDocument&&f.contentDocument.querySelector('.mark-tag-select'));})()`).catch(() => false)) {
      formOk = true;
      break;
    }
    await sleep(1500);
  }
  if (!formOk) { console.error('NO_OPEN_FORM 当前标签页上没有发布表单（先跑 publish.cjs）'); process.exit(2); }

  const result = await clearLocation(cdp);
  console.log('去定位', JSON.stringify(result));
  cdp.close();
  if (!result.ok) process.exit(result.reason === 'OPEN_POSITION_FAILED' || result.reason === 'OPTION_NOT_FOUND' ? 3 : 4);
  process.exit(0);
})().catch((e) => { console.error('EX', e.message); process.exit(1); });
