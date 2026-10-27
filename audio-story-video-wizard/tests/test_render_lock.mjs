/**
 * 重活互斥锁的回归测试(2026-10-26 立)。
 *
 * 要挡的是一种**不会报错**的故障:两条命令各跑各的、结果都对,只是把机器打穿。
 * 2026-10-26 21:39 实案:ep034 的 `glm check` 全片解码未结束,ep035 的 `glm assemble`
 * 已开编,两条各带 `-filter_threads 6 -threads 6` → 12 线程压 8 核,load 10.30。
 *
 * 锁的每条纪律都要有判据,否则下一个人「优化」掉某一段时没人拦:
 *   ① 跨进程互斥 + 排队  ② 同进程可重入  ③ 死进程的锁能回收  ④ 超时要报清楚
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  acquireRenderLock, withRenderLock, renderLockPath, renderLockHolder,
} from '../cli/lib/render-lock.mjs';

const LOCK_MODULE = fileURLToPath(new URL('../cli/lib/render-lock.mjs', import.meta.url));

/** 每个用例一把独立的锁文件,免得测试之间互相干扰。 */
function isolated(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glm-lock-'));
  const file = path.join(dir, 'render.lock');
  const before = process.env.GLM_RENDER_LOCK_FILE;
  process.env.GLM_RENDER_LOCK_FILE = file;
  t.after(() => {
    if (before === undefined) delete process.env.GLM_RENDER_LOCK_FILE;
    else process.env.GLM_RENDER_LOCK_FILE = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return file;
}

test('同进程可重入:内外两层都拿锁不会自己锁死', (t) => {
  const file = isolated(t);
  const outer = withRenderLock({ label: 'outer', waitSeconds: 0 }, () => {
    // 内层不能再建文件(O_EXCL 会 EEXIST),必须靠同 pid 判活放行
    return withRenderLock({ label: 'inner', waitSeconds: 0 }, () => 'inner-ok');
  });
  assert.equal(outer, 'inner-ok');
  assert.equal(fs.existsSync(file), false, '最外层退出后锁文件必须被删掉');
});

test('重入只加深不重复计数:内层 release 后外层仍持锁', (t) => {
  const file = isolated(t);
  const outer = acquireRenderLock({ label: 'outer', waitSeconds: 0 });
  const inner = acquireRenderLock({ label: 'inner', waitSeconds: 0 });
  inner.release();
  assert.equal(fs.existsSync(file), true, '外层还没退,锁不能提前释放');
  outer.release();
  assert.equal(fs.existsSync(file), false);
});

test('跨进程互斥:后来者排队,前一个放锁后接上', async (t) => {
  const file = isolated(t);
  // 持锁 1.2s 后退出。⚠️ 必须用 async spawn + await exit,不能用 spawnSync:
  // 那会把测试进程的事件循环堵住,子进程退出后变成僵尸,**僵尸的 kill(pid,0) 仍返回成功**
  // → 锁被判成「还活着」,一直等到超时(这条测试第一次写就是这么挂的)。
  const holder = spawn(process.execPath, ['-e', `
    import(${JSON.stringify(LOCK_MODULE)}).then(({ acquireRenderLock }) => {
      acquireRenderLock({ label: 'assemble', root: '/x/ep034', waitSeconds: 0 });
      console.log('HELD');
      setTimeout(() => process.exit(0), 1200);
    });
  `], { env: { ...process.env, GLM_RENDER_LOCK_FILE: file }, stdio: 'pipe' });

  // ⚠️ 退出监听必须**建完进程立刻挂上**:子进程可能在后面任何 await 里退出,
  // 事后才 `holder.on('exit')` 会永远等不到(事件只发一次,早发过了)。
  const holderExited = new Promise((resolve) => holder.on('exit', resolve));

  // 等它真的建好锁文件,否则测的是「谁先跑」而不是互斥
  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('持锁进程没起来')), 10000);
    holder.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes('HELD')) { clearTimeout(timer); resolve(); }
    });
    holder.on('error', reject);
  });

  const started = Date.now();
  const waiter = spawn(process.execPath, ['-e', `
    import(${JSON.stringify(LOCK_MODULE)}).then(({ acquireRenderLock }) => {
      const h = acquireRenderLock({ label: 'check', waitSeconds: 20 });
      console.log('WAITED_MS=' + (Date.now() - ${started}));
      h.release();
    });
  `], { env: { ...process.env, GLM_RENDER_LOCK_FILE: file, GLM_RENDER_LOCK_FORCE: '1' }, stdio: 'pipe' });

  let waiterOut = '';
  waiter.stdout.on('data', (chunk) => { waiterOut += chunk; });
  const waiterCode = await new Promise((resolve) => waiter.on('exit', resolve));
  await holderExited;   // 显式回收,别留僵尸(僵尸的 kill(pid,0) 仍返回成功)

  assert.equal(waiterCode, 0, `排队进程应正常结束,实际退出码 ${waiterCode}`);
  const waitedMs = Number(waiterOut.match(/WAITED_MS=(\d+)/)?.[1] ?? -1);
  // 没有互斥的话这里是 0ms(直接建锁成功)
  assert.ok(waitedMs > 400, `应该排队等到前一个放锁,实际只等了 ${waitedMs}ms`);
});

