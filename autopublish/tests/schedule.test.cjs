const test = require('node:test');
const assert = require('node:assert/strict');
const { scheduleParts } = require('../../channels-autopublish/lib/schedule.cjs');

test('定时输入必须是完整日期，闰日和时分范围按日历校验', () => {
  assert.deepEqual(scheduleParts('2028-02-29 21:30'), { year: 2028, month: 2, day: 29, hour: '21', minute: '30' });
  for (const when of ['2026-02-29 21:30', '2026-13-01 12:00', '2026-10-00 12:00', '2026-10-13 24:00', '2026-10-13 12:60']) {
    assert.throws(() => scheduleParts(when), /SCHEDULE_INVALID/);
  }
  for (const when of ['', '2026-10-13', '2026-10-13 9:00', null]) {
    assert.throws(() => scheduleParts(when), /SCHEDULE_FORMAT/);
  }
});
