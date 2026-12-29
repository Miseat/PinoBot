/**
 * 跨平台路径安全策略：
 * - fs.realpath 解析真实路径（防软链接/Junction 逃逸）；
 * - Windows 盘符大小写归一化 + 严格分隔符边界校验（防 /work 误放行 /work-secret）；
 * - 系统关键目录与 PinoBot 敏感目录/数据库硬黑名单。
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

export const SNAPSHOT_DIR_NAME = '.pinobot-snapshots';
export const TRASH_DIR_NAME = '.pinobot-trash';

const BLACKLIST_SEGMENT_NAMES = new Set([
  '.ssh',
  'secrets',
  SNAPSHOT_DIR_NAME,
  TRASH_DIR_NAME,
]);

const SQLITE_FILE_RE = /\.sqlite(?:-(?:wal|shm|journal))?$/i;

export function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p);
  if (process.platform === 'win32') {
    const withUpperDrive = resolved.replace(/^[a-z]:/, (m) => m.toUpperCase());
    return withUpperDrive.replace(/\\+$/, '') || withUpperDrive;
  }
  return resolved === '/' ? '/' : resolved.replace(/\/+$/, '');
}

/** 严格分隔符边界判断：避免 /data/work 误放行 /data/work-secret/key */
export function isPathInsideRoot(targetPath: string, rootPath: string): boolean {
  const target = normalizePathForCompare(targetPath);
  const root = normalizePathForCompare(rootPath);
  if (process.platform === 'win32') {
    const tLow = target.toLowerCase();
    const rLow = root.toLowerCase();
    if (tLow === rLow) return true;
    const prefix = rLow.endsWith('\\') ? rLow : `${rLow}\\`;
    return tLow.startsWith(prefix);
  }
  if (target === root) return true;
  const prefix = root.endsWith('/') ? root : `${root}/`;
  return target.startsWith(prefix);
}

/**
 * 解析目标路径的真实磁盘路径：
 * - 已存在路径：直接 fs.realpath；
 * - 尚不存在的新建路径：逐级向上找到最近已存在的祖先目录做 fs.realpath，再安全拼接剩余片段。
 */
export async function resolveRealPathSafe(inputPath: string): Promise<string> {
  const raw = String(inputPath || '').trim();
  if (!raw) {
    throw new Error('文件路径不能为空');
  }
  if (raw.includes('\0')) {
    throw new Error('非法路径：包含空字符');
  }

  let current = path.resolve(raw);
  const tailSegments: string[] = [];

  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = await fs.realpath(current);
      return tailSegments.length > 0 ? path.join(real, ...tailSegments.reverse()) : real;
    } catch (err: any) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(raw);
      }
      tailSegments.push(path.basename(current));
      current = parent;
    }
  }
  throw new Error('路径层级过深，拒绝解析');
}

function getSystemBlockedRoots(): string[] {
  const list: string[] = [path.join(os.homedir(), '.ssh')];
  if (process.platform === 'win32') {
    const winDir = process.env.WINDIR || 'C:\\Windows';
    list.push(winDir, 'C:\\Program Files', 'C:\\Program Files (x86)');
  } else {
    list.push('/etc', '/proc', '/sys', '/dev', '/boot', '/root/.ssh');
  }
  return list;
}

export function checkHardBlacklist(realTargetPath: string, extraBlockedRoots: string[] = []): string | null {
  const norm = normalizePathForCompare(realTargetPath);
  const segments = norm.split(/[\\/]+/).filter(Boolean);

  for (const seg of segments) {
    if (BLACKLIST_SEGMENT_NAMES.has(seg.toLowerCase())) {
      return `安全策略拒绝访问受保护目录或敏感路径（${seg}）`;
    }
  }
  const baseName = path.basename(norm);
  if (SQLITE_FILE_RE.test(baseName)) {
    return `安全策略拒绝直接访问数据库文件（${baseName}）`;
  }

  const allBlocked = [...getSystemBlockedRoots(), ...extraBlockedRoots];
  for (const blockedRoot of allBlocked) {
    if (!blockedRoot) continue;
    if (isPathInsideRoot(norm, blockedRoot)) {
      return `安全策略拒绝访问系统或受保护根目录（${blockedRoot}）`;
    }
  }
  return null;
}

export function isHiddenInternalEntry(name: string): boolean {
  const lower = String(name || '').toLowerCase();
  return lower === SNAPSHOT_DIR_NAME || lower === TRASH_DIR_NAME;
}

export function formatFsError(err: any, targetPath: string): Error {
  const code = err?.code;
  if (code === 'EBUSY' || code === 'EPERM') {
    return new Error(`文件正被其他程序占用或权限受限（${code}）：${targetPath}，请关闭占用程序后重试`);
  }
  if (code === 'EACCES') {
    return new Error(`没有权限访问目标路径（EACCES）：${targetPath}`);
  }
  if (code === 'ENOENT') {
    return new Error(`目标路径不存在：${targetPath}`);
  }
  return err instanceof Error ? err : new Error(String(err || '文件操作失败'));
}
