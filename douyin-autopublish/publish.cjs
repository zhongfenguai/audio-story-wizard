/**
 * 抖音自动化发布 —— 阶段1：上传 + 填写元信息，停在「发布就绪」
 *
 * 用法: node publish.cjs <video路径> "<作品描述>" --account "<账号名>"
 *        [--title "作品标题"] [--tags 话题1,话题2] [--collection "合集名"]
 *        [--schedule "YYYY-MM-DD HH:mm"] [--smart-cover]
 *        [--cover 竖版图.jpg] [--cover-h 横版图.jpg]
 *        [--spec spec.json]  ← 与视频号共用 hook/book/body/tags，标题和描述从这里派生
 *        [--no-ai-declare]   ← 需显式指定才跳过（默认**必勾** AI 声明）
 * 话题注入 → lib/tags.cjs;合集/定时/封面 → lib/publish_extras.cjs;
 * AI 声明 → lib/declare.cjs(抖音默认必勾;视频号链路在 channels-autopublish,不带标注,规则分平台)
 *
 * 🔴 多账号（2026-10-08 起）：
 *   --account **必填**（账号名 / 抖音号 / uid / 端口号 都能匹配）。不给就列出已登记账号并退出，
 *   绝不猜 —— 发错号是这套流水线里唯一不可撤销的动作。
 *   账号 → 浏览器实例的映射在 accounts.json；缺省实例要先起：
 *       node serve.cjs --account "<账号名>"
 *   进页面后还会**回读页面上的 uid** 与账号比对（lib/account_guard.cjs），
 *   不符就在注入视频之前中止（exit 10）—— 光靠参数不够，端口配错时参数看着也是对的。
 *   截图落在账号各自的 outDir（<账号>/out），避免两个号互相覆盖 ready_to_publish.png。
 *
 * ⚠️ 标题和描述是页面上的**两个独立字段**(2026-10-08 自查发现:此前只填了描述,标题栏一直空着):
 *    标题 = input[placeholder*="作品标题"],上限 30 字
 *    描述 = div[contenteditable=true].editor-comp-publish,上限 1000 字
 *    两者都挂在左侧「基础信息 → 作品描述」区块下,页面上「0/30」是标题计数、「0 / 1000」是描述计数。
 *    不填标题 = 丢搜索/推荐信号,且「预览封面/标题」是空的。
 *
 * 稳定选择器依据（实测抖音创作者中心 creator.douyin.com）：
 *  - 上传入口: input[type=file][accept*="video"]   （页面上唯一的 file input）
 *  - 作品标题: input[placeholder*="作品标题"]      （semi-input,30 字上限）
 *  - 作品描述: div[contenteditable=true].editor-comp-publish
 *  - 发布按钮: button 且 innerText === '发布'
 * 注意: class 名是 CSS-module 哈希（如 button-dhlUZE），跨版本会变，故一律按
 *      语义属性/文本定位，不依赖哈希 class。
 */
const fs = require('fs');
const path = require('path');
const { connect, getCreatorPage, getAuthCookies } = require('./lib/cdp.cjs');
const { injectTags } = require('./lib/tags.cjs');
const {
  selectCollection, setSchedule, uploadCovers, selectSmartCovers,
  isUploadPage, existingWorkIid,
} = require('./lib/publish_extras.cjs');
const { findPublishButton, dismissPopovers, dismissAssistant, safeScreenshot } = require('./lib/ui.cjs');
const { setAiDeclaration } = require('./lib/declare.cjs');
const { assertAccount } = require('./lib/account_guard.cjs');
const accounts = require('./lib/accounts.cjs');
const { OUT, UPLOAD_URL, ACCOUNT, ACCOUNT_NAME } = require('./lib/config.cjs');
const { materialize, alignmentErrors } = require('../autopublish/copy.cjs');
const { publishErrors, readPublishForm, coverWarnings } = require('./lib/publish_guard.cjs');

// 🔴 发布类脚本：没给 --account 就在读配置阶段停（早于连浏览器）
accounts.requireExplicit();
fs.mkdirSync(OUT, { recursive: true });
console.log(accounts.banner(ACCOUNT, '本次填表的目标账号'));
console.log('OUT', OUT);

