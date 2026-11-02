import puppeteer from 'puppeteer-core';
import { readFileSync } from 'fs';
const cfg = JSON.parse(readFileSync('./accounts.json','utf8'));
console.log('accounts:', JSON.stringify(cfg).slice(0,300));
const CDP='http://127.0.0.1:9222';
const b = await puppeteer.connect({browserURL: CDP, defaultViewport:{width:1440,height:900}, protocolTimeout:120000});
try {
  const page = await b.newPage();
  console.log('newPage ok');
  await page.goto('https://www.douyin.com', {waitUntil:'domcontentloaded', timeout:45000});
  console.log('goto ok, url=', page.url());
  const cs = await page.cookies('https://www.douyin.com');
  const names = cs.map(c=>c.name);
  console.log('cookies:', cs.length, 'sessionid:', names.includes('sessionid'), 'ss:', names.includes('sessionid_ss'), 'sid_tt:', names.includes('sid_tt'));
} catch(e){ console.log('ERR', e.message); }
await b.disconnect();
