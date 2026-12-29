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
  ChatSessionMessage,
  ChatSessionRecord,
  FileSnapshot,
  MemoryChannel,
  MemoryRecord,
  MemoryScopeKind,
  ModerationBlacklistEntry,
  ModerationWordRule,
  MonitorChannelStat,
  MonitorConversationStat,
  MonitorDailyBucket,
  MonitorHourlyBucket,
  MonitorQueryOptions,
  MonitorSummary,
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
  channel         TEXT NOT NULL DEFAULT 'global',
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

CREATE TABLE IF NOT EXISTS moderation_rules (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  channel         TEXT NOT NULL DEFAULT 'global',
  scope_id        TEXT NOT NULL DEFAULT 'global',
  keyword         TEXT NOT NULL,
  score           INTEGER NOT NULL DEFAULT 100,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  UNIQUE(channel, scope_id, keyword)
);

CREATE TABLE IF NOT EXISTS moderation_blacklist (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  channel         TEXT NOT NULL DEFAULT 'global',
  scope_id        TEXT NOT NULL DEFAULT 'global',
  user_id         TEXT NOT NULL,
  reason          TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  UNIQUE(channel, scope_id, user_id)
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  session_id      TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  origin          TEXT NOT NULL DEFAULT 'local-webui',
  channel         TEXT NOT NULL DEFAULT 'local-webui',
  title_auto      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id      TEXT NOT NULL,
  role            TEXT NOT NULL,
  text            TEXT NOT NULL,
  run_id          TEXT,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, id);

