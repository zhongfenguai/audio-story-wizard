const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('小红书页面：目录、标签、清空、粘贴与复制失败', { skip: !process.env.GLM_BROWSER_TEST, timeout: 60000 }, async (t) => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLM_BROWSER_BIN, timeout: 15000,
    args: ['--disable-gpu', '--disable-software-rasterizer'] });
  t.diagnostic('浏览器已启动');
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10000);
    t.diagnostic('页面已创建');
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.dismiss());
    const workspace = path.resolve(__dirname, '../..');
    await page.goto(pathToFileURL(path.join(workspace, '小红书同步发布器.html')).href);
    const catalog = await page.evaluate(() => Object.keys(DATA));
    assert.ok(catalog.length > 0);
    assert.equal(await page.locator('#ep option').count(), catalog.length + 1);
    assert.equal(await page.evaluate(() => buildTags({ label: '好书分享 治愈,情感共鸣' })), '#好书分享 #治愈 #情感共鸣');

    const withVideo = await page.evaluate(() => Object.keys(DATA).find((key) => DATA[key].video));
    assert.ok(withVideo);
    await page.selectOption('#ep', withVideo);
    assert.ok(await page.inputValue('#f-video'));
    await page.locator('#paste').fill('## 发布信息\n- 标题:新文稿\n- 标签:好书分享 治愈\n- 主题句:新正文');
    await page.getByRole('button', { name: '解析粘贴', exact: true }).click();
    assert.equal(await page.inputValue('#f-title'), '新文稿');
    assert.equal(await page.inputValue('#f-body'), '新正文');
    assert.equal(await page.inputValue('#ep'), '');
    assert.ok(await page.locator('#copy-video').isDisabled());
    assert.ok(await page.locator('#video-link').isHidden());
    await page.selectOption('#ep', withVideo);
    await page.getByRole('button', { name: '清空', exact: true }).click();
    assert.ok(await page.locator('#copy-folder').isDisabled());
    assert.equal(await page.inputValue('#f-title'), '');

    assert.equal(await page.evaluate(() => {
      document.execCommand = () => false;
      let succeeded = false;
      fallback('内容', () => { succeeded = true; });
      return succeeded;
    }), false);

    await page.selectOption('#ep', withVideo);
    const output = process.env.GLM_QA_DIR;
    if (output) fs.mkdirSync(output, { recursive: true });
    for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 390, 844]]) {
      await page.setViewportSize({ width, height });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
      if (output) await page.screenshot({ path: path.join(output, `publish-${name}.png`), fullPage: true });
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