test('死进程留下的锁能被回收,不用手删文件', (t) => {
  const file = isolated(t);
  // 999999 这个 pid 基本不可能存在(Mac 的 pid 上限远小于它)
  fs.writeFileSync(file, JSON.stringify({
    pid: 999999, label: 'assemble', root: '/x/ep034', startedAt: Date.now(),
  }));
  const started = Date.now();
  const handle = acquireRenderLock({ label: 'check', waitSeconds: 5 });
  const took = Date.now() - started;
  handle.release();
  assert.ok(took < 2000, `陈旧锁应立即回收,实际花了 ${took}ms`);
});

test('锁文件是半截 JSON(写一半被 kill)时判陈旧,不永久卡住', (t) => {
  const file = isolated(t);
  fs.writeFileSync(file, '{"pid": 1234, "lab');
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(file, old, old);   // 超过 60s 的空/坏文件才判死
  const handle = acquireRenderLock({ label: 'check', waitSeconds: 5 });
  handle.release();
  assert.equal(fs.existsSync(file), false);
});

test('超时要报清楚:谁占着、pid、怎么解', (t) => {
  const file = isolated(t);
  fs.writeFileSync(file, JSON.stringify({
    pid: process.ppid, label: 'assemble', root: '/x/ep034', startedAt: Date.now() - 5000,
  }));   // 用一个确实活着的 pid
  assert.throws(
    () => acquireRenderLock({ label: 'check', waitSeconds: 0.3 }),
    (error) => {
      assert.match(error.message, /渲染锁等待超时/);
      assert.match(error.message, /assemble/, '要说清是谁占着');
      assert.match(error.message, new RegExp(String(process.ppid)), '要给出 pid 便于人工处理');
      assert.match(error.message, /kill -9/, '要告诉人怎么解开');
      return true;
    },
  );
  fs.rmSync(file, { force: true });
});

test('GLM_RENDER_LOCK=0 时直接放行(逃生阀)', (t) => {
  const file = isolated(t);
  const before = process.env.GLM_RENDER_LOCK;
  process.env.GLM_RENDER_LOCK = '0';
  t.after(() => {
    if (before === undefined) delete process.env.GLM_RENDER_LOCK;
    else process.env.GLM_RENDER_LOCK = before;
  });
  assert.equal(withRenderLock({ waitSeconds: 0 }, () => 'ran'), 'ran');
  assert.equal(fs.existsSync(file), false, '逃生阀下不该去建锁文件');
});

test('异常也解锁:命令抛错不能把锁留在盘上', (t) => {
  const file = isolated(t);
  assert.throws(() => withRenderLock({ label: 'assemble', waitSeconds: 0 }, () => {
    throw new Error('ffmpeg 失败');
  }), /ffmpeg 失败/);
  assert.equal(fs.existsSync(file), false, '抛异常后锁必须释放,否则整台机再也跑不了重活');
});

test('锁文件落在家目录固定路径,不能落 os.tmpdir()', (t) => {
  const before = process.env.GLM_RENDER_LOCK_FILE;
  delete process.env.GLM_RENDER_LOCK_FILE;
  t.after(() => { if (before !== undefined) process.env.GLM_RENDER_LOCK_FILE = before; });
  const p = renderLockPath();
  // macOS 的 TMPDIR 是 per-user /var/folders/...,从 launchd 拉起的进程拿到的值不同,
  // 两条命令各拿一把锁 → 互斥静默失效。所以必须钉在家目录。
  assert.ok(!p.startsWith(os.tmpdir()), `锁不能落在临时目录:${p}`);
  assert.ok(p.startsWith(os.homedir()), `锁应落在家目录:${p}`);
  assert.match(path.basename(p), /glm-ffmpeg-render\.lock$/);
});

