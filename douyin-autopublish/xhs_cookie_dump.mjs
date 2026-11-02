import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({headless:'new', executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir:'/tmp/chrome-main', args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=zh-CN'], defaultViewport:{width:1200,height:900}});
const page = await browser.newPage();
await page.goto('https://www.xiaohongshu.com/', {waitUntil:'domcontentloaded',timeout:60000}).catch(e=>console.log('goto',e.message));
await new Promise(r=>setTimeout(r,4000));
const cookies = await page.cookies('https://www.xiaohongshu.com');
console.log(cookies.map(c=>`${c.name}=${c.value.slice(0,30)}... len=${c.value.length}`).join('\n'));
console.log('LS', await page.evaluate(()=>JSON.stringify(Object.keys(localStorage))));
await browser.close();