CREATE INDEX IF NOT EXISTS idx_agent_steps_run_id ON agent_steps(run_id);
CREATE INDEX IF NOT EXISTS idx_approval_tickets_run_id ON approval_tickets(run_id);
CREATE INDEX IF NOT EXISTS idx_approval_tickets_status ON approval_tickets(status);
CREATE INDEX IF NOT EXISTS idx_trash_items_grant_status ON trash_items(grant_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_runs_started_at ON agent_runs(started_at);
CREATE INDEX IF NOT EXISTS idx_mod_rules_scope ON moderation_rules(channel, scope_id, active);
CREATE INDEX IF NOT EXISTS idx_mod_blacklist_scope ON moderation_blacklist(channel, scope_id, active);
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
    this.migrateSchema();
  }

  private migrateSchema(): void {
    const cols = this.db.prepare(`PRAGMA table_info(memories)`).all();
    const hasChannel = cols.some((c: any) => String(c.name) === 'channel');
    if (!hasChannel) {
      this.db.exec(`ALTER TABLE memories ADD COLUMN channel TEXT NOT NULL DEFAULT 'global';`);
    }
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_scope ON memories(channel, scope_kind, scope_id);`);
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

  listRuns(limit = 50, channel?: string): StoredRunRow[] {
    const max = Math.max(1, limit);
    const ch = String(channel || '').trim();
    const rows = ch
      ? this.db.prepare(`SELECT * FROM agent_runs WHERE channel = ? ORDER BY started_at DESC LIMIT ?`).all(ch, max)
      : this.db.prepare(`SELECT * FROM agent_runs ORDER BY started_at DESC LIMIT ?`).all(max);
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
    channel?: MemoryChannel;
    scopeKind: MemoryScopeKind;
    scopeId: string;
    category: string;
    content: string;
    sourceRef?: string;
    now?: number;
  }): MemoryRecord {
    const scopeKind = input.scopeKind;
    const channel: MemoryChannel = input.channel
      ? input.channel
      : (scopeKind === 'global' ? 'global' : 'local-webui');
    const scopeId = String(input.scopeId || 'default').trim() || 'default';
    const category = String(input.category || 'fact').trim() || 'fact';
    const content = String(input.content || '').trim();
    const now = input.now ?? Date.now();
    const contentHash = crypto
      .createHash('sha256')
      .update(`${channel}:${scopeKind}:${scopeId}:${content}`)
      .digest('hex');

    this.db.prepare(`
      INSERT INTO memories (channel, scope_kind, scope_id, category, content, source_ref, content_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(content_hash) DO UPDATE SET
        category = excluded.category,
        source_ref = COALESCE(excluded.source_ref, memories.source_ref),
        updated_at = excluded.updated_at
    `).run(channel, scopeKind, scopeId, category, content, input.sourceRef ?? null, contentHash, now, now);

    const row = this.db.prepare(`SELECT * FROM memories WHERE content_hash = ?`).get(contentHash);
    return this.mapMemoryRow(row);
  }

  listMemories(filter?: { channel?: string; scopeKind?: string; scopeId?: string; query?: string; limit?: number; offset?: number }): MemoryRecord[] {
    const limit = Math.max(1, Math.min(500, filter?.limit ?? 100));
    const offset = Math.max(0, Math.floor(filter?.offset ?? 0));
    const where: string[] = [];
    const params: any[] = [];
    if (filter?.channel) {
      where.push('channel = ?');
      params.push(filter.channel);
    }
    if (filter?.scopeKind) {
      where.push('scope_kind = ?');
      params.push(filter.scopeKind);
    }
    if (filter?.scopeId) {
      where.push('scope_id = ?');
      params.push(filter.scopeId);
    }
    if (filter?.query && filter.query.trim()) {
      const q = `%${filter.query.trim()}%`;
      where.push('(content LIKE ? OR category LIKE ? OR scope_id LIKE ? OR channel LIKE ?)');
      params.push(q, q, q, q);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM memories ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);
    return rows.map((r) => this.mapMemoryRow(r));
  }

  countMemories(filter?: { channel?: string; scopeKind?: string; scopeId?: string; query?: string }): number {
    const where: string[] = [];
    const params: any[] = [];
    if (filter?.channel) {
      where.push('channel = ?');
      params.push(filter.channel);
    }
    if (filter?.scopeKind) {
      where.push('scope_kind = ?');
      params.push(filter.scopeKind);
    }
    if (filter?.scopeId) {
      where.push('scope_id = ?');
      params.push(filter.scopeId);
    }
    if (filter?.query && filter.query.trim()) {
      const q = `%${filter.query.trim()}%`;
      where.push('(content LIKE ? OR category LIKE ? OR scope_id LIKE ? OR channel LIKE ?)');
      params.push(q, q, q, q);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM memories ${whereSql}`)
      .get(...params);
    return Number(row?.cnt || 0);
  }

  // ==================== Monitor Aggregations ====================

  getMonitorSummary(options?: MonitorQueryOptions): MonitorSummary {
    const priceIn = Number.isFinite(options?.priceInputPerM) ? Math.max(0, Number(options!.priceInputPerM)) : 2;
    const priceOut = Number.isFinite(options?.priceOutputPerM) ? Math.max(0, Number(options!.priceOutputPerM)) : 3;
    const priceCache = Number.isFinite(options?.priceCachePerM) ? Math.max(0, Number(options!.priceCachePerM)) : 0.2;

    const where: string[] = [];
    const params: any[] = [];
    if (options?.startMs != null && Number.isFinite(options.startMs)) {
      where.push('started_at >= ?');
      params.push(Math.floor(options.startMs));
    }
    if (options?.endMs != null && Number.isFinite(options.endMs)) {
      where.push('started_at <= ?');
      params.push(Math.floor(options.endMs));
    }
    if (options?.channel && options.channel.trim()) {
      where.push('channel = ?');
      params.push(options.channel.trim());
    }
    if (options?.conversationId && options.conversationId.trim()) {
      where.push('conversation_id = ?');
      params.push(options.conversationId.trim());
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM agent_runs ${whereSql} ORDER BY started_at DESC`)
      .all(...params);

    const calcCost = (tIn: number, tOut: number, tCache: number): number => {
      const cached = Math.min(Math.max(0, tCache), Math.max(0, tIn));
      const nonCached = Math.max(0, tIn - cached);
      return (nonCached * priceIn + cached * priceCache + Math.max(0, tOut) * priceOut) / 1_000_000;
    };

    const percentile = (sorted: number[], p: number): number => {
      if (sorted.length === 0) return 0;
      const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
      return Math.round(sorted[idx]);
    };

    const tz = process.env.PINOBOT_TZ || process.env.TZ || 'Asia/Shanghai';
    const formatLocalParts = (ms: number): { date: string; hour: string } => {
      try {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          hour12: false,
        }).formatToParts(new Date(ms));
        const map: Record<string, string> = {};
        for (const p of parts) map[p.type] = p.value;
        if (map.year && map.month && map.day && map.hour) {
          const hh = map.hour === '24' ? '00' : map.hour;
          return { date: `${map.year}-${map.month}-${map.day}`, hour: `${hh}:00` };
        }
      } catch {
        // fallback below
      }
      const d = new Date(ms);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      return { date: `${y}-${m}-${day}`, hour: `${hh}:00` };
    };

    const isFailed = (status: string): boolean =>
      status === 'failed' || status === 'aborted_conflict' || status === 'expired' || status === 'rejected';

    let completedRuns = 0;
    let failedRuns = 0;
    let waitingApprovalRuns = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    let cacheTokens = 0;
    const latencies: number[] = [];

    const dailyMap = new Map<string, MonitorDailyBucket>();
    const hourlyMap = new Map<string, MonitorHourlyBucket>();
    for (let h = 0; h < 24; h += 1) {
      const hKey = `${String(h).padStart(2, '0')}:00`;
      hourlyMap.set(hKey, {
        hour: hKey,
        totalRuns: 0,
        completedRuns: 0,
        failedRuns: 0,
        tokensIn: 0,
        tokensOut: 0,
        cacheTokens: 0,
        estimatedCostCny: 0,
      });
    }
    const channelMap = new Map<string, MonitorChannelStat>();
    const convMap = new Map<string, { stat: MonitorConversationStat; latSum: number; latCnt: number }>();

    const recentRuns: MonitorSummary['recentRuns'] = [];

    for (const r of rows) {
      const status = String(r.status || '');
      const ch = String(r.channel || 'local-webui');
      const convId = String(r.conversation_id || '');
      const tIn = Math.max(0, Number(r.tokens_in || 0));
      const tOut = Math.max(0, Number(r.tokens_out || 0));
      const tCache = Math.max(0, Number(r.cache_tokens || 0));
      const startedAt = Number(r.started_at || 0);
      const endedAt = r.ended_at != null ? Number(r.ended_at) : 0;
      const durationMs = endedAt > startedAt ? endedAt - startedAt : 0;

      tokensIn += tIn;
      tokensOut += tOut;
      cacheTokens += tCache;

      const failed = isFailed(status);
      if (status === 'completed') completedRuns += 1;
      else if (status === 'awaiting_approval') waitingApprovalRuns += 1;
      else if (failed) failedRuns += 1;

      if (durationMs > 0) latencies.push(durationMs);

      const { date: dateKey, hour: hourKey } = formatLocalParts(startedAt);
      const rowCost = calcCost(tIn, tOut, tCache);
      let dBucket = dailyMap.get(dateKey);
      if (!dBucket) {
        dBucket = {
          date: dateKey,
          totalRuns: 0,
          completedRuns: 0,
          failedRuns: 0,
          tokensIn: 0,
          tokensOut: 0,
          cacheTokens: 0,
          estimatedCostCny: 0,
        };
        dailyMap.set(dateKey, dBucket);
      }
      dBucket.totalRuns += 1;
      if (status === 'completed') dBucket.completedRuns += 1;
      else if (failed) dBucket.failedRuns += 1;
      dBucket.tokensIn += tIn;
      dBucket.tokensOut += tOut;
      dBucket.cacheTokens += tCache;
      dBucket.estimatedCostCny += rowCost;

      const hBucket = hourlyMap.get(hourKey);
      if (hBucket) {
        hBucket.totalRuns += 1;
        if (status === 'completed') hBucket.completedRuns += 1;
        else if (failed) hBucket.failedRuns += 1;
        hBucket.tokensIn += tIn;
        hBucket.tokensOut += tOut;
        hBucket.cacheTokens += tCache;
        hBucket.estimatedCostCny += rowCost;
      }

      let cStat = channelMap.get(ch);
      if (!cStat) {
        cStat = {
          channel: ch,
          totalRuns: 0,
          completedRuns: 0,
          failedRuns: 0,
          tokensIn: 0,
          tokensOut: 0,
          cacheTokens: 0,
          cacheHitRate: 0,
        };
        channelMap.set(ch, cStat);
      }
      cStat.totalRuns += 1;
      if (status === 'completed') cStat.completedRuns += 1;
      else if (failed) cStat.failedRuns += 1;
      cStat.tokensIn += tIn;
      cStat.tokensOut += tOut;
      cStat.cacheTokens += tCache;

      const convKey = `${ch}:${convId}`;
      let convEntry = convMap.get(convKey);
      if (!convEntry) {
        convEntry = {
          stat: {
            channel: ch,
            conversationId: convId,
            totalRuns: 0,
            completedRuns: 0,
            failedRuns: 0,
            tokensIn: 0,
            tokensOut: 0,
            cacheTokens: 0,
            cacheHitRate: 0,
            avgLatencyMs: 0,
          },
          latSum: 0,
          latCnt: 0,
        };
        convMap.set(convKey, convEntry);
      }
      convEntry.stat.totalRuns += 1;
      if (status === 'completed') convEntry.stat.completedRuns += 1;
      else if (failed) convEntry.stat.failedRuns += 1;
      convEntry.stat.tokensIn += tIn;
      convEntry.stat.tokensOut += tOut;
      convEntry.stat.cacheTokens += tCache;
      if (durationMs > 0) {
        convEntry.latSum += durationMs;
        convEntry.latCnt += 1;
      }

      if (recentRuns.length < 30) {
        recentRuns.push({
          runId: String(r.run_id),
          channel: ch,
          conversationId: convId,
          origin: String(r.origin || ''),
          status,
          tokensIn: tIn,
          tokensOut: tOut,
          cacheTokens: tCache,
          durationMs,
          error: r.error ? String(r.error) : undefined,
          startedAt,
        });
      }
    }

    const totalRuns = rows.length;
    latencies.sort((a, b) => a - b);
    const avgLatencyMs = latencies.length > 0
      ? Math.round(latencies.reduce((acc, v) => acc + v, 0) / latencies.length)
      : 0;

    const byChannel = Array.from(channelMap.values())
      .map((s) => ({ ...s, cacheHitRate: s.tokensIn > 0 ? s.cacheTokens / s.tokensIn : 0 }))
      .sort((a, b) => b.totalRuns - a.totalRuns);

    const byConversation = Array.from(convMap.values())
      .map((e) => ({
        ...e.stat,
        cacheHitRate: e.stat.tokensIn > 0 ? e.stat.cacheTokens / e.stat.tokensIn : 0,
        avgLatencyMs: e.latCnt > 0 ? Math.round(e.latSum / e.latCnt) : 0,
      }))
      .sort((a, b) => b.totalRuns - a.totalRuns);

    // 补齐区间内 0 调用连续日期，防止趋势图只剩孤点
    if (options?.startMs != null && Number.isFinite(options.startMs)) {
      const rangeStart = Math.floor(options.startMs);
      const rangeEnd = options.endMs != null && Number.isFinite(options.endMs)
        ? Math.floor(options.endMs)
        : Date.now();
      const spanDays = Math.floor((rangeEnd - rangeStart) / 86_400_000);
      if (spanDays >= 0 && spanDays <= 90) {
        for (let cursor = rangeStart; cursor <= rangeEnd + 3_600_000; cursor += 86_400_000) {
          const dk = formatLocalParts(Math.min(cursor, rangeEnd)).date;
          if (!dailyMap.has(dk)) {
            dailyMap.set(dk, {
              date: dk,
              totalRuns: 0,
              completedRuns: 0,
              failedRuns: 0,
              tokensIn: 0,
              tokensOut: 0,
              cacheTokens: 0,
              estimatedCostCny: 0,
            });
          }
          if (cursor > rangeEnd) break;
        }
      }
    }

    const daily = Array.from(dailyMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({ ...d, estimatedCostCny: Number(d.estimatedCostCny.toFixed(6)) }));

    const hourly = Array.from(hourlyMap.values())
      .sort((a, b) => a.hour.localeCompare(b.hour))
      .map((h) => ({ ...h, estimatedCostCny: Number(h.estimatedCostCny.toFixed(6)) }));

    const settledRuns = completedRuns + failedRuns;
    return {
      totalRuns,
      completedRuns,
      failedRuns,
      waitingApprovalRuns,
      successRate: settledRuns > 0 ? completedRuns / settledRuns : (totalRuns > 0 ? 1 : 0),
      failRate: settledRuns > 0 ? failedRuns / settledRuns : 0,
      tokensIn,
      tokensOut,
      cacheTokens,
      cacheHitRate: tokensIn > 0 ? cacheTokens / tokensIn : 0,
      estimatedCostCny: Number(calcCost(tokensIn, tokensOut, cacheTokens).toFixed(6)),
      avgLatencyMs,
      latencyP50Ms: percentile(latencies, 50),
      latencyP95Ms: percentile(latencies, 95),
      latencyP99Ms: percentile(latencies, 99),
      daily,
      hourly,
      byChannel,
      byConversation,
      recentRuns,
    };
  }

  deleteMemory(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM memories WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  private mapMemoryRow(row: any): MemoryRecord {
    return {
      id: Number(row.id),
      channel: String(row.channel || 'global') as MemoryChannel,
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

  // ==================== Moderation Rules & Blacklist ====================

  upsertModerationRule(input: {
    channel?: MemoryChannel;
    scopeId?: string;
    keyword: string;
    score?: number;
    active?: boolean;
    now?: number;
  }): ModerationWordRule {
    const channel: MemoryChannel = input.channel || 'global';
    const scopeId = String(input.scopeId || 'global').trim() || 'global';
    const keyword = String(input.keyword || '').trim();
    const score = Math.max(1, Math.min(1000, Math.floor(Number(input.score ?? 100))));
    const active = input.active !== false ? 1 : 0;
    const now = input.now ?? Date.now();
    this.db.prepare(`
      INSERT INTO moderation_rules (channel, scope_id, keyword, score, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel, scope_id, keyword) DO UPDATE SET
        score = excluded.score,
        active = excluded.active
    `).run(channel, scopeId, keyword, score, active, now);
    const row = this.db
      .prepare(`SELECT * FROM moderation_rules WHERE channel = ? AND scope_id = ? AND keyword = ?`)
      .get(channel, scopeId, keyword);
    return {
      id: Number(row.id),
      channel: String(row.channel) as MemoryChannel,
      scopeId: String(row.scope_id),
      keyword: String(row.keyword),
      score: Number(row.score),
      active: Number(row.active) === 1,
      createdAt: Number(row.created_at),
    };
  }

  listModerationRules(filter?: { channel?: string; scopeId?: string; includeGlobal?: boolean; activeOnly?: boolean }): ModerationWordRule[] {
    const where: string[] = [];
    const params: any[] = [];
    if (filter?.activeOnly !== false) where.push('active = 1');
    if (filter?.channel && filter.includeGlobal) {
      where.push('(channel = ? OR channel = ?)');
      params.push(filter.channel, 'global');
    } else if (filter?.channel) {
      where.push('channel = ?');
      params.push(filter.channel);
    }
    if (filter?.scopeId && filter.includeGlobal) {
      where.push('(scope_id = ? OR scope_id = ?)');
      params.push(filter.scopeId, 'global');
    } else if (filter?.scopeId) {
      where.push('scope_id = ?');
      params.push(filter.scopeId);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM moderation_rules ${whereSql} ORDER BY score DESC, id DESC`).all(...params);
    return rows.map((r: any) => ({
      id: Number(r.id),
      channel: String(r.channel) as MemoryChannel,
      scopeId: String(r.scope_id),
      keyword: String(r.keyword),
      score: Number(r.score),
      active: Number(r.active) === 1,
      createdAt: Number(r.created_at),
    }));
  }

  deleteModerationRule(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM moderation_rules WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  upsertBlacklist(input: {
    channel?: MemoryChannel;
    scopeId?: string;
    userId: string;
    reason?: string;
    active?: boolean;
    now?: number;
  }): ModerationBlacklistEntry {
    const channel: MemoryChannel = input.channel || 'global';
    const scopeId = String(input.scopeId || 'global').trim() || 'global';
    const userId = String(input.userId || '').trim();
    const reason = input.reason ? String(input.reason).trim() : null;
    const active = input.active !== false ? 1 : 0;
    const now = input.now ?? Date.now();
    this.db.prepare(`
      INSERT INTO moderation_blacklist (channel, scope_id, user_id, reason, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel, scope_id, user_id) DO UPDATE SET
        reason = excluded.reason,
        active = excluded.active
    `).run(channel, scopeId, userId, reason, active, now);
    const row = this.db
      .prepare(`SELECT * FROM moderation_blacklist WHERE channel = ? AND scope_id = ? AND user_id = ?`)
      .get(channel, scopeId, userId);
    return {
      id: Number(row.id),
      channel: String(row.channel) as MemoryChannel,
      scopeId: String(row.scope_id),
      userId: String(row.user_id),
      reason: row.reason ? String(row.reason) : undefined,
      active: Number(row.active) === 1,
      createdAt: Number(row.created_at),
    };
  }

  listBlacklist(filter?: { channel?: string; scopeId?: string; includeGlobal?: boolean; activeOnly?: boolean }): ModerationBlacklistEntry[] {
    const where: string[] = [];
    const params: any[] = [];
    if (filter?.activeOnly !== false) where.push('active = 1');
    if (filter?.channel && filter.includeGlobal) {
      where.push('(channel = ? OR channel = ?)');
      params.push(filter.channel, 'global');
    } else if (filter?.channel) {
      where.push('channel = ?');
      params.push(filter.channel);
    }
    if (filter?.scopeId && filter.includeGlobal) {
      where.push('(scope_id = ? OR scope_id = ?)');
      params.push(filter.scopeId, 'global');
    } else if (filter?.scopeId) {
      where.push('scope_id = ?');
      params.push(filter.scopeId);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM moderation_blacklist ${whereSql} ORDER BY id DESC`).all(...params);
    return rows.map((r: any) => ({
      id: Number(r.id),
      channel: String(r.channel) as MemoryChannel,
      scopeId: String(r.scope_id),
      userId: String(r.user_id),
      reason: r.reason ? String(r.reason) : undefined,
      active: Number(r.active) === 1,
      createdAt: Number(r.created_at),
    }));
  }

  deleteBlacklist(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM moderation_blacklist WHERE id = ?`).run(id);
    return res.changes > 0;
  }

  // ==================== Chat Sessions (控制台多会话分栏) ====================

  createChatSession(input?: {
    sessionId?: string;
    title?: string;
    origin?: string;
    channel?: string;
    now?: number;
  }): ChatSessionRecord {
    const now = input?.now ?? Date.now();
    const sessionId = (input?.sessionId && input.sessionId.trim())
      || `cs_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const title = (input?.title && input.title.trim()) || '新对话';
    const origin = (input?.origin && input.origin.trim()) || 'local-webui';
    const channel = (input?.channel && input.channel.trim()) || 'local-webui';
    this.db.prepare(`
      INSERT INTO chat_sessions (session_id, title, origin, channel, title_auto, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?)
    `).run(sessionId, title, origin, channel, now, now);
    return { sessionId, title, origin, channel, titleAuto: false, createdAt: now, updatedAt: now };
  }

  listChatSessions(limit = 50): ChatSessionRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM chat_sessions ORDER BY updated_at DESC LIMIT ?`)
      .all(Math.max(1, limit));
    return rows.map((r: any) => ({
      sessionId: String(r.session_id),
      title: String(r.title),
      origin: String(r.origin),
      channel: String(r.channel),
      titleAuto: Number(r.title_auto) === 1,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  getChatSession(sessionId: string): ChatSessionRecord | null {
    const r: any = this.db.prepare(`SELECT * FROM chat_sessions WHERE session_id = ?`).get(sessionId);
    if (!r) return null;
    return {
      sessionId: String(r.session_id),
      title: String(r.title),
      origin: String(r.origin),
      channel: String(r.channel),
      titleAuto: Number(r.title_auto) === 1,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  updateChatSession(
    sessionId: string,
    patch: { title?: string; titleAuto?: boolean; origin?: string; channel?: string; updatedAt?: number },
  ): ChatSessionRecord | null {
    const cur = this.getChatSession(sessionId);
    if (!cur) return null;
    const title = patch.title !== undefined ? (String(patch.title).trim().slice(0, 40) || cur.title) : cur.title;
    const titleAuto = patch.titleAuto !== undefined ? (patch.titleAuto ? 1 : 0) : (cur.titleAuto ? 1 : 0);
    const origin = patch.origin ?? cur.origin;
    const channel = patch.channel ?? cur.channel;
    const updatedAt = patch.updatedAt ?? Date.now();
    this.db.prepare(`
      UPDATE chat_sessions
      SET title = ?, title_auto = ?, origin = ?, channel = ?, updated_at = ?
      WHERE session_id = ?
    `).run(title, titleAuto, origin, channel, updatedAt, sessionId);
    return { sessionId, title, origin, channel, titleAuto: titleAuto === 1, createdAt: cur.createdAt, updatedAt };
  }

  deleteChatSession(sessionId: string): boolean {
    this.db.prepare(`DELETE FROM chat_messages WHERE session_id = ?`).run(sessionId);
    const res = this.db.prepare(`DELETE FROM chat_sessions WHERE session_id = ?`).run(sessionId);
    return res.changes > 0;
  }

  appendChatMessage(input: {
    sessionId: string;
    role: 'user' | 'assistant' | 'system';
    text: string;
    runId?: string;
    now?: number;
  }): ChatSessionMessage {
    const now = input.now ?? Date.now();
    const res = this.db.prepare(`
      INSERT INTO chat_messages (session_id, role, text, run_id, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(input.sessionId, input.role, String(input.text || ''), input.runId ?? null, now);
    this.db.prepare(`UPDATE chat_sessions SET updated_at = ? WHERE session_id = ?`).run(now, input.sessionId);
    return {
      id: Number(res.lastInsertRowid),
      sessionId: input.sessionId,
      role: input.role,
      text: String(input.text || ''),
      runId: input.runId,
      createdAt: now,
    };
  }

  listChatMessages(sessionId: string, limit = 100): ChatSessionMessage[] {
    const rows = this.db
      .prepare(`SELECT * FROM chat_messages WHERE session_id = ? ORDER BY id ASC LIMIT ?`)
      .all(sessionId, Math.max(1, limit));
    return rows.map((r: any) => ({
      id: Number(r.id),
      sessionId: String(r.session_id),
      role: String(r.role) as ChatSessionMessage['role'],
      text: String(r.text),
      runId: r.run_id ? String(r.run_id) : undefined,
      createdAt: Number(r.created_at),
    }));
  }
}