// --collection "合集名" / --schedule "2026-10-08 12:30" / --cover 竖版图路径(1080x1356 或等比 3:4)
function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}
const SPEC_PATH = argOf('--spec');
const SPEC = SPEC_PATH ? JSON.parse(fs.readFileSync(path.resolve(SPEC_PATH), 'utf8')) : null;
if (SPEC) {
  const copyErrors = alignmentErrors(SPEC);
  if (copyErrors.length) { console.error('COPY_MISALIGNED', copyErrors.join(',')); process.exit(2); }
}
const BUILT = SPEC ? materialize(SPEC) : null;
if (SPEC && !BUILT) { console.error('SPEC_INCOMPLETE 需要 hook、book、body、tags'); process.exit(2); }
const VIDEO = SPEC ? (BUILT.video ? path.resolve(BUILT.video) : null) : process.argv[2];
// 位置参数 argv[3] 是描述；独立标题由 --title 或 --spec 提供。
const DESC = BUILT ? BUILT.douyin.desc : (process.argv[3] || '');
// --tags 话题1,话题2 —— 2026-10-06 起真实现(此前只在 usage 里、传了被静默丢弃)。
// 注入走 lib/tags.cjs:两字前缀触发联想 → 点全名精确匹配 → 编辑器内校验,失败落纯文本。
const TAGS = BUILT ? BUILT.douyin.tags : (() => {
  const i = process.argv.indexOf('--tags');
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : [];
})();
const COLLECTION = argOf('--collection');
const SCHEDULE = argOf('--schedule') || SPEC?.douyinSchedule || SPEC?.schedule || null;
const SMART_COVER = process.argv.includes('--smart-cover');
const {captureMediaEvidence,assertMediaEvidence}=require('../autopublish/media-evidence.cjs');
const EXPLICIT_COVER = argOf('--cover') || (SPEC?.cover ? path.resolve(SPEC.cover) : null);
const EXPLICIT_COVER_H = argOf('--cover-h') || (SPEC?.coverH ? path.resolve(SPEC.coverH) : null);
// 2026-10 中旬起平台「横封面4:3」槽位不接受独立横图：注入上传后弹窗卡在“处理中”、
// 完成键置灰，整个弹窗锁死挡住发布。--skip-cover-h 只跳过这次上传，素材证据照旧登记。
const SKIP_COVER_H = process.argv.includes('--skip-cover-h');
// 流水线代码/渲染配置版本变化会让历史预览记录「过期」，但素材绑定（封面清单↔母片指纹）仍成立时，
// 用 --accept-stale-preview 显式放行这一项溯源校验，并在证据里记 PREVIEW_BUILD_STALE。
const ACCEPT_STALE_PREVIEW = process.argv.includes('--accept-stale-preview');

