/**
 * SQLite 单一事实源持久化层（基于 Node.js 原生内置 node:sqlite）。
 *
 * 选型收益：零 node-gyp C++ 编译依赖，规避 Win/macOS/Linux Electron 与 Docker 原生 ABI 报错。
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  AgentRunSnapshot,
  AgentRunStatus,
  AgentStepRecord,
  ApprovalTicket,
  ApprovalTicketStatus,
  FileSnapshot,
  MemoryRecord,
  MemoryScopeKind,
  PluginInstallSource,
  PluginStateRecord,
  ScheduledTaskRecord,
  TokenUsage,
  TrashItem,
  WorkspaceGrant,
} from '../types';

interface SqliteStatement {
  run(...params: any[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: any[]): any;
  all(...params: any[]): any[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

function loadDatabaseSync(): new (location: string) => SqliteDatabase {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('node:sqlite') as { DatabaseSync: new (location: string) => SqliteDatabase };
  if (!mod || typeof mod.DatabaseSync !== 'function') {
    throw new Error('当前 Node.js 版本不支持内置 node:sqlite，请升级至 Node.js >= 22.5（推荐 Node 24）');
  }
  return mod.DatabaseSync;
}

export interface ClaimTicketResult {
  claimed: boolean;
  reason?: 'not_found' | 'unauthorized' | 'expired' | 'already_resolved';
  ticket?: ApprovalTicket;
}

export interface StoredRunRow {
  runId: string;
  status: AgentRunStatus;
  origin: string;
  channel: string;
  conversationId: string;
  senderId: string;
  round: number;
  maxRounds: number;
  tainted: boolean;
  snapshot: AgentRunSnapshot | null;
  usage: TokenUsage;
  error?: string;
  startedAt: number;
  endedAt?: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_runs (
  run_id          TEXT PRIMARY KEY,
  status          TEXT NOT NULL,
  origin          TEXT NOT NULL,
  channel         TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  sender_id       TEXT NOT NULL,
  round           INTEGER NOT NULL DEFAULT 0,
  max_rounds      INTEGER NOT NULL,
  tainted         INTEGER NOT NULL DEFAULT 0,
  snapshot_json   TEXT,
  tokens_in       INTEGER NOT NULL DEFAULT 0,
  tokens_out      INTEGER NOT NULL DEFAULT 0,
  cache_tokens    INTEGER NOT NULL DEFAULT 0,
  cost_estimate   REAL NOT NULL DEFAULT 0,
  error           TEXT,
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER
);

CREATE TABLE IF NOT EXISTS agent_steps (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id          TEXT NOT NULL,
  round           INTEGER NOT NULL,
  step_type       TEXT NOT NULL,
  tool_name       TEXT,
  args_json       TEXT,
  result_snippet  TEXT,
  ok              INTEGER NOT NULL,
  duration_ms     INTEGER NOT NULL,
  error           TEXT,
  created_at      INTEGER NOT NULL,
  FOREIGN KEY (run_id) REFERENCES agent_runs(run_id)
);

CREATE TABLE IF NOT EXISTS approval_tickets (
  ticket_id          TEXT PRIMARY KEY,
  run_id             TEXT NOT NULL,
  tool_call_id       TEXT NOT NULL,
  tool_name          TEXT NOT NULL,
  risk_level         TEXT NOT NULL,
  title              TEXT NOT NULL,
  summary            TEXT NOT NULL,
  diff_preview       TEXT,
  target_path        TEXT,
  expected_sha256    TEXT,
  args_json          TEXT NOT NULL,
  channel            TEXT NOT NULL,
  conversation_id    TEXT NOT NULL,
  approver_id        TEXT NOT NULL,
  status             TEXT NOT NULL,
  channel_message_id TEXT,
  expires_at         INTEGER NOT NULL,
  created_at         INTEGER NOT NULL,
  resolved_at        INTEGER,
  FOREIGN KEY (run_id) REFERENCES agent_runs(run_id)
);

CREATE TABLE IF NOT EXISTS file_snapshots (
  snapshot_id     TEXT PRIMARY KEY,
  run_id          TEXT,
  grant_id        TEXT NOT NULL,
  target_path     TEXT NOT NULL,
  operation       TEXT NOT NULL,
  backup_path     TEXT,
  sha256_before   TEXT,
  created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trash_items (
  trash_id        TEXT PRIMARY KEY,
  grant_id        TEXT NOT NULL,
  run_id          TEXT,
  original_path   TEXT NOT NULL,
  trash_path      TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL,
  sha256          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active',
  deleted_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  restored_at     INTEGER
);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  task_id         TEXT PRIMARY KEY,
  owner_plugin    TEXT,
  kind            TEXT NOT NULL,
  expr            TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  status          TEXT NOT NULL,
  next_run_at     INTEGER,
  last_run_at     INTEGER,
  last_error      TEXT,
  created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_kind      TEXT NOT NULL,
  scope_id        TEXT NOT NULL,
  category        TEXT NOT NULL,
  content         TEXT NOT NULL,
  source_ref      TEXT,
  content_hash    TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_grants (
  id                    TEXT PRIMARY KEY,
  label                 TEXT NOT NULL,
  real_path             TEXT NOT NULL UNIQUE,
  access                TEXT NOT NULL,
  allow_in_owner_direct INTEGER NOT NULL DEFAULT 1,
  allow_read_in_group   INTEGER NOT NULL DEFAULT 0,
  created_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_states (
  plugin_id       TEXT PRIMARY KEY,
  version         TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  fault_count     INTEGER NOT NULL DEFAULT 0,
  disabled_reason TEXT,
  installed_from  TEXT NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_steps_run_id ON agent_steps(run_id);
CREATE INDEX IF NOT EXISTS idx_approval_tickets_run_id ON approval_tickets(run_id);
CREATE INDEX IF NOT EXISTS idx_approval_tickets_status ON approval_tickets(status);
CREATE INDEX IF NOT EXISTS idx_trash_items_grant_status ON trash_items(grant_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_runs_started_at ON agent_runs(started_at);
`;

export class PinoSqliteStore {
  private readonly db: SqliteDatabase;
  private closed = false;

  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    const DatabaseSync = loadDatabaseSync();
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  // ==================== Agent Runs ====================

  createRun(input: {
    runId: string;
    status: AgentRunStatus;
    origin: string;
    channel: string;
    conversationId: string;
    senderId: string;
    maxRounds: number;
    startedAt: number;
  }): void {
    this.db.prepare(`
      INSERT INTO agent_runs (run_id, status, origin, channel, conversation_id, sender_id, round, max_rounds, tainted, started_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?)
    `).run(
      input.runId,
      input.status,
      input.origin,
      input.channel,
      input.conversationId,
      input.senderId,
      input.maxRounds,
      input.startedAt,
    );
  }

  updateRun(input: {
    runId: string;
    status: AgentRunStatus;
    round: number;
    tainted: boolean;
    snapshot: AgentRunSnapshot | null;
    usage: TokenUsage;
    error?: string;
    endedAt?: number;
  }): void {
    this.db.prepare(`
      UPDATE agent_runs
      SET status = ?,
          round = ?,
          tainted = ?,
          snapshot_json = ?,
          tokens_in = ?,
          tokens_out = ?,
          cache_tokens = ?,
          error = ?,
          ended_at = ?
      WHERE run_id = ?
    `).run(
      input.status,
      input.round,
      input.tainted ? 1 : 0,
      input.snapshot ? JSON.stringify(input.snapshot) : null,
      input.usage.promptTokens,
      input.usage.completionTokens,
      input.usage.cacheTokens,
      input.error ?? null,
      input.endedAt ?? null,
      input.runId,
    );
  }

  getRun(runId: string): StoredRunRow | null {
    const row = this.db.prepare(`SELECT * FROM agent_runs WHERE run_id = ?`).get(runId);
    if (!row) return null;
    return this.mapRunRow(row);
  }

  listRuns(limit = 50): StoredRunRow[] {
    const rows = this.db.prepare(`SELECT * FROM agent_runs ORDER BY started_at DESC LIMIT ?`).all(Math.max(1, limit));
    return rows.map((r) => this.mapRunRow(r));
  }

  getDailyTokenUsage(channel: string, conversationId: string, dayStartMs: number): number {
    const row = this.db.prepare(`
      SELECT COALESCE(SUM(tokens_in + tokens_out), 0) AS total
      FROM agent_runs
      WHERE channel = ? AND conversation_id = ? AND started_at >= ?
    `).get(channel, conversationId, dayStartMs);
    return Number(row?.total || 0);
  }

  private mapRunRow(row: any): StoredRunRow {
    let snapshot: AgentRunSnapshot | null = null;
    if (row.snapshot_json) {
      try {
        snapshot = JSON.parse(row.snapshot_json) as AgentRunSnapshot;
      } catch {
        snapshot = null;
      }
    }
    return {
      runId: String(row.run_id),
      status: String(row.status) as AgentRunStatus,
      origin: String(row.origin),
      channel: String(row.channel),
      conversationId: String(row.conversation_id),
      senderId: String(row.sender_id),
      round: Number(row.round || 0),
      maxRounds: Number(row.max_rounds || 0),
      tainted: Number(row.tainted || 0) === 1,
      snapshot,
      usage: {
        promptTokens: Number(row.tokens_in || 0),
        completionTokens: Number(row.tokens_out || 0),
        totalTokens: Number(row.tokens_in || 0) + Number(row.tokens_out || 0),
        cacheTokens: Number(row.cache_tokens || 0),
      },
      error: row.error ? String(row.error) : undefined,
      startedAt: Number(row.started_at || 0),
      endedAt: row.ended_at != null ? Number(row.ended_at) : undefined,
    };
  }

  // ==================== Agent Steps (Trace) ====================

  appendStep(step: AgentStepRecord): void {
    this.db.prepare(`
      INSERT INTO agent_steps (run_id, round, step_type, tool_name, args_json, result_snippet, ok, duration_ms, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      step.runId,
      step.round,
      step.stepType,
      step.toolName ?? null,
      step.argsJson ?? null,
      step.resultSnippet ?? null,
      step.ok ? 1 : 0,
      step.durationMs,
      step.error ?? null,
      step.createdAt,
    );
  }

  listSteps(runId: string): AgentStepRecord[] {
    const rows = this.db.prepare(`SELECT * FROM agent_steps WHERE run_id = ? ORDER BY id ASC`).all(runId);
    return rows.map((r) => ({
      id: Number(r.id),
      runId: String(r.run_id),
      round: Number(r.round),
      stepType: String(r.step_type) as AgentStepRecord['stepType'],
      toolName: r.tool_name ? String(r.tool_name) : undefined,
      argsJson: r.args_json ? String(r.args_json) : undefined,
      resultSnippet: r.result_snippet ? String(r.result_snippet) : undefined,
      ok: Number(r.ok) === 1,
      durationMs: Number(r.duration_ms),
      error: r.error ? String(r.error) : undefined,
      createdAt: Number(r.created_at),
    }));
  }

  // ==================== Approval Tickets (CAS 原子幂等) ====================

  createTicket(ticket: ApprovalTicket): void {
    this.db.prepare(`
      INSERT INTO approval_tickets (
        ticket_id, run_id, tool_call_id, tool_name, risk_level, title, summary,
        diff_preview, target_path, expected_sha256, args_json, channel,
        conversation_id, approver_id, status, channel_message_id, expires_at, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ticket.ticketId,
      ticket.runId,
      ticket.toolCallId,
      ticket.toolName,
      ticket.riskLevel,
      ticket.title,
      ticket.summary,
      ticket.diffPreview ?? null,
      ticket.targetPath ?? null,
      ticket.expectedSha256 ?? null,
      ticket.argsJson,
      ticket.channel,
      ticket.conversationId,
      ticket.approverId,
      ticket.status,
      ticket.channelMessageId ?? null,
      ticket.expiresAt,
      ticket.createdAt,
      ticket.resolvedAt ?? null,
    );
  }

  getTicket(ticketId: string): ApprovalTicket | null {
    const row = this.db.prepare(`SELECT * FROM approval_tickets WHERE ticket_id = ?`).get(ticketId);
    return row ? this.mapTicketRow(row) : null;
  }

  listTickets(status?: ApprovalTicketStatus, limit = 50): ApprovalTicket[] {
    if (status) {
      const rows = this.db
        .prepare(`SELECT * FROM approval_tickets WHERE status = ? ORDER BY created_at DESC LIMIT ?`)
        .all(status, Math.max(1, limit));
      return rows.map((r) => this.mapTicketRow(r));
    }
    const rows = this.db
      .prepare(`SELECT * FROM approval_tickets ORDER BY created_at DESC LIMIT ?`)
      .all(Math.max(1, limit));
    return rows.map((r) => this.mapTicketRow(r));
  }

  /**
   * 单语句 SQLite CAS 原子抢占审批单状态，彻底防连点/重推导致工具重复执行。
   */
  claimTicketDecision(
    ticketId: string,
    decision: 'approved' | 'rejected',
    actorId: string,
    now = Date.now(),
  ): ClaimTicketResult {
    const res = this.db.prepare(`
      UPDATE approval_tickets
      SET status = ?, resolved_at = ?
      WHERE ticket_id = ? AND status = 'pending' AND approver_id = ? AND expires_at > ?
    `).run(decision, now, ticketId, actorId, now);

    if (res.changes === 1) {
      const updated = this.getTicket(ticketId);
      return { claimed: true, ticket: updated ?? undefined };
    }

    const current = this.getTicket(ticketId);
    if (!current) return { claimed: false, reason: 'not_found' };
    if (current.approverId !== actorId) return { claimed: false, reason: 'unauthorized', ticket: current };
    if (current.status === 'pending' && current.expiresAt <= now) {
      this.db.prepare(`
        UPDATE approval_tickets SET status = 'expired', resolved_at = ?
        WHERE ticket_id = ? AND status = 'pending'
      `).run(now, ticketId);
      return { claimed: false, reason: 'expired', ticket: this.getTicket(ticketId) ?? current };
    }
    return { claimed: false, reason: 'already_resolved', ticket: current };
  }

  markTicketStatus(ticketId: string, status: ApprovalTicketStatus, resolvedAt = Date.now()): void {
    this.db.prepare(`UPDATE approval_tickets SET status = ?, resolved_at = ? WHERE ticket_id = ?`)
      .run(status, resolvedAt, ticketId);
  }

  setTicketChannelMessageId(ticketId: string, channelMessageId: string): void {
    this.db.prepare(`UPDATE approval_tickets SET channel_message_id = ? WHERE ticket_id = ?`)
      .run(channelMessageId, ticketId);
  }

  private mapTicketRow(row: any): ApprovalTicket {
    return {
      ticketId: String(row.ticket_id),
      runId: String(row.run_id),
      toolCallId: String(row.tool_call_id),
      toolName: String(row.tool_name),
      riskLevel: String(row.risk_level) as ApprovalTicket['riskLevel'],
      title: String(row.title),
      summary: String(row.summary),
      diffPreview: row.diff_preview ? String(row.diff_preview) : undefined,
      targetPath: row.target_path ? String(row.target_path) : undefined,
      expectedSha256: row.expected_sha256 ? String(row.expected_sha256) : undefined,
      argsJson: String(row.args_json),
      channel: String(row.channel) as ApprovalTicket['channel'],
      conversationId: String(row.conversation_id),
      approverId: String(row.approver_id),
      status: String(row.status) as ApprovalTicketStatus,
      channelMessageId: row.channel_message_id ? String(row.channel_message_id) : undefined,
      expiresAt: Number(row.expires_at),
      createdAt: Number(row.created_at),
      resolvedAt: row.resolved_at != null ? Number(row.resolved_at) : undefined,
    };
  }

  // ==================== Workspace Grants ====================

  upsertGrant(grant: WorkspaceGrant): void {
    this.db.prepare(`
      INSERT INTO workspace_grants (id, label, real_path, access, allow_in_owner_direct, allow_read_in_group, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(real_path) DO UPDATE SET
        label = excluded.label,
        access = excluded.access,
        allow_in_owner_direct = excluded.allow_in_owner_direct,
        allow_read_in_group = excluded.allow_read_in_group
    `).run(
      grant.id,
      grant.label,
      grant.realPath,
      grant.access,
      grant.allowInOwnerDirect ? 1 : 0,
      grant.allowReadInGroup ? 1 : 0,
      grant.createdAt,
    );
  }

  removeGrant(grantId: string): boolean {
    const res = this.db.prepare(`DELETE FROM workspace_grants WHERE id = ?`).run(grantId);
    return res.changes > 0;
  }

  listGrants(): WorkspaceGrant[] {
    const rows = this.db.prepare(`SELECT * FROM workspace_grants ORDER BY created_at ASC`).all();
    return rows.map((r) => ({
      id: String(r.id),
      label: String(r.label),
      realPath: String(r.real_path),
      access: String(r.access) as WorkspaceGrant['access'],
      allowInOwnerDirect: Number(r.allow_in_owner_direct) === 1,
      allowReadInGroup: Number(r.allow_read_in_group) === 1,
      createdAt: Number(r.created_at),
    }));
  }

  // ==================== File Snapshots ====================

  saveSnapshot(snapshot: FileSnapshot): void {
    this.db.prepare(`
      INSERT INTO file_snapshots (snapshot_id, run_id, grant_id, target_path, operation, backup_path, sha256_before, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      snapshot.snapshotId,
      snapshot.runId ?? null,
      snapshot.grantId,
      snapshot.targetPath,
      snapshot.operation,
      snapshot.backupPath ?? null,
      snapshot.sha256Before ?? null,
      snapshot.createdAt,
    );
  }

  getSnapshot(snapshotId: string): FileSnapshot | null {
    const row = this.db.prepare(`SELECT * FROM file_snapshots WHERE snapshot_id = ?`).get(snapshotId);
    if (!row) return null;
    return {
      snapshotId: String(row.snapshot_id),
      runId: row.run_id ? String(row.run_id) : undefined,
      grantId: String(row.grant_id),
      targetPath: String(row.target_path),
      operation: String(row.operation) as FileSnapshot['operation'],
      backupPath: row.backup_path ? String(row.backup_path) : undefined,
      sha256Before: row.sha256_before ? String(row.sha256_before) : undefined,
      createdAt: Number(row.created_at),
    };
  }

  listSnapshots(limit = 50): FileSnapshot[] {
    const rows = this.db.prepare(`SELECT * FROM file_snapshots ORDER BY created_at DESC LIMIT ?`).all(Math.max(1, limit));
    return rows.map((row) => ({
      snapshotId: String(row.snapshot_id),
      runId: row.run_id ? String(row.run_id) : undefined,
      grantId: String(row.grant_id),
      targetPath: String(row.target_path),
      operation: String(row.operation) as FileSnapshot['operation'],
      backupPath: row.backup_path ? String(row.backup_path) : undefined,
      sha256Before: row.sha256_before ? String(row.sha256_before) : undefined,
      createdAt: Number(row.created_at),
    }));
  }

  // ==================== Trash Items ====================

  saveTrashItem(item: TrashItem): void {
    this.db.prepare(`
      INSERT INTO trash_items (trash_id, grant_id, run_id, original_path, trash_path, size_bytes, sha256, status, deleted_at, expires_at, restored_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.trashId,
      item.grantId,
      item.runId ?? null,
      item.originalPath,
      item.trashPath,
      item.sizeBytes,
      item.sha256,
      item.status,
      item.deletedAt,
      item.expiresAt,
      item.restoredAt ?? null,
    );
  }

  getTrashItem(trashId: string): TrashItem | null {
    const row = this.db.prepare(`SELECT * FROM trash_items WHERE trash_id = ?`).get(trashId);
    return row ? this.mapTrashRow(row) : null;
  }

  listTrashItems(grantId?: string, opts?: { includeResolved?: boolean; limit?: number }): TrashItem[] {
    const limit = Math.max(1, opts?.limit ?? 100);
    const includeResolved = opts?.includeResolved === true;
    const where: string[] = [];
    const params: any[] = [];
    if (grantId) {
      where.push('grant_id = ?');
      params.push(grantId);
    }
    if (!includeResolved) {
      where.push(`status = 'active'`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM trash_items ${whereSql} ORDER BY deleted_at DESC LIMIT ?`)
      .all(...params, limit);
    return rows.map((r) => this.mapTrashRow(r));
  }

  updateTrashStatus(trashId: string, status: TrashItem['status'], restoredAt?: number): void {
    this.db.prepare(`UPDATE trash_items SET status = ?, restored_at = ? WHERE trash_id = ?`)
      .run(status, restoredAt ?? null, trashId);
  }

  private mapTrashRow(row: any): TrashItem {
    return {
      trashId: String(row.trash_id),
      grantId: String(row.grant_id),
      runId: row.run_id ? String(row.run_id) : undefined,
      originalPath: String(row.original_path),
      trashPath: String(row.trash_path),
      sizeBytes: Number(row.size_bytes),
      sha256: String(row.sha256),
      status: String(row.status) as TrashItem['status'],
      deletedAt: Number(row.deleted_at),
      expiresAt: Number(row.expires_at),
      restoredAt: row.restored_at != null ? Number(row.restored_at) : undefined,
    };
  }

  // ==================== Memories ====================

  upsertMemory(input: {
    scopeKind: MemoryScopeKind;
    scopeId: string;
    category: string;
    content: string;
    sourceRef?: string;
    now?: number;
  }): MemoryRecord {
    const scopeKind = input.scopeKind;
    const scopeId = String(input.scopeId || 'default').trim() || 'default';
    const category = String(input.category || 'fact').trim() || 'fact';
    const content = String(input.content || '').trim();
    const now = input.now ?? Date.now();
    const contentHash = crypto
      .createHash('sha256')
      .update(`${scopeKind}:${scopeId}:${content}`)
      .digest('hex');

    this.db.prepare(`
      INSERT INTO memories (scope_kind, scope_id, category, content, source_ref, content_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(content_hash) DO UPDATE SET
        category = excluded.category,
        source_ref = COALESCE(excluded.source_ref, memories.source_ref),
        updated_at = excluded.updated_at
    `).run(scopeKind, scopeId, category, content, input.sourceRef ?? null, contentHash, now, now);

    const row = this.db.prepare(`SELECT * FROM memories WHERE content_hash = ?`).get(contentHash);
    return this.mapMemoryRow(row);
  }

  listMemories(filter?: { scopeKind?: string; scopeId?: string; limit?: number }): MemoryRecord[] {
    const limit = Math.max(1, filter?.limit ?? 100);
    const where: string[] = [];
    const params: any[] = [];
    if (filter?.scopeKind) {
      where.push('scope_kind = ?');
      params.push(filter.scopeKind);
    }
    if (filter?.scopeId) {
      where.push('scope_id = ?');
      params.push(filter.scopeId);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM memories ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(...params, limit);
    return rows.map((r) => this.mapMemoryRow(r));
  }

  deleteMemory(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM memories WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  private mapMemoryRow(row: any): MemoryRecord {
    return {
      id: Number(row.id),
      scopeKind: String(row.scope_kind) as MemoryScopeKind,
      scopeId: String(row.scope_id),
      category: String(row.category),
      content: String(row.content),
      sourceRef: row.source_ref ? String(row.source_ref) : undefined,
      contentHash: String(row.content_hash),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ==================== Plugin States ====================

  upsertPluginState(record: PluginStateRecord): void {
    this.db.prepare(`
      INSERT INTO plugin_states (plugin_id, version, enabled, fault_count, disabled_reason, installed_from, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(plugin_id) DO UPDATE SET
        version = excluded.version,
        enabled = excluded.enabled,
        fault_count = excluded.fault_count,
        disabled_reason = excluded.disabled_reason,
        installed_from = excluded.installed_from,
        updated_at = excluded.updated_at
    `).run(
      record.pluginId,
      record.version,
      record.enabled ? 1 : 0,
      Math.max(0, Math.floor(record.faultCount)),
      record.disabledReason ?? null,
      record.installedFrom,
      record.updatedAt,
    );
  }

  getPluginState(pluginId: string): PluginStateRecord | null {
    const row = this.db.prepare(`SELECT * FROM plugin_states WHERE plugin_id = ?`).get(pluginId);
    return row ? this.mapPluginStateRow(row) : null;
  }

  listPluginStates(): PluginStateRecord[] {
    const rows = this.db.prepare(`SELECT * FROM plugin_states ORDER BY updated_at DESC`).all();
    return rows.map((r) => this.mapPluginStateRow(r));
  }

  recordPluginFault(pluginId: string, reason: string, maxFaults = 3, now = Date.now()): PluginStateRecord | null {
    const existing = this.getPluginState(pluginId);
    if (!existing) return null;
    const nextFaults = existing.faultCount + 1;
    const threshold = Math.max(1, Math.floor(maxFaults));
    const shouldDisable = nextFaults >= threshold;
    const next: PluginStateRecord = {
      ...existing,
      faultCount: nextFaults,
      enabled: shouldDisable ? false : existing.enabled,
      disabledReason: shouldDisable ? reason : existing.disabledReason,
      updatedAt: now,
    };
    this.upsertPluginState(next);
    return next;
  }

  resetPluginFaults(pluginId: string, enabled?: boolean, now = Date.now()): void {
    const existing = this.getPluginState(pluginId);
    if (!existing) return;
    this.upsertPluginState({
      ...existing,
      enabled: enabled ?? existing.enabled,
      faultCount: 0,
      disabledReason: undefined,
      updatedAt: now,
    });
  }

  deletePluginState(pluginId: string): boolean {
    const res = this.db.prepare(`DELETE FROM plugin_states WHERE plugin_id = ?`).run(pluginId);
    return res.changes > 0;
  }

  private mapPluginStateRow(row: any): PluginStateRecord {
    return {
      pluginId: String(row.plugin_id),
      version: String(row.version),
      enabled: Number(row.enabled) === 1,
      faultCount: Number(row.fault_count || 0),
      disabledReason: row.disabled_reason ? String(row.disabled_reason) : undefined,
      installedFrom: String(row.installed_from) as PluginInstallSource,
      updatedAt: Number(row.updated_at),
    };
  }

  // ==================== Scheduled Tasks ====================

  upsertScheduledTask(task: ScheduledTaskRecord): void {
    this.db.prepare(`
      INSERT INTO scheduled_tasks (task_id, owner_plugin, kind, expr, payload_json, status, next_run_at, last_run_at, last_error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET
        owner_plugin = excluded.owner_plugin,
        kind = excluded.kind,
        expr = excluded.expr,
        payload_json = excluded.payload_json,
        status = excluded.status,
        next_run_at = excluded.next_run_at,
        last_run_at = excluded.last_run_at,
        last_error = excluded.last_error
    `).run(
      task.taskId,
      task.ownerPlugin ?? null,
      task.kind,
      task.expr,
      task.payloadJson,
      task.status,
      task.nextRunAt ?? null,
      task.lastRunAt ?? null,
      task.lastError ?? null,
      task.createdAt,
    );
  }

  listScheduledTasks(filter?: { ownerPlugin?: string; status?: string }): ScheduledTaskRecord[] {
    const where: string[] = [];
    const params: any[] = [];
    if (filter?.ownerPlugin) {
      where.push('owner_plugin = ?');
      params.push(filter.ownerPlugin);
    }
    if (filter?.status) {
      where.push('status = ?');
      params.push(filter.status);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM scheduled_tasks ${whereSql} ORDER BY created_at DESC`)
      .all(...params);
    return rows.map((r) => ({
      taskId: String(r.task_id),
      ownerPlugin: r.owner_plugin ? String(r.owner_plugin) : undefined,
      kind: String(r.kind) as ScheduledTaskRecord['kind'],
      expr: String(r.expr),
      payloadJson: String(r.payload_json),
      status: String(r.status) as ScheduledTaskRecord['status'],
      nextRunAt: r.next_run_at != null ? Number(r.next_run_at) : undefined,
      lastRunAt: r.last_run_at != null ? Number(r.last_run_at) : undefined,
      lastError: r.last_error ? String(r.last_error) : undefined,
      createdAt: Number(r.created_at),
    }));
  }

  updateScheduledTaskRun(
    taskId: string,
    patch: { status?: ScheduledTaskRecord['status']; nextRunAt?: number | null; lastRunAt?: number; lastError?: string | null },
  ): void {
    const existing = this.db.prepare(`SELECT * FROM scheduled_tasks WHERE task_id = ?`).get(taskId);
    if (!existing) return;
    this.db.prepare(`
      UPDATE scheduled_tasks
      SET status = ?, next_run_at = ?, last_run_at = ?, last_error = ?
      WHERE task_id = ?
    `).run(
      patch.status ?? String(existing.status),
      patch.nextRunAt === undefined ? existing.next_run_at : patch.nextRunAt,
      patch.lastRunAt ?? existing.last_run_at,
      patch.lastError === undefined ? existing.last_error : patch.lastError,
      taskId,
    );
  }

  deleteScheduledTasksByPlugin(pluginId: string): number {
    const res = this.db.prepare(`DELETE FROM scheduled_tasks WHERE owner_plugin = ?`).run(pluginId);
    return res.changes;
  }
}