test('renderLockHolder:没有锁时报空闲,有人持锁时报占用', (t) => {
  isolated(t);
  assert.equal(renderLockHolder().held, false);
  const h = acquireRenderLock({ label: 'run:PREVIEW', waitSeconds: 0 });
  const seen = renderLockHolder();
  assert.equal(seen.held, true);
  assert.equal(seen.self, true, '本进程持锁时应能认出来,不然 status 会把自己报成别人');
  h.release();
  assert.equal(renderLockHolder().held, false);
});

// ---------------------------------------------------------------- 线程上限
//
// 渲染锁管「同时几个」,线程上限管「一个用几个核」。两个都要有判据,
// 少一个就退回 2026-10-26 烧机那晚(只修了串行,单进程照样 12 线程压 8 核)。

test('默认线程数不能超过核数的一半(滤镜+编码是两套线程池,会叠加)', async (t) => {
  const before = process.env.GLM_FFMPEG_THREADS;
  delete process.env.GLM_FFMPEG_THREADS;
  t.after(() => { if (before !== undefined) process.env.GLM_FFMPEG_THREADS = before; });
  const { ffmpegThreads, filterThreadArgs, threadArgs } = await import('../cli/lib/media.mjs');
  const n = ffmpegThreads();
  const cores = os.cpus().length;
  // `-filter_threads N` + `-threads N` 同时出现在一条命令里 ⇒ 实际约 2N 线程。
  // N = 核数-2 在 8 核机上给 12 线程,load 实测 10.30 —— 那是「上限写了等于没写」。
  assert.ok(n * 2 <= Math.max(2, cores),
    `默认 ${n} 线程 ×2 = ${n * 2} > ${cores} 核,又是超卖(旧值 核数-2 就是这么错的)`);
  assert.deepEqual(filterThreadArgs(), ['-filter_threads', String(n), '-filter_complex_threads', String(n)]);
  assert.deepEqual(threadArgs(), ['-threads', String(n)]);
});

test('GLM_FFMPEG_THREADS=0 表示不设限(不贴任何线程参数)', async (t) => {
  const before = process.env.GLM_FFMPEG_THREADS;
  process.env.GLM_FFMPEG_THREADS = '0';
  t.after(() => {
    if (before === undefined) delete process.env.GLM_FFMPEG_THREADS;
    else process.env.GLM_FFMPEG_THREADS = before;
  });
  const { filterThreadArgs, threadArgs } = await import('../cli/lib/media.mjs');
  assert.deepEqual(filterThreadArgs(), [], '=0 应完全不贴参数');
  assert.deepEqual(threadArgs(), []);
});

test('所有直接起 ffmpeg 的调用点都必须贴线程参数', async () => {
  // 2026-10-26 复核:锁只覆盖 assemble/check/render/cover 四个重活入口,
  // 而测色 / 封面体检 / 解码体检 / probe 是**另一个函数里另起进程** ——
  // 它们绕过入口锁,也绕过 ffmpegThreads(),取料阶段照样能把机器打满。
  //
  // 判据是「这条语句(到配对的括号为止)里有没有线程参数」,不是「往上数几行」——
  // 第一版按前后 4 行判,参数写在下一行就漏判了(7 个假阳性,全是本来就合规的)。
  const files = ['media.mjs', 'assets.mjs', 'cover.mjs', 'commands.mjs'];
  const offenders = [];
  for (const file of files) {
    const text = fs.readFileSync(new URL(`../cli/lib/${file}`, import.meta.url), 'utf8');
    // 从每个 spawn 点起,取到括号配平为止 —— 跨行的参数数组也能覆盖
    const re = /(?:run\(ffmpegBin|spawnSync\(ffmpegBin)\(/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      let depth = 0;
      let end = start;
      for (let i = text.indexOf('(', start); i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
      }
      const stmt = text.slice(start, end + 1);
      if (/filterThreadArgs|threadArgs/.test(stmt)) continue;
      // `ffmpeg()` 包装函数自己就是注入点:线程参数拼进了 `head`/`argv`,
      // 它这一行的 `run(ffmpegBin(), argv)` 只是把**已拼好**的数组递出去。
      const line0 = text.slice(0, start).split('\n').length;
      const bodyAbove = text.slice(text.lastIndexOf('export function ffmpeg(', start), start);
      if (/export function ffmpeg\(/.test(bodyAbove) && /threadArgs\(\)/.test(bodyAbove)) continue;
      offenders.push(`${file}:${line0}  ${stmt.replace(/\s+/g, ' ').slice(0, 70)}`);
    }
  }
  assert.deepEqual(offenders, [],
    `这些 ffmpeg 调用没贴线程上限(会绕过渲染锁偷偷打满):\n${offenders.join('\n')}`);
});
