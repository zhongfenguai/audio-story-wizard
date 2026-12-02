import puppeteer from 'puppeteer-core';
const keyword = process.argv[2];
if (!keyword) { console.error('usage: node xhs_probe.mjs <keyword>'); process.exit(2); }
const browser = await puppeteer.launch({
  headless: 'new',
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  userDataDir: '/tmp/xhs-copy',
  args: ['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=zh-CN'],
  defaultViewport: {width:1440,height:1000},
});
const page = await browser.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
await page.goto(`https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword)}&type=51`, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>console.log('goto',e.message));
await new Promise(r=>setTimeout(r,6000));
const info = await page.evaluate(()=>({url:location.href,title:document.title,body:(document.body.innerText||'').slice(0,2000),links:[...document.querySelectorAll('a[href*="/search_result/"],a[href*="/user/profile/"],a[href*="/explore/"]')].slice(0,30).map(a=>({t:(a.innerText||'').trim().slice(0,80),h:a.href}))}));
console.log(JSON.stringify(info,null,1));
await page.screenshot({path:'/tmp/xhs-search.png',fullPage:false});
await browser.close();
