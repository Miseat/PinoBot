/**
 * 纵深防御本地文件沙箱（FileSandbox）。
 *
 * 核心能力：
 * - 白名单授权目录 + fs.realpath 与严格分隔符边界校验 + 硬黑名单；
 * - 按授权目录 grantId 异步串行写队列，防止同进程并发写竞争；
 * - 写前自动快照（<grantRoot>/.pinobot-snapshots/）+ 结构化 Diff 摘要；
 * - 同分区原子软删进回收站（<grantRoot>/.pinobot-trash/，规避跨盘 EXDEV）；
 * - 完整回收站浏览 + 三策略同名冲突安全回滚（backup_existing / rename / abort）；
 * - expectedSha256 乐观锁二次校验（防长时审批挂起期间外部修改被覆盖）。
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  FileDiffSummary,
  FileSnapshot,
  PinoSqliteStore,
  ToolOrigin,
  TrashItem,
  TrashRestoreConflictStrategy,
  WorkspaceGrant,
} from '@pinobot/core';
import {
  SNAPSHOT_DIR_NAME,
  TRASH_DIR_NAME,
  checkHardBlacklist,
  formatFsError,
  isHiddenInternalEntry,
  isPathInsideRoot,
  resolveRealPathSafe,
} from './path-policy';

const DEFAULT_READ_MAX_BYTES = 64 * 1024;
const DEFAULT_TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return true;
  }
  return false;
}

function buildCompactDiff(
  targetPath: string,
  operation: FileDiffSummary['operation'],
  beforeText: string,
  afterText: string,
): FileDiffSummary {
  const beforeLines = beforeText ? beforeText.split(/\r?\n/) : [];
  const afterLines = afterText ? afterText.split(/\r?\n/) : [];
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  const previewLines: string[] = [];
  let added = 0;
  let removed = 0;

  for (let i = 0; i < maxLen; i += 1) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a) continue;
    if (b !== undefined) {
      removed += 1;
      if (previewLines.length < 40) previewLines.push(`- L${i + 1}: ${b}`);
    }
    if (a !== undefined) {
      added += 1;
      if (previewLines.length < 40) previewLines.push(`+ L${i + 1}: ${a}`);
    }
  }

  return {
    path: targetPath,
    operation,
    bytesBefore: Buffer.byteLength(beforeText, 'utf8'),
    bytesAfter: Buffer.byteLength(afterText, 'utf8'),
    linesAdded: added,
    linesRemoved: removed,
    preview: previewLines.join('\n').slice(0, 1200) || '(无文本差异)',
  };
}

export interface LocalFileSandboxOptions {
  store: PinoSqliteStore;
  /** 额外硬黑名单根目录（如 PinoBot 核心代码、secrets/ 目录等） */
  extraBlockedRoots?: string[];
  /** 回收站默认保留时长（毫秒，默认 30 天） */
  trashTtlMs?: number;
  now?: () => number;
}

export class LocalFileSandbox {
  private readonly store: PinoSqliteStore;
  private readonly extraBlockedRoots: string[];
  private readonly trashTtlMs: number;
  private readonly now: () => number;
  private readonly grantQueues = new Map<string, Promise<unknown>>();

  constructor(options: LocalFileSandboxOptions) {
    this.store = options.store;
    this.extraBlockedRoots = options.extraBlockedRoots || [];
    this.trashTtlMs = Math.max(60_000, options.trashTtlMs ?? DEFAULT_TRASH_TTL_MS);
    this.now = options.now || (() => Date.now());
  }

  private async runSerial<T>(grantId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.grantQueues.get(grantId) || Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.grantQueues.set(grantId, next);
    try {
      return await next;
    } finally {
      if (this.grantQueues.get(grantId) === next) {
        this.grantQueues.delete(grantId);
      }
    }
  }

