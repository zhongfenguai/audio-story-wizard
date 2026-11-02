import puppeteer from 'puppeteer-core';
const kw = process.argv[2] || '大麦哥';
const type = process.argv[3] || 'general';
const b = await puppeteer.connect({browserURL:'http://127.0.0.1:9222', protocolTimeout:120000});
const page = await b.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
const url = `https://www.douyin.com/search/${encodeURIComponent(kw)}?type=${type}`;
await page.goto(url, {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>console.log('goto',e.message));
await new Promise(r=>setTimeout(r,6000));
for (let i=0;i<3;i++){ try{ await page.evaluate(()=>window.scrollBy(0,1600)); }catch(e){} await new Promise(r=>setTimeout(r,1500)); }
const info = await page.evaluate(()=>{
  const txt=(document.body.innerText||'').replace(/\n{2,}/g,'\n').slice(0,3000);
  const vids=[...new Set([...document.querySelectorAll('a[href*="/video/"]')].map(a=>(a.href.match(/\/video\/(\d+)/)||[])[1]).filter(Boolean))];
  const users=[...new Set([...document.querySelectorAll('a[href*="/user/"]')].map(a=>(a.href.match(/\/user\/([^?]+)/)||[])[1]).filter(Boolean))];
  return {url:location.href, title:document.title, vids:vids.slice(0,30), users:users.slice(0,30), txt};
});
console.log(JSON.stringify(info,null,1));
await page.close(); await b.disconnect();
