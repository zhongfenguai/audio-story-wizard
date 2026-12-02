import puppeteer from 'puppeteer-core';
const kw = process.argv[2];
if (!kw) { console.error('usage: node dy_headless.mjs <keyword>'); process.exit(2); }
const browser = await puppeteer.launch({headless:'new', executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir:'/tmp/dy-profile', args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=zh-CN'], defaultViewport:{width:1440,height:1000}});
const page = await browser.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
const url = `https://www.douyin.com/search/${encodeURIComponent(kw)}?type=general`;
await page.goto(url, {waitUntil:'domcontentloaded',timeout:60000}).catch(e=>console.log('goto',e.message));
await new Promise(r=>setTimeout(r,8000));
const info = await page.evaluate(()=>({url:location.href,title:document.title,body:(document.body.innerText||'').slice(0,3000),links:[...document.querySelectorAll('a[href*="/video/"],a[href*="/user/"]')].slice(0,40).map(a=>({t:(a.innerText||'').trim().replace(/\s+/g,' ').slice(0,100),h:a.href}))}));
console.log(JSON.stringify(info,null,1));
await page.screenshot({path:'/tmp/dy-search.png',fullPage:false});
await browser.close();