  async addGrant(input: {
    id?: string;
    label: string;
    dirPath: string;
    access: 'read-only' | 'read-write';
    allowInOwnerDirect?: boolean;
    allowReadInGroup?: boolean;
  }): Promise<WorkspaceGrant> {
    const realPath = await resolveRealPathSafe(input.dirPath);
    const stat = await fs.stat(realPath);
    if (!stat.isDirectory()) {
      throw new Error(`授权路径必须是已存在的目录：${input.dirPath}`);
    }
    const blocked = checkHardBlacklist(realPath, this.extraBlockedRoots);
    if (blocked) throw new Error(blocked);

    const grant: WorkspaceGrant = {
      id: input.id || newId('grant'),
      label: input.label.trim() || path.basename(realPath),
      realPath,
      access: input.access,
      allowInOwnerDirect: input.allowInOwnerDirect ?? true,
      allowReadInGroup: input.allowReadInGroup ?? false,
      createdAt: this.now(),
    };
    this.store.upsertGrant(grant);
    return grant;
  }

  listGrants(origin?: ToolOrigin): WorkspaceGrant[] {
    const grants = this.store.listGrants();
    if (!origin || origin === 'local-webui') return grants;
    if (origin === 'owner-direct') {
      return grants.filter((g) => g.allowInOwnerDirect !== false);
    }
    return grants.filter((g) => g.allowReadInGroup === true);
  }

  async resolveAndAuthorize(
    inputPath: string,
    mode: 'read' | 'write' | 'delete',
    origin: ToolOrigin,
  ): Promise<{ grant: WorkspaceGrant; realPath: string }> {
    const realPath = await resolveRealPathSafe(inputPath);
    const blocked = checkHardBlacklist(realPath, this.extraBlockedRoots);
    if (blocked) {
      throw new Error(blocked);
    }

    const grants = this.store.listGrants();
    // 优先匹配最深层（前缀最长）的授权根目录
    const matched = grants
      .filter((g) => isPathInsideRoot(realPath, g.realPath))
      .sort((a, b) => b.realPath.length - a.realPath.length)[0];

    if (!matched) {
      if (grants.length === 0) {
        throw new Error(`安全策略拦截：路径不在任何已授权工作目录内（${inputPath}）；当前尚未配置任何授权目录，请提示主人在控制台「安全与目录授权」中添加。`);
      }
      const accessible = this.listGrants(origin);
      if (accessible.length > 0) {
        const listText = accessible.map((g) => `${g.label}(${g.realPath}, ${g.access})`).join('、');
        throw new Error(`安全策略拦截：路径不在任何已授权工作目录内（${inputPath}）；当前可用授权目录：${listText}`);
      }
      throw new Error(`安全策略拦截：路径不在任何已授权工作目录内（${inputPath}）；当前会话来源暂无可访问的授权目录。`);
    }

    if (origin === 'group') {
      if (mode !== 'read') {
        throw new Error('安全策略拦截：群聊来源硬禁止写入或删除文件（仅主人私聊或本机控制台允许修改）');
      }
      if (!matched.allowReadInGroup) {
        throw new Error(`安全策略拦截：授权目录「${matched.label}」未开放群聊只读`);
      }
    }

    if (origin === 'member-direct') {
      if (mode !== 'read') {
        throw new Error('安全策略拦截：仅主人私聊或本机控制台允许写入或删除本地文件（当前来源仅限只读）');
      }
      if (!matched.allowReadInGroup) {
        throw new Error(`安全策略拦截：授权目录「${matched.label}」未开放群聊/非主人只读`);
      }
    }

    if (origin === 'owner-direct' && !matched.allowInOwnerDirect) {
      throw new Error(`安全策略拦截：授权目录「${matched.label}」未开放远程私聊访问`);
    }

    if ((mode === 'write' || mode === 'delete') && matched.access !== 'read-write') {
      throw new Error(`安全策略拦截：授权目录「${matched.label}」为只读权限`);
    }

    return { grant: matched, realPath };
  }

  async computeSha256(targetPath: string): Promise<string | null> {
    try {
      const real = await resolveRealPathSafe(targetPath);
      const stat = await fs.stat(real);
      if (!stat.isFile()) return null;
      const buf = await fs.readFile(real);
      return sha256Buffer(buf);
    } catch {
      return null;
    }
  }

