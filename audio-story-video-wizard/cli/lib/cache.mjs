/**
 * 内容哈希缓存 —— 让每个子命令幂等可重跑:"输入没变就跳过"。
 *
 * 缓存键 = 命令名 + 影响产物的所有输入(文件内容 hash 或参数)的 sha256。
 * 台账落在 <项目>/.cache/manifest.json,跨会话可恢复,不进产物目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// 同一进程内按 (路径,大小,mtime) 记账:一次 assemble 对同一批素材要去重、建缓存键、
// 写缓存各哈希一遍,全是同一份字节 —— 没必要读三遍盘(hashFile 在 512 个文件后清空防膨胀)。
const fileHashMemo = new Map();

export function hashFile(file) {
  if (!fs.existsSync(file)) return `missing:${file}`;
  const stat = fs.statSync(file);
  const memoKey = `${path.resolve(file)}:${stat.size}:${Math.round(stat.mtimeMs)}`;
  const memoized = fileHashMemo.get(memoKey);
  if (memoized) return memoized;
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1 << 20);
  try {
    let size;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, size));
    }
    const digest = hash.digest('hex');
    if (fileHashMemo.size >= 512) fileHashMemo.clear();
    fileHashMemo.set(memoKey, digest);
    return digest;
  } finally {
    fs.closeSync(fd);
  }
}

export class Cache {
  constructor(root) {
    this.dir = path.join(root, '.cache');
    this.file = path.join(this.dir, 'manifest.json');
    this.entries = {};
    if (fs.existsSync(this.file)) {
      try {
        const entries = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.entries = entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {};
      } catch {
        this.entries = {};
      }
    }
  }

  /** 由任意数量的字符串/对象组成稳定键。 */
  static key(command, ...parts) {
    const payload = parts
      .map((part) => (typeof part === 'string' ? part : JSON.stringify(part)))
      .join('\u0000');
    return `${command}:${sha256(payload).slice(0, 16)}`;
  }

  get(key) {
    return this.entries[key] || null;
  }

  has(key) {
    return Boolean(this.entries[key]);
  }

  put(key, info, files = []) {
    // 多个参数版本共用同一路径时，必须以产物内容区分当前落盘的版本。
    const outputs = Object.fromEntries(files.map((file) => [path.resolve(file), hashFile(file)]));
    this.entries[key] = { ...info, outputs, at: new Date().toISOString() };
    this.save();
    return this.entries[key];
  }

  /** 只有完整产物与该输入版本的指纹一致，才允许跳过执行。 */
  hits(key, files = []) {
    const entry = this.get(key);
    if (!entry) return false;
    return files.every((file) => {
      try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.size > 0
          && entry.outputs?.[path.resolve(file)] === hashFile(file);
      } catch { return false; }
    });
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.entries, null, 1) + '\n', 'utf8');
      fs.renameSync(tmp, this.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  list() {
    return Object.entries(this.entries).map(([key, info]) => ({ key, ...info }));
  }
}

/** 便捷入口:存在的路径按文件内容哈希,其余按字面量。 */
export function hashInputs(command, parts = []) {
  const chunks = parts.map((part) => {
    if (typeof part !== 'string') return JSON.stringify(part);
    return fs.existsSync(part) ? `file:${part}:${hashFile(part)}` : part;
  });
  return Cache.key(command, ...chunks);
}
