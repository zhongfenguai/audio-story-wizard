import puppeteer from 'puppeteer-core';
import fs from 'fs';
const kw = process.argv[2] || '大麦哥';
const b = await puppeteer.connect({browserURL:'http://127.0.0.1:9222', protocolTimeout:120000});
const page = await b.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
const caught=[];
page.on('response', async (res)=>{
  const u=res.url();
  if(/general\/search\/single|search\/single/.test(u)){
    try{const t=await res.text(); caught.push({u:u.slice(0,120), len:t.length, head:t.slice(0,160)});}catch(e){}
  }
});
const url = `https://www.douyin.com/search/${encodeURIComponent(kw)}?type=general`;
await page.goto(url, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>console.log('goto',e.message));
await new Promise(r=>setTimeout(r,9000));
const body = await page.evaluate(()=>(document.body.innerText||'').slice(0,1500));
await page.screenshot({path:'/tmp/dysearch.png', fullPage:false}).catch(e=>console.log('shot',e.message));
console.log('BODY>>>', JSON.stringify(body));
console.log('CAUGHT>>>', JSON.stringify(caught,null,1));
await page.close(); await b.disconnect();
