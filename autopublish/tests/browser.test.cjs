const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { headlessMode, inspectBrowser } = require('../browser.cjs');
const { getJSON, connectSocket } = require('../cdp.cjs');
const { connect, createTab, closeTab, resetTab, evalMain } = require('../../channels-autopublish/lib/rawcdp.cjs');
const { setSchedule } = require('../../channels-autopublish/lib/schedule.cjs');
const { readForm } = require('../../channels-autopublish/lib/form.cjs');
const { readPosts } = require('../../channels-autopublish/lib/list.cjs');
const { setCover, readCoverSize } = require('../../channels-autopublish/lib/cover.cjs');
const { clearLocation } = require('../../channels-autopublish/lib/location.cjs');
const { readPublishForm } = require('../../douyin-autopublish/lib/publish_guard.cjs');
const { injectTags } = require('../../douyin-autopublish/lib/tags.cjs');

test('日常默认无头，显式模式覆盖继承的环境变量', () => {
  assert.equal(headlessMode([], {}), true);
  assert.equal(headlessMode([], { HEADLESS: '0' }), false);
  assert.equal(headlessMode(['--headless'], { HEADLESS: '0' }), true);
  assert.equal(headlessMode(['--headed'], {}), false);
  assert.throws(() => headlessMode(['--headless', '--headed'], {}), /BROWSER_MODE_CONFLICT/);
});