  async listDir(
    dirPath: string,
    origin: ToolOrigin,
    opts?: { maxDepth?: number; maxEntries?: number },
  ): Promise<string[]> {
    const { realPath } = await this.resolveAndAuthorize(dirPath, 'read', origin);
    const maxDepth = Math.max(1, Math.min(4, opts?.maxDepth ?? 2));
    const maxEntries = Math.max(1, Math.min(500, opts?.maxEntries ?? 120));
    const out: string[] = [];

    const walk = async (cur: string, depth: number): Promise<void> => {
      if (out.length >= maxEntries) return;
      let entries;
      try {
        entries = await fs.readdir(cur, { withFileTypes: true });
      } catch (err) {
        throw formatFsError(err, cur);
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (out.length >= maxEntries) break;
        if (isHiddenInternalEntry(entry.name)) continue;
        const full = path.join(cur, entry.name);
        const rel = path.relative(realPath, full) || entry.name;
        out.push(entry.isDirectory() ? `${rel}${path.sep}` : rel);
        if (entry.isDirectory() && depth < maxDepth) {
          await walk(full, depth + 1);
        }
      }
    };

    await walk(realPath, 1);
    return out;
  }

  async searchFiles(
    dirPath: string,
    query: string,
    origin: ToolOrigin,
    opts?: { contentSearch?: boolean; maxHits?: number },
  ): Promise<Array<{ path: string; line?: number; snippet?: string }>> {
    const { realPath } = await this.resolveAndAuthorize(dirPath, 'read', origin);
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const contentSearch = opts?.contentSearch !== false;
    const maxHits = Math.max(1, Math.min(100, opts?.maxHits ?? 30));
    const hits: Array<{ path: string; line?: number; snippet?: string }> = [];

    const walk = async (cur: string, depth: number): Promise<void> => {
      if (hits.length >= maxHits || depth > 5) return;
      const entries = await fs.readdir(cur, { withFileTypes: true });
      for (const entry of entries) {
        if (hits.length >= maxHits) break;
        if (isHiddenInternalEntry(entry.name) || entry.name === 'node_modules' || entry.name === '.git') continue;
        const full = path.join(cur, entry.name);
        const blocked = checkHardBlacklist(full, this.extraBlockedRoots);
        if (blocked) continue;
        if (entry.isDirectory()) {
          await walk(full, depth + 1);
          continue;
        }
        if (entry.name.toLowerCase().includes(q)) {
          hits.push({ path: full });
          if (hits.length >= maxHits) break;
        }
        if (contentSearch && entry.isFile()) {
          try {
            const stat = await fs.stat(full);
            if (stat.size > 256 * 1024) continue;
            const buf = await fs.readFile(full);
            if (looksBinary(buf)) continue;
            const lines = buf.toString('utf8').split(/\r?\n/);
            for (let i = 0; i < lines.length; i += 1) {
              if (lines[i].toLowerCase().includes(q)) {
                hits.push({ path: full, line: i + 1, snippet: lines[i].trim().slice(0, 180) });
                if (hits.length >= maxHits) break;
              }
            }
          } catch {
            // 忽略单个不可读文件
          }
        }
      }
    };

    await walk(realPath, 1);
    return hits;
  }

  async readFile(
    filePath: string,
    origin: ToolOrigin,
    opts?: { startLine?: number; endLine?: number },
  ): Promise<{ content: string; totalLines: number; truncated: boolean; sha256: string }> {
    const { realPath } = await this.resolveAndAuthorize(filePath, 'read', origin);
    let buf: Buffer;
    try {
      const stat = await fs.stat(realPath);
      if (!stat.isFile()) throw new Error(`目标不是普通文件：${filePath}`);
      buf = await fs.readFile(realPath);
    } catch (err) {
      throw formatFsError(err, filePath);
    }
    if (looksBinary(buf)) {
      throw new Error(`拒绝按文本读取二进制文件：${filePath}`);
    }
    const sha256 = sha256Buffer(buf);
    const allLines = buf.toString('utf8').split(/\r?\n/);
    const totalLines = allLines.length;
    const start = Math.max(1, opts?.startLine ?? 1);
    const end = Math.min(totalLines, opts?.endLine ?? totalLines);
    const sliced = allLines.slice(start - 1, Math.max(start - 1, end)).join('\n');
    const byteLen = Buffer.byteLength(sliced, 'utf8');
    if (byteLen > DEFAULT_READ_MAX_BYTES) {
      return {
        content: Buffer.from(sliced, 'utf8').subarray(0, DEFAULT_READ_MAX_BYTES).toString('utf8'),
        totalLines,
        truncated: true,
        sha256,
      };
    }
    return {
      content: sliced,
      totalLines,
      truncated: start > 1 || end < totalLines,
      sha256,
    };
  }

