import puppeteer from 'puppeteer-core';
const keyword = process.argv[2];
if (!keyword) { console.error('usage: node xhs_search2.mjs <keyword>'); process.exit(2); }
const browser = await puppeteer.launch({headless:'new', executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir:'/tmp/xhs-copy', args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=zh-CN'], defaultViewport:{width:1440,height:1000}});
const page = await browser.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
await page.goto('https://www.xiaohongshu.com/', {waitUntil:'domcontentloaded',timeout:60000}).catch(e=>console.log('goto1',e.message));
await new Promise(r=>setTimeout(r,3000));
console.log('HOME cookies', (await page.cookies()).find(c=>c.name==='web_session'));
console.log('HOME body', (await page.evaluate(()=>document.body.innerText)).slice(0,300));
await page.goto(`https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword)}&type=51`, {waitUntil:'domcontentloaded',timeout:60000}).catch(e=>console.log('goto2',e.message));
await new Promise(r=>setTimeout(r,10000));
const info = await page.evaluate(()=>({url:location.href,title:document.title,body:(document.body.innerText||'').slice(0,2000),html:document.documentElement.innerHTML.slice(0,500),links:[...document.querySelectorAll('a')].slice(0,50).map(a=>({t:(a.innerText||'').trim().slice(0,60),h:a.href})).filter(x=>x.h.includes('xiaohongshu'))}));
console.log(JSON.stringify(info,null,1));
await page.screenshot({path:'/tmp/xhs-search2.png',fullPage:false});
await browser.close();