test('后台浏览器复用、焦点模拟、页面隔离与重启', {
  skip: !process.env.CHROME_BIN, timeout: 120000,
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autopublish-browser-'));
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const config = {
    CHROME: process.env.CHROME_BIN, PROFILE: path.join(root, 'profile'), OUT: path.join(root, 'out'),
    PORT: port, CDP: `http://127.0.0.1:${port}`, ACCOUNT_NAME: '示例',
  };
  const children = [];
  const start = (args, override = {}) => {
    const runner = 'require(' + JSON.stringify(path.resolve(__dirname, '../browser.cjs'))
      + ').serveBrowser(' + JSON.stringify({ ...config, ...override }) + ').catch(e=>{console.error(e.message);process.exit(1)})';
    const child = spawn(process.execPath, ['-e', runner, '--', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    return { child, output: () => output };
  };
  const waitFor = async (predicate, log) => {
    const until = Date.now() + 20000;
    while (!(await predicate())) {
      if (Date.now() > until) throw new Error('WAIT_TIMEOUT ' + log());
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await once(child, 'exit');
      }
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const first = start(['--headless']);
  await waitFor(() => first.output().includes('BROWSER_UP') || first.child.exitCode !== null, first.output);
  assert.match(first.output(), /BROWSER_UP/);
  assert.equal((await inspectBrowser(config.CDP)).headless, true);

  const reuse = start(['--headless']);
  const [reuseCode] = await once(reuse.child, 'exit');
  assert.equal(reuseCode, 0, reuse.output());
  assert.match(reuse.output(), /ALREADY_UP.*HEADLESS true/);
  const mismatch = start(['--headed']);
  const [mismatchCode] = await once(mismatch.child, 'exit');
  assert.equal(mismatchCode, 1);
  assert.match(mismatch.output(), /BROWSER_MODE_MISMATCH/);
  const wrongProfile = start(['--headless', '--restart'], { PROFILE: path.join(root, 'other-profile') });
  const [wrongProfileCode] = await once(wrongProfile.child, 'exit');
  assert.equal(wrongProfileCode, 1);
  assert.match(wrongProfile.output(), /BROWSER_PROFILE_MISMATCH/);
  assert.equal((await inspectBrowser(config.CDP)).headless, true);

  const original = (await getJSON(config.CDP + '/json/list')).find((page) => page.type === 'page');
  const originalCDP = await connect(port, undefined, original.id);
  await originalCDP.send('Page.navigate', { url: 'data:text/html,<input value="pending">' });
  originalCDP.close();
  const tab = await createTab(port);
  const cdp = await connect(port, undefined, tab.id);
  try {
    assert.equal(await evalMain(cdp, 'document.hasFocus()'), true);
    assert.equal(await evalMain(cdp, 'document.visibilityState'), 'visible');
    assert.equal(await evalMain(cdp, 'new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))'), true);
    await assert.rejects(cdp.send('Runtime.evaluate', { expression: 'new Promise(()=>{})', awaitPromise: true }, 50), /CDP_TIMEOUT/);
    assert.equal(await evalMain(cdp, '2+2'), 4);
  } finally { cdp.close(); }
  await closeTab(port, tab.id);
  assert.ok((await getJSON(config.CDP + '/json/list')).some((page) => page.id === original.id));

  const before = await getJSON(config.CDP + '/json/list');
  await assert.rejects(connect(port, 'post/create'), /PAGE_NOT_FOUND/);
  assert.equal((await getJSON(config.CDP + '/json/list')).length, before.length);
  await createTab(port);
  const reset = await resetTab(port);
  const after = await getJSON(config.CDP + '/json/list');
  assert.ok(after.some((page) => page.id === original.id));
  assert.ok(after.some((page) => page.id === reset.targetId));
  assert.equal(reset.closed, 1);

  const version = await getJSON(config.CDP + '/json/version');
  const browserCDP = await connectSocket(version.webSocketDebuggerUrl);
  const windows = [];
  for (const page of after.filter((page) => page.type === 'page')) {
    windows.push((await browserCDP.send('Browser.getWindowForTarget', { targetId: page.id })).windowId);
  }
  browserCDP.close();
  assert.equal(new Set(windows).size, 1);

  const fixture = await fs.readFile(path.join(__dirname, 'fixtures/schedule.html'), 'utf8');
  const listFixture = '<h1>视频管理 视频 (3)</h1>'
    + '<div class="post-feed-item"><div class="post-title">第一条示例</div><div class="effective-time">将于2026年10月18日 21:30发表</div></div>'
    + '<div class="post-feed-item"><div class="post-title">第二条示例</div><div class="effective-time">将于2026年10月17日 21:30发表</div></div>'
    + '<div class="post-feed-item"><div class="post-title">第三条示例</div><div>2026年10月13日 12:30</div><span>118</span></div>'
    + '<footer>页脚不能成为作品描述</footer>';
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(request.url.startsWith('/micro/content/post/list') ? listFixture
      : request.url === '/list' ? '<iframe src="/micro/content/post/list" style="width:900px;height:700px;border:0"></iframe>'
      : request.url.startsWith('/micro/') ? fixture : '<iframe src="/micro/content/post/create?hidden" style="display:none"></iframe><iframe src="/micro/content/post/create" style="width:900px;height:700px;border:0"></iframe>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const formCDP = await connect(port, undefined, reset.targetId);
  try {
    await formCDP.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/platform/post/create` });
    await waitFor(() => evalMain(formCDP, '!!document.querySelectorAll("iframe")[1]?.contentDocument?.querySelector(".date")'), () => '测试表单未加载');
    assert.deepEqual(await setSchedule(formCDP, '2026-11-19 21:30'), {
      ok: true, value: '2026-11-19 21:30', wanted: '2026-11-19 21:30',
    });
    await evalMain(formCDP, 'document.querySelectorAll("iframe")[1].contentWindow.rejectMinute = true');
    const failed = await setSchedule(formCDP, '2026-11-19 21:00');
    assert.equal(failed.ok, false);
    assert.equal(failed.value, '2026-11-19 21:30');
    assert.equal((await readForm(formCDP)).desc, '示例描述');
    const initialCover = await readCoverSize(formCDP);
    assert.equal(initialCover.coverWidth, 108);
    assert.equal(initialCover.coverHeight, 144);
    assert.equal((await readForm(formCDP)).coverWidth, 108);

    // 模拟沙箱 iframe 隐藏、页面 DOM 挂到主页面的微应用，检查坐标没有叠加偏移。
    await evalMain(formCDP, `(() => {
      const frame = document.querySelectorAll('iframe')[1];
      const d = frame.contentDocument;
      const host = document.createElement('wujie-app');
      host.style.cssText = 'display:block;width:900px;margin-left:120px;margin-top:80px';
      document.body.appendChild(host);
      const shadowRoot = host.attachShadow({ mode: 'open' });
      for (const style of d.head.querySelectorAll('style')) shadowRoot.appendChild(style.cloneNode(true));
      const body = d.body;
      shadowRoot.appendChild(body);
      Object.defineProperty(d, 'body', { get: () => body });
      d.querySelector = shadowRoot.querySelector.bind(shadowRoot);
      d.querySelectorAll = shadowRoot.querySelectorAll.bind(shadowRoot);
      frame.contentWindow.__WUJIE = { shadowRoot };
      frame.contentWindow.rejectMinute = false;
      frame.style.display = 'none';
    })()`);
    assert.deepEqual(await setSchedule(formCDP, '2026-11-19 21:00'), {
      ok: true, value: '2026-11-19 21:00', wanted: '2026-11-19 21:00',
    });
    assert.equal((await readForm(formCDP)).schedule, '2026-11-19 21:00');
    const png = await evalMain(formCDP, `(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 108; canvas.height = 144;
      const context = canvas.getContext('2d');
      context.fillStyle = 'green'; context.fillRect(0, 0, 108, 144);
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    const imagePath = path.join(root, 'cover.png');
    await fs.writeFile(imagePath, Buffer.from(png, 'base64'));
    const applied = await setCover(formCDP, imagePath);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.notEqual(applied.coverSrc, initialCover.coverSrc);
    assert.equal((await readForm(formCDP)).coverHeight, 144);
    assert.equal((await clearLocation(formCDP)).ok, true);
    assert.equal((await clearLocation(formCDP)).already, true);
    assert.equal((await readForm(formCDP)).location, '不显示位置');
    await formCDP.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/list` });
    await waitFor(async () => (await readPosts(formCDP)).ready, () => '测试列表未加载');
    assert.deepEqual(await readPosts(formCDP), {
      ready: true, total: '3', items: [
        { desc: '第一条示例', when: '将于2026年10月18日 21:30发表', nums: [] },
        { desc: '第二条示例', when: '将于2026年10月17日 21:30发表', nums: [] },
        { desc: '第三条示例', when: '2026年10月13日 12:30', nums: ['118'] },
      ],
    });
    await evalMain(formCDP, `(() => {
      document.body.innerHTML = '<input placeholder="作品标题" value="金句｜《示例》">'
        + '<div contenteditable="true" class="editor-comp-publish">完整正文。 <span data-mention="#">#示例话题</span></div>'
        + '<label>定时发布<input type="radio" checked name="publish"></label><label>立即发布<input type="radio" name="publish"></label>'
        + '<input placeholder="日期时间" value="2026-10-18 12:30">'
        + '<section><span>自主声明</span><span class="selectText">内容由AI生成</span></section>';
    })()`);
    const douyin = await readPublishForm({ evaluate: (fn) => evalMain(formCDP, '(' + fn.toString() + ')()') });
    assert.equal(douyin.title, '金句｜《示例》');
    assert.equal(douyin.bodyText, '完整正文。');
    assert.deepEqual(douyin.tags, ['示例话题']);
    assert.equal(douyin.tagLinks, 1);
    assert.equal(douyin.aiDeclare, '内容由AI生成');
    assert.equal(douyin.scheduleRadio, true);
    assert.equal(douyin.immediateRadio, false);
    assert.equal(douyin.scheduleValue, '2026-10-18 12:30');
    await evalMain(formCDP, `(() => {
      document.body.innerHTML = '<div contenteditable="true" class="editor-comp-publish"></div>'
        + '<div class="tag-hash" id="temporary">#示例话题<br>临时候选</div>'
        + '<div class="tag-hash" id="existing">#示例话题<br>已有话题</div>';
      for (const [id, cid] of [['temporary', '0'], ['existing', '123']]) {
        const element = document.getElementById(id);
        element.__reactFiberTest = { memoizedProps: { data: { type: 'hash', name: '示例话题', cid } } };
        element.onclick = () => {
          window.pickedTopic = cid;
          document.querySelector('.editor-comp-publish').innerHTML = '<div data-mention="#"><span>#示例话题</span></div>';
        };
      }
    })()`);
    const topicPage = {
      evaluate: (fn, argument) => evalMain(formCDP, '(' + fn.toString() + ')(' + (argument === undefined ? '' : JSON.stringify(argument)) + ')'),
      keyboard: { type: (text) => formCDP.send('Input.insertText', { text }) },
    };
    const injected = await injectTags(topicPage, ['示例话题']);
    assert.equal(injected.linked['示例话题'], true);
    assert.equal(await evalMain(formCDP, 'window.pickedTopic'), '123');
  } finally { formCDP.close(); }

  const restart = start(['--headless', '--restart']);
  await waitFor(() => restart.output().includes('BROWSER_UP') || restart.child.exitCode !== null, restart.output);
  assert.match(restart.output(), /BROWSER_UP/);
  assert.equal((await inspectBrowser(config.CDP)).headless, true);
});
