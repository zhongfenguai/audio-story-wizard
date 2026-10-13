/** 只回读并校验视频号表单，不点发表，也不修改准备记录。 */
const fs = require('node:fs');
const path = require('node:path');
const { PORT, OUT, ACCOUNT_NAME } = require('./lib/config.cjs');
const { connect, shot } = require('./lib/rawcdp.cjs');
const { readForm, formErrors } = require('./lib/form.cjs');
const { resolveChannelsSpec } = require('../autopublish/copy.cjs');

const index = process.argv.indexOf('--spec');
const specPath = index >= 0 ? process.argv[index + 1] : null;
if (!specPath || specPath.startsWith('--')) {
  console.error('SPEC_REQUIRED 用法：node verify_form.cjs --spec spec/epXXX.json [--account <账号>]');
  process.exit(2);
}
const spec = resolveChannelsSpec(JSON.parse(fs.readFileSync(path.resolve(specPath), 'utf8')));

(async () => {
  const cdp = await connect(PORT, 'post/create');
  try {
    const form = await readForm(cdp);
    const errors = formErrors(form, spec, { requireNoLocation: true });
    const result = { account: ACCOUNT_NAME, at: new Date().toISOString(), result: errors.length ? 'FAILED' : 'OK', errors, form };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'verify_form.json'), JSON.stringify(result, null, 2));
    await shot(cdp, path.join(OUT, 'verify_form.jpg'));
    console.log('READBACK', JSON.stringify(form));
    console.log(errors.length ? 'VERIFY_FAILED ' + errors.join(',') : 'VERIFY_OK');
    process.exitCode = errors.length ? 2 : 0;
  } finally { cdp.close(); }
})().catch((error) => { console.error('VERIFY_FAILED', error.message); process.exitCode = 1; });
