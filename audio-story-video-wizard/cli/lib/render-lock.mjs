/**
 * 重活互斥锁 —— **同一时刻全机只许一个 ffmpeg 重活**(2026-10-26 立)。
 *
 * 病根:`GLM_FFMPEG_THREADS` 限的是「**一个** ffmpeg 用几个核」,管不了「**同时**跑几个」。
 * 实案 2026-10-26 21:39:ep034 的 `glm check` 还在全片解码,ep035 的 `glm assemble`
 * 已经开编;两条各带 `-filter_threads 6 -threads 6` → 12 线程压 8 核,load 打到 10.30,
 * 风扇拉满。命令链 `assemble && check && cover` 把它们串在同一条 bash 里,
 * 前一条的**尾段**(check 的全片解码)与后一条的**头段**(assemble 的编码)天然重叠 ——
 * 这不是谁写错了,是没人挡。
 *
 * 锁的判据是**机器级**的,不是项目级:两集在两个目录(`episodes/ep034` / `ep035`),
 * 落 `<项目>/.cache` 或 `os.tmpdir()` 都互不可见,所以落家目录固定路径。
 *
 * 三条纪律:
 *   ① **同进程可重入** —— `glm run` 先调 `cmdAssemble` 再调 `cmdCheck`,两层都拿锁;
 *      不加深引用计数就会自己锁死自己。同一 pid 第二次进来只加深,最外层退出才释放。
 *   ② **陈旧锁必须能回收** —— 进程被 `kill -9` 不会走 finally。判据是 pid 还活不活
 *      (`kill(pid, 0)`),再叠一道超龄兜底(pid 会被复用,活着的 pid 也可能是别人)。
 *   ③ **拿不到就排队,不是直接失败** —— 这条命令本身没错,错的是时机;报错会让人
 *      以为产线坏了,排队只是慢。超时才报,并且说清是谁占着。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 同一进程内的重入深度。key = 锁文件绝对路径。 */
const held = new Map();

/** 默认排队上限(秒)。一次 assemble 整流程实测 ≥60s,给足余量;超时 = 对面大概卡死了。 */
const DEFAULT_WAIT_SECONDS = 30 * 60;

/** 超过这个时长的锁一律判陈旧(即使 pid 还活着 —— 那多半是 pid 被复用,不是真在渲染)。 */
const DEFAULT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const LOCK_BASENAME = 'glm-ffmpeg-render.lock';

/**
 * 锁文件位置。
 *
 * **不用 `os.tmpdir()`**:macOS 的 TMPDIR 是 per-user 的 `/var/folders/xx/...`,
 * 从 launchd 或不同登录上下文拉起的进程可能拿到不同值 —— 那样两条命令各拿一把锁,
 * 互斥**静默失效**,查起来极难。家目录固定路径,POSIX 与 Windows 都成立。
 */
export function renderLockPath() {
  if (process.env.GLM_RENDER_LOCK_FILE) return process.env.GLM_RENDER_LOCK_FILE;
  return path.join(os.homedir(), '.cache', LOCK_BASENAME);
}

/** 进程还活着吗。EPERM = 活着但无权(同用户不会遇到),ESRCH = 确实没了。 */
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function readLock(file) {
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch {
    // 读不出来(空文件 / 写了一半 / 已删)—— 交给陈旧判据,不在这里抛
    return null;
  }
}

/**
 * 这把锁还能不能算「有人持着」。
 * @returns {{live: boolean, reason?: string, info?: object|null}}
 */
function inspect(file, maxAgeMs) {
  let stat;
  try { stat = fs.statSync(file); } catch { return { live: false, reason: 'missing', info: null }; }

  const info = readLock(file);
  if (!info) {
    // 刚创建还没写内容的毫秒级窗口算活;超过 60s 还是空的 = 写它的进程已经死了
    const age = Date.now() - stat.mtimeMs;
    return age < 60_000
      ? { live: true, reason: 'half-written', info: null }
      : { live: false, reason: 'unreadable', info: null };
  }
  if (!alive(info.pid)) return { live: false, reason: 'dead-pid', info };
  if (maxAgeMs > 0 && Date.now() - Number(info.startedAt || 0) > maxAgeMs) {
    return { live: false, reason: 'expired', info };
  }
  return { live: true, info };
}

/** 同步睡眠。主线程可用(只有浏览器禁 Atomics.wait);这里不能把调用方改成 async。 */
function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function describe(info) {
  if (!info) return '另一个 glm 进程';
  const bits = [info.label || '重活'];
  if (info.pid) bits.push(`pid ${info.pid}`);
  if (info.root) bits.push(path.basename(info.root));
  const ageS = Math.round((Date.now() - Number(info.startedAt || Date.now())) / 1000);
  if (ageS >= 1) bits.push(`已跑 ${ageS}s`);
  return bits.join(' · ');
}

function makeHandle(file) {
  let done = false;
  return {
    path: file,
    release() {
      if (done) return;
      const entry = held.get(file);
      if (entry && entry.depth > 1) { entry.depth -= 1; return; }   // 外层还没退
      done = true;
      held.delete(file);
      // 只删自己那把:万一起了超龄被别人抢走重建,别把别人的锁删了
      const info = readLock(file);
      if (!info || info.pid === process.pid) {
        try { fs.rmSync(file, { force: true }); } catch { /* 尽力而为 */ }
      }
    },
  };
}