  private async ensureBackupFile(grant: WorkspaceGrant, snapshotId: string, realTarget: string, buf: Buffer): Promise<string> {
    const dir = path.join(grant.realPath, SNAPSHOT_DIR_NAME);
    await fs.mkdir(dir, { recursive: true });
    const backupPath = path.join(dir, `${snapshotId}_${path.basename(realTarget)}`);
    await fs.writeFile(backupPath, buf);
    return backupPath;
  }

  async createFile(
    filePath: string,
    content: string,
    origin: ToolOrigin,
    runId?: string,
  ): Promise<{ snapshot: FileSnapshot; diff: FileDiffSummary }> {
    const { grant, realPath } = await this.resolveAndAuthorize(filePath, 'write', origin);
    return this.runSerial(grant.id, async () => {
      let exists = false;
      try {
        await fs.access(realPath);
        exists = true;
      } catch {
        exists = false;
      }
      if (exists) {
        throw new Error(`文件已存在，请使用 patch_file 修改而不是覆盖创建：${filePath}`);
      }
      try {
        await fs.mkdir(path.dirname(realPath), { recursive: true });
        await fs.writeFile(realPath, content, 'utf8');
      } catch (err) {
        throw formatFsError(err, realPath);
      }
      const snapshot: FileSnapshot = {
        snapshotId: newId('snap'),
        runId,
        grantId: grant.id,
        targetPath: realPath,
        operation: 'create',
        createdAt: this.now(),
      };
      this.store.saveSnapshot(snapshot);
      return {
        snapshot,
        diff: buildCompactDiff(realPath, 'create', '', content),
      };
    });
  }

  async patchFile(
    filePath: string,
    target: string,
    replacement: string,
    origin: ToolOrigin,
    runId?: string,
    expectedSha256?: string,
  ): Promise<{ snapshot: FileSnapshot; diff: FileDiffSummary }> {
    const { grant, realPath } = await this.resolveAndAuthorize(filePath, 'write', origin);
    return this.runSerial(grant.id, async () => {
      let beforeBuf: Buffer;
      try {
        beforeBuf = await fs.readFile(realPath);
      } catch (err) {
        throw formatFsError(err, realPath);
      }
      const shaBefore = sha256Buffer(beforeBuf);
      if (expectedSha256 && shaBefore !== expectedSha256) {
        throw new Error(`乐观锁校验失败：文件在等待期间已被修改（${realPath}）`);
      }
      const beforeText = beforeBuf.toString('utf8');
      const idx = beforeText.indexOf(target);
      if (idx === -1) {
        throw new Error(`未在文件中找到待替换的目标文本：${realPath}`);
      }
      if (beforeText.indexOf(target, idx + Math.max(1, target.length)) !== -1) {
        throw new Error(`目标文本在文件中出现多次，请提供更多上下文以唯一定位：${realPath}`);
      }
      const afterText = beforeText.slice(0, idx) + replacement + beforeText.slice(idx + target.length);
      const snapshotId = newId('snap');
      const backupPath = await this.ensureBackupFile(grant, snapshotId, realPath, beforeBuf);

      try {
        await fs.writeFile(realPath, afterText, 'utf8');
      } catch (err) {
        throw formatFsError(err, realPath);
      }

      const snapshot: FileSnapshot = {
        snapshotId,
        runId,
        grantId: grant.id,
        targetPath: realPath,
        operation: 'patch',
        backupPath,
        sha256Before: shaBefore,
        createdAt: this.now(),
      };
      this.store.saveSnapshot(snapshot);
      return {
        snapshot,
        diff: buildCompactDiff(realPath, 'patch', beforeText, afterText),
      };
    });
  }

