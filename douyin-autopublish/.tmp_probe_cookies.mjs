import puppeteer from 'puppeteer-core';
const { CDP } = await import('./lib/config.cjs').then(m=>m.default||m).catch(()=>({CDP:'http://127.0.0.1:9222'}));
const b = await puppeteer.connect({browserURL: CDP, protocolTimeout:120000});
const pages = await b.pages();
console.log('pages:', pages.map(p=>p.url()));
let page = pages.find(p=>/douyin\.com/.test(p.url())) || pages[0];
console.log('use page:', page && page.url());
try {
  const cs = await page.cookies('https://www.douyin.com');
  const names = cs.map(c=>c.name);
  console.log('page.cookies count', cs.length, 'has sessionid:', names.includes('sessionid')||names.includes('sessionid_ss'));
  console.log('names sample:', names.filter(n=>/session|sid_tt|passport|uid_tt/.test(n)));
} catch(e){ console.log('page.cookies ERR', e.message); }
try { const cs = await b.cookies('https://www.douyin.com'); console.log('browser.cookies ok', cs.length);} catch(e){ console.log('browser.cookies ERR', e.message); }
await b.disconnect();
