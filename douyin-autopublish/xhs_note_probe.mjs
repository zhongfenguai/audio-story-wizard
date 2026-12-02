import puppeteer from 'puppeteer-core';
const note = process.argv[2];
if (!note) { console.error('usage: node xhs_note_probe.mjs <xhs_note_id>'); process.exit(2); }
const browser = await puppeteer.launch({headless:'new', executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir:'/tmp/xhs-headless-profile', args:['--no-sandbox','--disable-blink-features=AutomationControlled','--lang=zh-CN'], defaultViewport:{width:1200,height:1000}});
const page = await browser.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
await page.goto('https://www.xiaohongshu.com/explore/'+note, {waitUntil:'domcontentloaded',timeout:60000}).catch(e=>console.log('goto',e.message));
await new Promise(r=>setTimeout(r,7000));
const info = await page.evaluate(()=>({url:location.href,title:document.title,body:(document.body.innerText||'').slice(0,2500),videos:[...document.querySelectorAll('video')].map(v=>({src:v.currentSrc||v.src,dur:v.duration,w:v.videoWidth,h:v.videoHeight})),links:[...document.querySelectorAll('a[href*="/user/profile/"]')].slice(0,10).map(a=>a.href)}));
console.log(JSON.stringify(info,null,1));
await page.screenshot({path:'/tmp/xhs-note.png',fullPage:false});
await browser.close();
