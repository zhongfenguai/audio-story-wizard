/**
 * 只读：裸 CDP 读视频号作品列表（puppeteer 的 Network.enable 在发布页会卡死，列表回读一律走这里）。
 *   node read_list.cjs [--json]
 */
const { connect, navigate, createTab, closeTab, getJSON, sleep } = require('./lib/rawcdp.cjs');
const { readPosts } = require('./lib/list.cjs');
const { PORT, OUT } = require('./lib/config.cjs');
const fs = require('fs');
const path = require('path');

const LIST_URL = 'https://channels.weixin.qq.com/platform/post/list';

(async () => {
  const tab = await createTab(PORT);
  let cdp;
  try {
    // 查询使用独立后台页，避免销毁当前待发布表单。
    cdp = await connect(PORT, undefined, tab.id);
    await navigate(cdp, LIST_URL);
    let snapshot;
    for (let i = 0; i < 30; i++) {
      snapshot = await readPosts(cdp);
      if (snapshot.ready) break;
      await sleep(1500);
    }
    if (!snapshot?.ready) throw new Error('LIST_TIMEOUT 列表未加载，不能视为空列表');
    if (snapshot.items.some(item => !item.desc)) throw new Error('LIST_STRUCTURE_CHANGED 作品行缺少描述');
    const { total: title, items } = snapshot;
    const out = { at: new Date().toISOString(), total: title, items };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'list_status.json'), JSON.stringify(out, null, 2));
    if (process.argv.includes('--json')) { console.log(JSON.stringify(out, null, 2)); }
    else {
      console.log('视频总数', title, '| 条目', items.length);
      for (const it of items) console.log(String(it.when).padEnd(28), '|', (it.nums.join('/') || '-').padEnd(14), '|', (it.desc || '').slice(0, 26));
    }
  } finally {
    if (cdp) cdp.close();
    // 唯一页面关闭会退出浏览器，留一个后台空白页供后续命令复用。
    const pages = (await getJSON(`http://127.0.0.1:${PORT}/json/list`)).filter((page) => page.type === 'page');
    if (pages.length === 1 && pages[0].id === tab.id) await createTab(PORT);
    await closeTab(PORT, tab.id);
  }
})().catch((e) => { console.error('READ_FAILED', e.message); process.exit(1); });