/**
 * 拿锁。可重入:同一进程对同一文件重复调用只加深,最外层 release 才真正解锁。
 *
 * @param {object} o
 * @param {string} [o.label]  写进锁文件给排队的人看(命令名)
 * @param {string} [o.root]   项目目录,同上
 * @param {object} [o.log]    有 warn/info 就用来报排队进展
 * @param {number} [o.waitSeconds] 排队上限,0 = 拿不到立即抛;未给则读环境变量/默认 30 分钟
 * @param {number} [o.maxAgeMs]    超龄判陈旧的阈值(默认 6 小时)
 * @returns {{path: string, release: () => void}}
 */
export function acquireRenderLock({ label = '', root = '', log = null, waitSeconds, maxAgeMs } = {}) {
  const file = renderLockPath();

  // ① 同进程重入:只加深,不碰文件
  const entry = held.get(file);
  if (entry) {
    entry.depth += 1;
    return entry.handle;
  }

  const rawWait = Number(
    waitSeconds === undefined ? (process.env.GLM_RENDER_LOCK_WAIT ?? DEFAULT_WAIT_SECONDS) : waitSeconds
  );
  const waitS = Number.isFinite(rawWait) ? Math.max(0, rawWait) : DEFAULT_WAIT_SECONDS;
  const maxAge = maxAgeMs === undefined ? DEFAULT_MAX_AGE_MS : maxAgeMs;
  const deadline = Date.now() + waitS * 1000;
  let announcedAt = 0;
  let waitedMs = 0;

  for (;;) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const fd = fs.openSync(file, 'wx');   // O_EXCL:只有一个人能建成
      try {
        fs.writeSync(fd, JSON.stringify({
          pid: process.pid, label, root, startedAt: Date.now(), at: new Date().toISOString(),
        }));
      } finally {
        fs.closeSync(fd);
      }
      const handle = makeHandle(file);
      held.set(file, { depth: 1, handle });
      if (waitedMs >= 1000 && log?.info) log.info(`等到锁了(排了 ${Math.round(waitedMs / 1000)}s)`);
      return handle;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;   // 权限/磁盘满之类,原样抛
    }

    // ② 有人占着 —— 先判它是不是真活着
    const state = inspect(file, maxAge);
    if (!state.live) {
      // 死进程留下的锁清掉重来;删不到(被抢先)也继续,下一圈会重判
      try { fs.rmSync(file, { force: true }); } catch { /* 下一圈重判 */ }
      continue;
    }

    if (!announcedAt) {
      announcedAt = Date.now();
      const limit = waitS > 0 ? `最多等 ${Math.round(waitS)}s` : '不排队';
      log?.warn?.(`另一个重活在跑(${describe(state.info)})—— 排队(${limit};`
        + 'GLM_RENDER_LOCK_WAIT 秒可调,=0 不排队)');
    } else if (Date.now() - announcedAt > 30_000 && log?.info) {
      announcedAt = Date.now();
      log.info(`仍在排队(${describe(state.info)} · 已等 ${Math.round(waitedMs / 1000)}s)`);
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `渲染锁等待超时:${describe(state.info)} 仍持着 ${file}\n`
        + '  这条命令本身没问题,是时机 —— 等它跑完再重试。\n'
        + '  确实卡死了:`kill -9 <pid>`,锁会被自动回收(不用手删文件)。'
      );
    }

    // ③ 退避:前半段细步(对面可能马上就完),后半段粗步(别空转)
    const step = waitedMs < 5000 ? 250 : 1000;
    sleepSync(step);
    waitedMs += step;
  }
}

/**
 * 测试环境:node --test 会并发跑多个测试文件,它们调 cmdCheck 只验判据、不真抢机器;
 * 让它们默认「拿得到就拿,拿不到就直接跑」,否则一条慢测试会拖住整批。
 * 要测锁本身时显式传 waitSeconds,或设 GLM_RENDER_LOCK_FORCE=1。
 */
function underTest() {
  return Boolean(process.env.NODE_TEST_CONTEXT) && process.env.GLM_RENDER_LOCK_FORCE !== '1';
}

/**
 * 包一段重活。异常也保证解锁 —— `kill -9` 除外,那种靠 pid 判活兜底。
 *
 * @param {object} opts  传给 acquireRenderLock
 * @param {() => any} fn
 */
export function withRenderLock(opts, fn) {
  // 逃生阀(**不是**给产线用的:关掉就等于退回 2026-10-26 烧机那晚)
  if (process.env.GLM_RENDER_LOCK === '0') return fn();

  let handle = null;
  try {
    handle = acquireRenderLock(underTest() && opts.waitSeconds === undefined
      ? { ...opts, waitSeconds: 0 }
      : opts);
  } catch (error) {
    if (!underTest()) throw error;
    // 测试里拿不到锁不算失败:这些测试验的是判据,不是互斥
  }
  if (!handle) return fn();
  try {
    return fn();
  } finally {
    handle.release();
  }
}

/** 给 `glm status` / 错误信息用:现在有没有人占着锁。 */
export function renderLockHolder() {
  const file = renderLockPath();
  const entry = held.get(file);
  if (entry) return { held: true, self: true, info: { pid: process.pid, label: '本进程' } };
  const state = inspect(file, DEFAULT_MAX_AGE_MS);
  return state.live ? { held: true, self: false, info: state.info } : { held: false, self: false, info: null };
}