  /**
   * 软删除：同分区原子移动至 <grantRoot>/.pinobot-trash/，彻底规避跨盘 EXDEV。
   */
  async softDelete(
    filePath: string,
    origin: ToolOrigin,
    runId?: string,
    expectedSha256?: string,
  ): Promise<{ snapshot: FileSnapshot; trashItem: TrashItem }> {
    const { grant, realPath } = await this.resolveAndAuthorize(filePath, 'delete', origin);
    return this.runSerial(grant.id, async () => {
      let buf: Buffer;
      let statSize = 0;
      try {
        const stat = await fs.stat(realPath);
        if (!stat.isFile()) {
          throw new Error(`暂仅支持软删除普通文件：${filePath}`);
        }
        statSize = stat.size;
        buf = await fs.readFile(realPath);
      } catch (err) {
        throw formatFsError(err, realPath);
      }
      const sha = sha256Buffer(buf);
      if (expectedSha256 && sha !== expectedSha256) {
        throw new Error(`乐观锁校验失败：待删除文件在等待期间已被修改（${realPath}）`);
      }

      const trashId = newId('trash');
      const trashDir = path.join(grant.realPath, TRASH_DIR_NAME);
      await fs.mkdir(trashDir, { recursive: true });
      const trashPath = path.join(trashDir, `${trashId}_${path.basename(realPath)}`);

      try {
        await fs.rename(realPath, trashPath);
      } catch (err) {
        throw formatFsError(err, realPath);
      }

      const now = this.now();
      const trashItem: TrashItem = {
        trashId,
        grantId: grant.id,
        runId,
        originalPath: realPath,
        trashPath,
        sizeBytes: statSize,
        sha256: sha,
        status: 'active',
        deletedAt: now,
        expiresAt: now + this.trashTtlMs,
      };
      this.store.saveTrashItem(trashItem);

      const snapshot: FileSnapshot = {
        snapshotId: newId('snap'),
        runId,
        grantId: grant.id,
        targetPath: realPath,
        operation: 'soft_delete',
        backupPath: trashPath,
        sha256Before: sha,
        createdAt: now,
      };
      this.store.saveSnapshot(snapshot);
      return { snapshot, trashItem };
    });
  }

  async listTrash(grantId?: string, opts?: { includeResolved?: boolean; limit?: number; origin?: ToolOrigin }): Promise<TrashItem[]> {
    if (opts?.origin === 'group' || opts?.origin === 'member-direct') {
      throw new Error('安全策略拦截：仅主人可查看回收站');
    }
    return this.store.listTrashItems(grantId, opts);
  }

  /**
   * 回收站三策略冲突安全回滚：
   * - backup_existing（默认）：现存同名新文件先拍快照备份，再将回收站原文件恢复至原位；
   * - rename：保留现存新文件，回收站文件以 <name>.restored-<ts><ext> 恢复；
   * - abort：遇到同名冲突拒绝还原并提示。
   */
  async restoreFromTrash(
    trashId: string,
    origin: ToolOrigin,
    opts?: { conflict?: TrashRestoreConflictStrategy; runId?: string },
  ): Promise<{
    ok: boolean;
    restoredPath: string;
    conflictHandled?: 'backup_existing' | 'rename';
    existingBackupSnapshotId?: string;
    error?: string;
  }> {
    if (origin === 'group' || origin === 'member-direct') {
      return { ok: false, restoredPath: '', error: '安全策略拦截：仅主人允许执行回收站回滚' };
    }
    const item = this.store.getTrashItem(trashId);
    if (!item) return { ok: false, restoredPath: '', error: `未找到回收站记录：${trashId}` };
    if (item.status !== 'active') {
      return { ok: false, restoredPath: item.originalPath, error: `回收站记录状态不可还原：${item.status}` };
    }

    const grant = this.store.listGrants().find((g) => g.id === item.grantId);
    if (!grant) return { ok: false, restoredPath: item.originalPath, error: '原授权目录已被移除，无法自动还原' };
    if (grant.access !== 'read-write') {
      return { ok: false, restoredPath: item.originalPath, error: `授权目录「${grant.label}」当前为只读，无法还原` };
    }

    const conflictStrategy: TrashRestoreConflictStrategy = opts?.conflict || 'backup_existing';

    return this.runSerial(grant.id, async () => {
      try {
        await fs.access(item.trashPath);
      } catch {
        return { ok: false, restoredPath: item.originalPath, error: '回收站中的物理文件已不存在' };
      }

      let targetExists = false;
      try {
        await fs.access(item.originalPath);
        targetExists = true;
      } catch {
        targetExists = false;
      }

      let restoredPath = item.originalPath;
      let conflictHandled: 'backup_existing' | 'rename' | undefined;
      let existingBackupSnapshotId: string | undefined;

      if (targetExists) {
        if (conflictStrategy === 'abort') {
          return {
            ok: false,
            restoredPath: item.originalPath,
            error: `原路径已存在同名文件（conflict=abort 已中止还原）：${item.originalPath}`,
          };
        }
        if (conflictStrategy === 'rename') {
          const parsed = path.parse(item.originalPath);
          restoredPath = path.join(parsed.dir, `${parsed.name}.restored-${this.now()}${parsed.ext}`);
          conflictHandled = 'rename';
        } else {
          // backup_existing：先拍快照留底，再覆盖还原
          const existingBuf = await fs.readFile(item.originalPath);
          const snapId = newId('snap');
          const backupPath = await this.ensureBackupFile(grant, snapId, item.originalPath, existingBuf);
          this.store.saveSnapshot({
            snapshotId: snapId,
            runId: opts?.runId,
            grantId: grant.id,
            targetPath: item.originalPath,
            operation: 'overwrite',
            backupPath,
            sha256Before: sha256Buffer(existingBuf),
            createdAt: this.now(),
          });
          existingBackupSnapshotId = snapId;
          conflictHandled = 'backup_existing';
          await fs.rm(item.originalPath, { force: true });
        }
      }

      await fs.mkdir(path.dirname(restoredPath), { recursive: true });
      try {
        await fs.rename(item.trashPath, restoredPath);
      } catch (err) {
        const mapped = formatFsError(err, restoredPath);
        return { ok: false, restoredPath, error: mapped.message };
      }

      const now = this.now();
      this.store.updateTrashStatus(item.trashId, 'restored', now);
      this.store.saveSnapshot({
        snapshotId: newId('snap'),
        runId: opts?.runId,
        grantId: grant.id,
        targetPath: restoredPath,
        operation: 'restore',
        createdAt: now,
      });

      return { ok: true, restoredPath, conflictHandled, existingBackupSnapshotId };
    });
  }

