import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({headless:'new', executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir:'/tmp/xhs-copy', args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=zh-CN'], defaultViewport:{width:1200,height:900}});
const page = await browser.newPage();
await page.goto('https://www.xiaohongshu.com/', {waitUntil:'domcontentloaded',timeout:60000}).catch(e=>console.log('goto',e.message));
await new Promise(r=>setTimeout(r,3000));
console.log(JSON.stringify(await page.cookies('https://www.xiaohongshu.com'),null,1));
await browser.close();
