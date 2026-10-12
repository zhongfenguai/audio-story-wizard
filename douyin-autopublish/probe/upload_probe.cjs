/**
 * 抖音创作者平台上传页结构探测
 * 目的：验证「能不能走通」的第一个技术关卡 —— 页面可达性 + 文件上传入口是否存在
 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = process.env.CHROME_BIN;
const OUT = path.join(__dirname, '..', 'out');
fs.mkdirSync(OUT, { recursive: true });

const TARGET = process.argv[2] || 'https://creator.douyin.com/creator-micro/content/upload';
const HEADLESS = process.argv[3] !== 'headed';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: HEADLESS ? 'shell' : false,
    args: [
      '--no-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1440,900',
    ],
    defaultViewport: { width: 1440, height: 900 },
  });

  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  const report = { target: TARGET, steps: [] };
  const log = (k, v) => { report.steps.push({ [k]: v }); console.log(`[${k}]`, JSON.stringify(v)); };

  try {
    const resp = await page.goto(TARGET, { waitUntil: 'networkidle2', timeout: 45000 });
    log('http_status', resp && resp.status());
    log('final_url', page.url());
    log('title', await page.title());

    await new Promise((r) => setTimeout(r, 3000));

    // 是否被踢到登录页
    const url = page.url();
    log('is_login_redirect', /login|passport/i.test(url));

    // 页面可见文本片段
    const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 600));
    log('visible_text', bodyText);

    // 关键：是否存在文件上传 input
    const inputs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('input')).map((el) => ({
        type: el.type, accept: el.accept, name: el.name, cls: el.className,
        hidden: el.offsetParent === null,
      }))
    );
    log('inputs', inputs);

    const fileInputs = inputs.filter((i) => i.type === 'file');
    log('file_input_count', fileInputs.length);

    // 关键按钮文案
    const buttons = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button, [role=button], div[class*=btn], div[class*=Btn]'))
        .map((el) => (el.innerText || '').trim())
        .filter((t) => t && t.length < 20)
        .slice(0, 40)
    );
    log('buttons', [...new Set(buttons)]);

    // 页面主要 class 命名空间（判断技术栈）
    const classes = await page.evaluate(() =>
      [...new Set(Array.from(document.querySelectorAll('[class]'))
        .flatMap((el) => String(el.className).split(/\s+/))
        .filter((c) => c && c.length > 3))].slice(0, 50)
    );
    log('sample_classes', classes);

    const shot = path.join(OUT, 'creator_upload_probe.png');
    await page.screenshot({ path: shot, fullPage: false });
    log('screenshot', shot);
  } catch (e) {
    log('error', String(e && e.message));
  }

  fs.writeFileSync(path.join(OUT, 'probe_report.json'), JSON.stringify(report, null, 2));
  await browser.close();
})();