  async purgeTrash(trashId: string, origin: ToolOrigin): Promise<{ ok: boolean; error?: string }> {
    if (origin === 'group' || origin === 'member-direct') {
      return { ok: false, error: '安全策略拦截：仅主人允许彻底清理回收站' };
    }
    const item = this.store.getTrashItem(trashId);
    if (!item) return { ok: false, error: `未找到回收站记录：${trashId}` };
    if (item.status !== 'active') return { ok: false, error: `回收站记录状态不可清理：${item.status}` };

    return this.runSerial(item.grantId, async () => {
      try {
        await fs.rm(item.trashPath, { force: true });
      } catch (err) {
        return { ok: false, error: formatFsError(err, item.trashPath).message };
      }
      this.store.updateTrashStatus(item.trashId, 'purged', this.now());
      return { ok: true };
    });
  }

  async rollbackSnapshot(snapshotId: string, origin?: ToolOrigin): Promise<{ ok: boolean; restoredPath: string; error?: string }> {
    if (origin === 'group' || origin === 'member-direct') {
      return { ok: false, restoredPath: '', error: '安全策略拦截：仅主人允许执行快照回滚' };
    }
    const snap = this.store.getSnapshot(snapshotId);
    if (!snap) return { ok: false, restoredPath: '', error: `未找到快照：${snapshotId}` };

    return this.runSerial(snap.grantId, async () => {
      try {
        if (snap.operation === 'create') {
          await fs.rm(snap.targetPath, { force: true });
          return { ok: true, restoredPath: snap.targetPath };
        }
        if ((snap.operation === 'patch' || snap.operation === 'overwrite') && snap.backupPath) {
          const buf = await fs.readFile(snap.backupPath);
          await fs.mkdir(path.dirname(snap.targetPath), { recursive: true });
          await fs.writeFile(snap.targetPath, buf);
          return { ok: true, restoredPath: snap.targetPath };
        }
        if (snap.operation === 'soft_delete' && snap.backupPath) {
          await fs.mkdir(path.dirname(snap.targetPath), { recursive: true });
          await fs.rename(snap.backupPath, snap.targetPath);
          return { ok: true, restoredPath: snap.targetPath };
        }
        return { ok: false, restoredPath: snap.targetPath, error: `该操作快照不支持直接回滚：${snap.operation}` };
      } catch (err) {
        return { ok: false, restoredPath: snap.targetPath, error: formatFsError(err, snap.targetPath).message };
      }
    });
  }
}