/** 从视频所属集目录定位已验收的固定横竖封面。 */
function findFixedCovers(video) {
  if (!video) return null;
  let current = path.dirname(path.resolve(video));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(current, 'episode.yaml'))) {
      const renders = path.join(current, 'renders');
      const vertical = path.join(renders, 'cover_vertical.jpg');
      const horizontal = path.join(renders, 'cover_horizontal.jpg');
      return {
        root: current,
        vertical: fs.existsSync(vertical) ? vertical : null,
        horizontal: fs.existsSync(horizontal) ? horizontal : null,
      };
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

// 平台智能封面必须显式开启；默认优先使用本地固定封面，避免随机结果进入生产。
const fixedCovers = !SMART_COVER ? findFixedCovers(VIDEO) : null;
const COVER = EXPLICIT_COVER || (fixedCovers && fixedCovers.vertical);      // 竖版 3:4
const COVER_H = EXPLICIT_COVER_H || (fixedCovers && fixedCovers.horizontal); // 横版 4:3
const COVER_MODE = SMART_COVER
  ? (EXPLICIT_COVER || EXPLICIT_COVER_H ? 'smart+fixed-explicit' : 'smart')
  : (EXPLICIT_COVER || EXPLICIT_COVER_H ? 'fixed-explicit' : (COVER || COVER_H ? 'fixed-auto' : 'none'));
if (fixedCovers && (fixedCovers.vertical || fixedCovers.horizontal)) {
  console.log('FIXED_COVER_AUTO_DETECTED', JSON.stringify({
    root: fixedCovers.root,
    vertical: COVER,
    horizontal: COVER_H,
  }));
}
const TITLE = BUILT ? BUILT.douyin.title : (argOf('--title') || '');
// AI 声明：**默认勾选**（我们的片 = AI 配音 + AI 书封，属性确定）。
// 2026-10-24 同日二次变更（分平台）：抖音恢复默认必勾；视频号（channels-autopublish）维持不带标注。
// 只有显式 --no-ai-declare 才跳过 —— 默认关就等着漏标，反过来才对。
const AI_DECLARE = process.argv.indexOf('--no-ai-declare') < 0;
let tagLinks = null;   // --tags 的逐条链接校验结果,落进 form_check.json 当证据
let coverApplied = { v: false, h: false };
let collectionOk = null; // --collection 是否真选上(选不上此前只打一行提示,没留痕)
let smartCover = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FILE_SEL = 'input[type=file][accept*="video"]';
const TITLE_SEL = 'input[placeholder*="作品标题"]';
const EDITOR_SEL = 'div[contenteditable=true].editor-comp-publish';
const TITLE_MAX = 30;   // 抖音作品标题上限
const DESC_MAX = 1000;  // 抖音作品描述上限

/**
 * 填「作品标题」(30 字上限的 semi-input)
 * React 受控组件:直接赋 el.value 不会触发 onChange → 必须用真实键盘事件 type() 逐字输入。
 * 返回实际写进去的值(空串 = 失败,调用方要据此告警,别静默继续)。
 */
async function fillTitle(page, text) {
  const el = await page.$(TITLE_SEL);
  if (!el) { console.log('TITLE_INPUT_NOT_FOUND'); return ''; }
  await el.click();
  await sleep(400);
  // 清掉残留(编辑已有作品时框里可能有旧标题)
  const old = await el.evaluate((e) => e.value);
  if (old) {
    // ⚠️ 不能用 click({clickCount:3}) 选全 —— ElementHandle.click 已被换成 DOM click
    //    （见 lib/cdp.cjs），多击语义不生效。改用 evaluate 里 select()，同样不碰坐标。
    await el.evaluate((e) => { e.focus(); e.select(); });
    await page.keyboard.press('Backspace');
    await sleep(200);
  }
  await el.type(text, { delay: 40 });
  await sleep(400);
  const val = await el.evaluate((e) => e.value);
  console.log('TITLE_AFTER', JSON.stringify(val), `len=${val.length}`);
  if (val.length > TITLE_MAX) console.log('TITLE_TOO_LONG', val.length, '>', TITLE_MAX, '(抖音会截断)');
  if (val !== text) console.log('TITLE_MISMATCH', JSON.stringify(text), '->', JSON.stringify(val));
  return val;
}

(async () => {
  const mediaEvidence=await captureMediaEvidence(VIDEO,[COVER,COVER_H],{
    smartCover:SMART_COVER,requiredDirections:['vertical','horizontal'],allowStalePreview:ACCEPT_STALE_PREVIEW,
  });
  if (!VIDEO || !fs.existsSync(VIDEO)) { console.error('VIDEO_NOT_FOUND', VIDEO); process.exit(1); }

  const browser = await connect();
  const auth = await getAuthCookies(browser);
  if (!auth.length) { console.log('NOT_LOGGED_IN'); await browser.disconnect(); process.exit(3); }
  console.log('AUTH_OK', auth.map((c) => c.name).join(','));

  const page = await getCreatorPage(browser);

  // 编辑页有 beforeunload 保护，未保存时离开会弹确认框 -> 自动接受
  page.on('dialog', async (d) => { try { await d.accept(); } catch {} });

  // 🔴 复用的标签页先落 about:blank 再去上传页（2026-10-12 实测）：
  //    页面刚从登录/首页过来时，抖音会把 /content/upload 跳到 /content/manage，
  //    而 manage 页也有一个隐藏 file input —— 注进去等于把视频塞进列表里第一条作品，
  //    随后跳的是**那条已有作品**的编辑页，整轮填表白跑。
  //    顺序不能反：blank 必须在上面的 dialog 监听之后，否则编辑页的 beforeunload 会卡住 CDP。
  if (/creator\.douyin\.com/.test(page.url()) && !isUploadPage(page.url(), UPLOAD_URL)) {
    await page.goto('about:blank').catch(() => {});
    console.log('BLANKED_STALE_PAGE');
  }

  // 容错导航：SPA 中断 / 离开确认都会抛 ERR_ABORTED，重试即可
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await page.goto(UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
      break;
    } catch (e) {
      console.log(`GOTO_RETRY attempt=${attempt} ${e.message}`);
      await sleep(2500);
      if (attempt === 3) throw e;
    }
  }
  await sleep(4000);
  console.log('ON_UPLOAD_PAGE', page.url());
  // 没拿到上传页就停 —— 绝不往别的页面注视频。
  if (!isUploadPage(page.url(), UPLOAD_URL)) {
    console.log('UPLOAD_PAGE_REDIRECT_ABORT 期望 ' + UPLOAD_URL + '，实际 ' + page.url());
    console.log('  → 关掉这个标签页（别关最后一个）或重启实例 node serve.cjs --account "' + ACCOUNT_NAME + '"，再重跑');
    await browser.disconnect();
    process.exit(6);
  }

  // 0) 🔴 账号核对 —— 在把视频注入页面前就拦。
  //    参数说"发到 B"，但端口可能指着 A 的实例；只有页面上的 uid 是硬事实。
  const acct = await assertAccount(page, ACCOUNT);
  if (!acct.ok) {
    console.log('ACCOUNT_GUARD_ABORT 账号不符，已停在注入视频之前（什么都没上传）');
    console.log('  → 想发到「' + ACCOUNT_NAME + '」：node serve.cjs --account "' + ACCOUNT_NAME + '" 起对实例，或 node whoami.cjs 看端口');
    await browser.disconnect();
    process.exit(10);
  }

  // 1) 注入视频文件
  await page.waitForSelector(FILE_SEL, { timeout: 30000 });
  await (await page.$(FILE_SEL)).uploadFile(VIDEO);
  console.log('FILE_INJECTED', path.basename(VIDEO), `${(fs.statSync(VIDEO).size / 1048576).toFixed(2)}MB`);

  // 2) 等编辑页
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    if (/content\/post\/video/.test(page.url())) break;
    await sleep(2000);
  }
  console.log('EDIT_URL', page.url());
  // 进不去编辑页就别往下走:后面所有填表都建立在"已在编辑页"的前提上
  if (!/content\/post\/video/.test(page.url())) {
    console.log('EDIT_PAGE_TIMEOUT_ABORT');
    await browser.disconnect();
    process.exit(8);
  }
  // 🔴 新上传的编辑页不带 iid（实测 `post/video?enter_from=publish_page`）；
  //    带 iid = 这是**已有作品**的编辑页（2026-10-12 从 manage 页注视频跳出来的就是
  //    `post/video?iid=<ep019 的 id>&enter_from=manage`）。在它上面填标题/描述 = 改到别的作品。
  const editIid = existingWorkIid(page.url());
  if (editIid) {
    console.log('EXISTING_WORK_PAGE_ABORT iid=' + editIid + ' —— 这不是新上传的表单，已停在填表之前');
    await browser.disconnect();
    process.exit(5);
  }

  // 3) 等上传完成
  const t1 = Date.now();
  let uploaded = false;
  while (Date.now() - t1 < 180000) {
    const txt = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/上传成功|上传完成/.test(txt)) { uploaded = true; break; }
    await sleep(2500);
  }
  console.log('UPLOAD_STATE', uploaded ? 'SUCCESS' : 'TIMEOUT');
  // ⚠️ 超时必须中断:此前只打一行 UNKNOWN_TIMEOUT 就继续填表,
  //    结果可能在视频根本没传完时把表单填了、甚至被点了发布。
  if (!uploaded) {
    console.log('UPLOAD_TIMEOUT_ABORT 视频未确认上传完成,已停在「发布就绪」之前,请人工确认');
    await browser.disconnect();
    process.exit(7);
  }

  // 上传成功后**等表单真正渲染出来**再动手。
  // ⚠️ headless 无 GPU 时视频编辑器的播放器/表单渲染很慢，此刻直接 evaluate 会排在渲染线程后面
  //    → Runtime.callFunctionOn timed out（2026-10-08 实测，填标题那一步挂掉）。
  await page.waitForSelector(TITLE_SEL, { timeout: 90000 })
    .catch(() => console.log('WAIT_TITLE_INPUT_TIMEOUT 标题输入框一直没出现'));
  await sleep(2500);

  await dismissPopovers(page);
  await dismissAssistant(page);

  // 3.5) 填「作品标题」(独立字段,30 字上限) —— 必须先于描述:顺序反了会被描述框抢焦点
  if (TITLE.length > TITLE_MAX) console.log('TITLE_INPUT_TOO_LONG', TITLE.length, '>', TITLE_MAX);
  const titleVal = TITLE ? await fillTitle(page, TITLE) : '';
  if (TITLE && !titleVal) console.log('TITLE_EMPTY_WARNING 标题没写进去,发布前必须人工确认');

  if (DESC.length > DESC_MAX) console.log('DESC_TOO_LONG', DESC.length, '>', DESC_MAX, '(抖音会截断)');

  // 4) 填作品描述（富文本编辑器，用 execCommand 触发 input 事件）
  if (DESC) {
    const editor = await page.$(EDITOR_SEL);
    if (!editor) { console.error('EDITOR_NOT_FOUND'); await browser.disconnect(); process.exit(4); }
    await editor.click();
    await sleep(400);
    const ok = await page.evaluate((text) => {
      const el = document.querySelector('div[contenteditable=true].editor-comp-publish');
      el.focus();
      document.execCommand('insertText', false, text);
      return el.innerText.replace(/\u200b/g, '').trim();
    }, DESC);
    console.log('DESC_AFTER_INSERT', JSON.stringify(ok));

    if (!ok) {
      // 兜底：逐字输入
      for (const ch of DESC) { await page.keyboard.sendCharacter(ch); await sleep(30); }
      const ok2 = await page.evaluate(() => document.querySelector('div[contenteditable=true].editor-comp-publish').innerText.replace(/\u200b/g, '').trim());
      console.log('DESC_AFTER_TYPING', JSON.stringify(ok2));
    }
  }

  await sleep(1500);

  // 4.5) 注入话题(--tags)—— 先于发布按钮检查,话题没打成链接也能从 TAG_VERIFY 看出来
  if (TAGS.length) {
    const tagResult = await injectTags(page, TAGS);
    tagLinks = tagResult.linked;
    // 逐条 TAG_PLAINTEXT 太容易划过去,ep007 那条就这么发成了半成品。汇总一行,人工确认时必看到。
    const notLinked = TAGS.filter((t) => !(tagResult.linked || {})[t]);
    if (notLinked.length) {
      console.log('TAGS_NOT_LINKED ' + JSON.stringify(notLinked)
        + ' —— 落成纯文本(不是话题链接)。点发布前人工补:删掉这几个纯文本 #词,'
        + '重打**两字前缀**从联想浮层里选全名(打全词浮层确定性不弹,见 lib/tags.cjs 头注释)。');
    } else {
      console.log('TAGS_ALL_LINKED ' + TAGS.length + '/' + TAGS.length);
    }
    await dismissPopovers(page);
  }
  // 4.6) 合集 / 定时发布 / 封面(--collection / --schedule / --smart-cover / --cover / --cover-h)
  if (COLLECTION) {
    const okc = await selectCollection(page, COLLECTION);
    collectionOk = okc;
    if (!okc) {
      // 选不到绝大多数情况是「合集还没建」或名字不完全一致(如「示例账号·好书金句」中间那个·)
      console.log('COLLECTION_HINT 建合集另跑(会跳离发布页,不能嵌在这里): node create_collection.cjs "'
        + COLLECTION + '" --intro "合集简介"');
    }
  }
  if (SCHEDULE) await setSchedule(page, SCHEDULE);
  if (SMART_COVER) smartCover = await selectSmartCovers(page);
  if (COVER || COVER_H) coverApplied = await uploadCovers(page, COVER, SKIP_COVER_H ? null : COVER_H);
  if (SKIP_COVER_H && COVER_H) console.log('COVER_H_SKIPPED 按 --skip-cover-h 跳过横封面上传，平台将用竖图裁切顶替 4:3 槽位');
  if (!COVER_H && !SMART_COVER) console.log('COVER_H_MISSING 只传了竖版封面,抖音建议竖+横双封面(加 --cover-h)');
  await dismissPopovers(page);
  await dismissAssistant(page);

  // 5) 发布按钮状态(口径统一走 lib/ui.cjs:编辑态文案可能是 发布/确认发布/保存修改/保存)
  const pub = await findPublishButton(page);
  const state = pub
    ? await pub.handle.evaluate((e) => ({ disabled: e.disabled, cls: e.className, text: e.innerText.trim() }))
    : null;
  console.log('PUBLISH_BUTTON', JSON.stringify(state));

  // 5.5) 🔴 勾「自主声明 → 内容由 AI 生成」(合规项,默认必勾)
  //   2026-10-24 同日二次变更(分平台):抖音恢复必勾;视频号维持不标(那条链路在 channels-autopublish)。
  //   依据:《人工智能生成合成内容标识办法》(2025-09-01 施行)
  //        + 抖音《用户服务协议》4.5「发布或传播利用…生成式人工智能…制作的非真实音视频
  //          信息…应当以显著方式予以标识」
  //   我们的片 = AI 配音(Voicestudio/volc TTS) + AI 书封,属性确定,没有模糊空间。
  //   --no-ai-declare 才能跳过。选项文案不写死(按语义关键词匹配),勾完**回读**。
  const declare = await setAiDeclaration(page, { enable: AI_DECLARE });

  // 5.6) 表单完整性自检 —— 从页面**读回**真实值,不要信"我以为填了"
  // (2026-10-08:标题栏空了 N 集都没人发现,就因为脚本从不回读)
  const form = await readPublishForm(page);
  form.descLen = form.desc.length;
  form.counters = await page.evaluate(() => (document.body.innerText.match(/\d+\s*\/\s*\d+/g) || []).slice(0, 3));
  console.log('FORM_CHECK', JSON.stringify(Object.assign({}, form, { aiDeclare: declare.ok ? declare.picked : null })));
  // 合规回读落盘 —— FORM_CHECK 此前只打在终端,而发布那一刻是这些值唯一的取证时机:
  // 点完发布就再也读不到编辑页的表单了。do_publish.cjs 会把它并进 publish_result.json。
  await assertMediaEvidence(mediaEvidence, {allowStalePreview:ACCEPT_STALE_PREVIEW});
  const evidence = {
    mediaEvidence,
    account: ACCOUNT_NAME,
    url: page.url(),
    video: VIDEO,
    at: new Date().toISOString(),
    title: form.title || null,
    desc: form.desc,
    targetDesc: DESC,
    descLen: form.descLen,
    counters: form.counters,
    aiDeclare: form.aiDeclare,
    aiRequired: AI_DECLARE,
    declareReason: declare.reason || '',
    tags: tagLinks,
    targetTags: TAGS,
    schedule: SCHEDULE,
    covers: form.covers,
    collection: COLLECTION ? { want: COLLECTION, ok: !!collectionOk } : null,
    coverMode: COVER_MODE,
    cover: COVER || null,
    coverH: COVER_H || null,
    coverApplied,
    smartCover,
    screenshot: 'ready_to_publish.png',
  };
  fs.writeFileSync(path.join(OUT, 'form_check.json'), JSON.stringify(evidence, null, 2));
  if (TITLE && !form.title) {
    console.log('FORM_MISSING_TITLE 本次要填标题(' + TITLE + ')但标题栏是空的 —— 发布前必须人工确认');
  }
  if (!declare.ok) {
    console.log('COMPLIANCE_GAP AI 声明未勾选(原因 ' + declare.reason + ')'
      + ' —— ⚠️ 发布前必须人工补勾:发布页 → 高级设置 → 发文助手 → 自主声明 → 内容由 AI 生成');
  }

  const shot = path.join(OUT, 'ready_to_publish.png');
  // 截图走 safeScreenshot：本环境 fullPage 截图会卡死（见 lib/ui.cjs），超时即跳过、不挡流程。
  // 留证以 form_check.json 的 DOM 回读为准（截图不可用时它照样准）。
  await safeScreenshot(page, shot);
  const gaps = publishErrors(evidence, { account: ACCOUNT_NAME, url: page.url(), form });
  if (form.title !== TITLE) gaps.push('TITLE_MISMATCH');
  if (!TAGS.length || TAGS.some((tag) => !(tagLinks || {})[tag])) gaps.push('TAGS_NOT_LINKED');
  const verticalOk = coverApplied.v || smartCover?.v;
  // 横封面：独立 4:3 传成功，或平台强制用竖图裁切顶替（记警告，不算缺失）。
  const horizontalOk = coverApplied.h || smartCover?.h
    || coverWarnings(form.covers).includes('COVER_HORIZONTAL_PLATFORM_DEFAULT');
  if (!verticalOk || !horizontalOk) gaps.push('COVER_NOT_APPLIED');
  if (AI_DECLARE && !declare.ok) gaps.push('AI_DECLARE_MISSING');
  if (gaps.length) {
    console.log('FORM_INCOMPLETE', gaps.join(','));
    await browser.disconnect();
    process.exit(11);
  }
  console.log('READY_TO_PUBLISH');

  await browser.disconnect();
})().catch((e) => { console.error('PUBLISH_PREP_FAILED', e.message); process.exit(1); });
