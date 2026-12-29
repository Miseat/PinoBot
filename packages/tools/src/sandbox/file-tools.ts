/**
 * 将 LocalFileSandbox 封装为标准 AgentTool 集合（供 PinoAgentRuntime 调度与审批）。
 */

import type { AgentTool, TrashRestoreConflictStrategy } from '@pinobot/core';
import type { LocalFileSandbox } from './file-sandbox';

export function createFileSandboxTools(sandbox: LocalFileSandbox): AgentTool[] {
  const listWorkspaceGrants: AgentTool<Record<string, never>> = {
    name: 'list_workspace_grants',
    description: '列出当前会话可访问的已授权服务器/本地工作目录列表（不确定目录路径时应先调用此工具）。',
    riskLevel: 'L0_READ',
    parameters: {
      type: 'object',
      properties: {},
    },
    async execute(_args, ctx) {
      const grants = sandbox.listGrants(ctx.origin);
      return JSON.stringify({
        ok: true,
        count: grants.length,
        grants: grants.map((g) => ({
          id: g.id,
          label: g.label,
          path: g.realPath,
          access: g.access,
        })),
        hint: grants.length === 0
          ? '当前尚未配置任何已授权工作目录，请告知主人在控制台「安全与目录授权」中添加。'
          : '请仅在以上已授权目录路径内调用 list_dir / search_files / read_file。',
      });
    },
  };

  const listDir: AgentTool<{ path: string; max_depth?: number }> = {
    name: 'list_dir',
    description: '列出已授权目录内的文件和子目录（自动隐藏内部快照与回收站目录）。',
    riskLevel: 'L0_READ',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录绝对路径' },
        max_depth: { type: 'number', description: '递归深度（默认 2，最大 4）' },
      },
      required: ['path'],
    },
    async execute(args, ctx) {
      const entries = await sandbox.listDir(args.path, ctx.origin, { maxDepth: args.max_depth });
      return JSON.stringify({ ok: true, count: entries.length, entries });
    },
  };

  const searchFiles: AgentTool<{ path: string; query: string; content_search?: boolean }> = {
    name: 'search_files',
    description: '在已授权目录内按文件名或文本内容关键词搜索。',
    riskLevel: 'L0_READ',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '搜索起始目录绝对路径' },
        query: { type: 'string', description: '搜索关键词' },
        content_search: { type: 'boolean', description: '是否同时检索文本文件内容（默认 true）' },
      },
      required: ['path', 'query'],
    },
    async execute(args, ctx) {
      const hits = await sandbox.searchFiles(args.path, args.query, ctx.origin, {
        contentSearch: args.content_search,
      });
      return JSON.stringify({ ok: true, count: hits.length, hits });
    },
  };

  const readFile: AgentTool<{ path: string; start_line?: number; end_line?: number }> = {
    name: 'read_file',
    description: '读取已授权目录内的文本文件内容（支持按行分页，默认截断上限 64KB）。',
    riskLevel: 'L0_READ',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件绝对路径' },
        start_line: { type: 'number', description: '起始行号（从 1 开始）' },
        end_line: { type: 'number', description: '结束行号（含）' },
      },
      required: ['path'],
    },
    async execute(args, ctx) {
      const res = await sandbox.readFile(args.path, ctx.origin, {
        startLine: args.start_line,
        endLine: args.end_line,
      });
      return JSON.stringify({ ok: true, ...res });
    },
  };

  const listTrash: AgentTool<{ grant_id?: string; include_resolved?: boolean }> = {
    name: 'list_trash',
    description: '查看回收站中待还原或已处理的软删除文件列表。',
    riskLevel: 'L0_READ',
    allowedRoles: ['owner'],
    allowInGroup: false,
    parameters: {
      type: 'object',
      properties: {
        grant_id: { type: 'string', description: '可选：按授权目录 ID 筛选' },
        include_resolved: { type: 'boolean', description: '是否包含已还原/已清理记录' },
      },
    },
    async execute(args, ctx) {
      const items = await sandbox.listTrash(args.grant_id, {
        includeResolved: args.include_resolved,
        origin: ctx.origin,
      });
      return JSON.stringify({ ok: true, count: items.length, items });
    },
  };

  const createFile: AgentTool<{ path: string; content: string }> = {
    name: 'create_file',
    description: '在已授权可写目录中新建文件（若目标已存在则报错，自动生成可撤销快照）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner'],
    allowInGroup: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目标新文件绝对路径' },
        content: { type: 'string', description: '文件完整文本内容' },
      },
      required: ['path', 'content'],
    },
    describeAction(args) {
      return {
        title: `新建文件：${args.path}`,
        summary: `将写入 ${Buffer.byteLength(String(args.content || ''), 'utf8')} 字节`,
        diffPreview: String(args.content || '').slice(0, 600),
      };
    },
    async execute(args, ctx) {
      const res = await sandbox.createFile(args.path, args.content, ctx.origin, ctx.runId);
      return JSON.stringify({ ok: true, snapshotId: res.snapshot.snapshotId, diff: res.diff });
    },
  };

  const patchFile: AgentTool<{ path: string; target: string; replacement: string }> = {
    name: 'patch_file',
    description: '对已授权可写目录中的文件做精确局部替换（改前自动拍快照并输出 Diff）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner'],
    allowInGroup: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件绝对路径' },
        target: { type: 'string', description: '待替换的原文片段（必须在文件中唯一）' },
        replacement: { type: 'string', description: '替换后的新片段' },
      },
      required: ['path', 'target', 'replacement'],
    },
    describeAction(args) {
      return {
        title: `修改文件：${args.path}`,
        summary: `替换指定文本片段并生成回滚快照`,
        diffPreview: `- ${String(args.target || '').slice(0, 250)}\n+ ${String(args.replacement || '').slice(0, 250)}`,
        targetPathForLock: args.path,
      };
    },
    async execute(args, ctx) {
      const res = await sandbox.patchFile(args.path, args.target, args.replacement, ctx.origin, ctx.runId);
      return JSON.stringify({ ok: true, snapshotId: res.snapshot.snapshotId, diff: res.diff });
    },
  };

  const softDelete: AgentTool<{ path: string }> = {
    name: 'soft_delete',
    description: '将已授权目录内的文件软删除移入同分区回收站（须经审批，支持随时从回收站回滚）。',
    riskLevel: 'L2_WRITE_APPROVAL',
    allowedRoles: ['owner'],
    allowInGroup: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '待软删除的文件绝对路径' },
      },
      required: ['path'],
    },
    describeAction(args) {
      return {
        title: `软删除文件：${args.path}`,
        summary: '文件将移入授权目录内回收站（保留 30 天，可随时回滚）',
        targetPathForLock: args.path,
      };
    },
    async execute(args, ctx) {
      const res = await sandbox.softDelete(args.path, ctx.origin, ctx.runId);
      return JSON.stringify({
        ok: true,
        snapshotId: res.snapshot.snapshotId,
        trashId: res.trashItem.trashId,
        trashPath: res.trashItem.trashPath,
      });
    },
  };

  const restoreFromTrash: AgentTool<{ trash_id: string; conflict?: TrashRestoreConflictStrategy }> = {
    name: 'restore_from_trash',
    description: '将回收站中的文件回滚至原路径（须审批，支持 backup_existing / rename / abort 冲突策略）。',
    riskLevel: 'L2_WRITE_APPROVAL',
    allowedRoles: ['owner'],
    allowInGroup: false,
    parameters: {
      type: 'object',
      properties: {
        trash_id: { type: 'string', description: '回收站记录 ID（可先通过 list_trash 查询）' },
        conflict: {
          type: 'string',
          enum: ['backup_existing', 'rename', 'abort'],
          description: '同名文件冲突策略（默认 backup_existing）',
        },
      },
      required: ['trash_id'],
    },
    describeAction(args) {
      return {
        title: `从回收站还原：${args.trash_id}`,
        summary: `冲突策略：${args.conflict || 'backup_existing'}`,
      };
    },
    async execute(args, ctx) {
      const res = await sandbox.restoreFromTrash(args.trash_id, ctx.origin, {
        conflict: args.conflict,
        runId: ctx.runId,
      });
      return JSON.stringify(res);
    },
  };

  const rollbackSnapshot: AgentTool<{ snapshot_id: string }> = {
    name: 'rollback_snapshot',
    description: '按快照 ID 撤销此前的文件新建/修改/软删除操作（须审批）。',
    riskLevel: 'L2_WRITE_APPROVAL',
    allowedRoles: ['owner'],
    allowInGroup: false,
    parameters: {
      type: 'object',
      properties: {
        snapshot_id: { type: 'string', description: '快照 ID' },
      },
      required: ['snapshot_id'],
    },
    describeAction(args) {
      return {
        title: `回滚文件快照：${args.snapshot_id}`,
        summary: '将目标文件恢复至该快照记录前的状态',
      };
    },
    async execute(args, ctx) {
      const res = await sandbox.rollbackSnapshot(args.snapshot_id, ctx.origin);
      return JSON.stringify(res);
    },
  };

  return [
    listWorkspaceGrants,
    listDir,
    searchFiles,
    readFile,
    listTrash,
    createFile,
    patchFile,
    softDelete,
    restoreFromTrash,
    rollbackSnapshot,
  ];
}
