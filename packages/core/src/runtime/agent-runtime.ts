/**
 * PinoBot 有界多步 Agent 运行时（支持可持久化 Suspend/Resume、混合工具暂存配对、
 * Run 级污点自动提级审批、SQLite CAS 审批幂等与 expectedSha256 乐观锁）。
 */

import * as crypto from 'node:crypto';
import type { PinoSqliteStore } from '../db/sqlite-store';
import { detectUnverifiedActionClaim } from '../guards/action-guard';
import { BudgetGuard } from '../guards/budget-guard';
import type {
  AgentRunSnapshot,
  AgentRunStatus,
  AgentTool,
  ApprovalTicket,
  CanonicalSender,
  ChannelType,
  ChatMessage,
  LlmCaller,
  TokenUsage,
  ToolCall,
  ToolExecutionContext,
  ToolOrigin,
  ToolSchema,
  ToolTraceEntry,
} from '../types';

export interface StartRunInput {
  origin: ToolOrigin;
  channel: ChannelType;
  conversationId: string;
  sender: CanonicalSender;
  system: string;
  user: string;
  images?: string[];
  tools?: AgentTool[];
  maxRounds?: number;
  deadlineMs?: number;
  /** 指定审批人 ID（默认为发起人 sender.id） */
  approverId?: string;
  /** 审批单有效期（毫秒，默认 30 分钟） */
  approvalTtlMs?: number;
}

export interface AgentRunOutcome {
  runId: string;
  status: AgentRunStatus;
  replyText?: string;
  ticketIds?: string[];
  tickets?: ApprovalTicket[];
  tainted: boolean;
  rounds: number;
  usage: TokenUsage;
  traces: ToolTraceEntry[];
  error?: string;
}

export interface PinoAgentRuntimeOptions {
  store: PinoSqliteStore;
  llm: LlmCaller;
  /** 用于 Resume 时注册工具集合（确保跨重启重建 Runtime 后仍可找到对应工具） */
  tools?: AgentTool[];
  /** 可选：读取目标文件当前 SHA-256，用于乐观锁防挂起期间文件并发覆盖 */
  computeFileHash?: (targetPath: string) => Promise<string | null>;
  /** 可选：当日每会话 Token 预算硬上限（0 表示不限制） */
  dailyTokenLimit?: number;
  /** 默认最大轮次（默认 6） */
  defaultMaxRounds?: number;
  /** 默认执行超时（毫秒，默认 60000） */
  defaultDeadlineMs?: number;
  /** 审批单默认有效期（毫秒，默认 30 分钟） */
  defaultApprovalTtlMs?: number;
  /** 长任务拟人先回执（Ack-first）触发阈值（默认 5000ms） */
  ackThresholdMs?: number;
  onSlowRunAck?: (info: { runId: string; channel: ChannelType; conversationId: string; round: number }) => Promise<void> | void;
  setTimeoutFn?: (fn: () => void, ms: number) => any;
  clearTimeoutFn?: (handle: any) => void;
  now?: () => number;
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function toToolSchemas(tools: AgentTool[]): ToolSchema[] {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function parseArgs(raw: string): Record<string, any> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed };
  } catch {
    return { raw };
  }
}

function canonicalizeArgs(args: Record<string, any>): string {
  const keys = Object.keys(args || {}).sort();
  const sorted: Record<string, any> = {};
  for (const k of keys) sorted[k] = args[k];
  return JSON.stringify(sorted);
}

function mergeUsage(acc: TokenUsage, raw: any): void {
  if (!raw || typeof raw !== 'object') return;
  const prompt = Number(raw.prompt_tokens ?? 0) || 0;
  const completion = Number(raw.completion_tokens ?? 0) || 0;
  const total = Number(raw.total_tokens ?? (prompt + completion)) || 0;
  const cache = Number(
    raw.prompt_cache_hit_tokens
      ?? raw.prompt_tokens_details?.cached_tokens
      ?? raw.cached_tokens
      ?? raw.cache_read_input_tokens
      ?? 0,
  ) || 0;
  const reasoning = Number(raw.completion_tokens_details?.reasoning_tokens ?? 0) || 0;
  acc.promptTokens += prompt;
  acc.completionTokens += completion;
  acc.totalTokens += total;
  acc.cacheTokens += cache;
  if (reasoning > 0) acc.reasoningTokens = (acc.reasoningTokens || 0) + reasoning;
}

export class PinoAgentRuntime {
  private readonly store: PinoSqliteStore;
  private readonly llm: LlmCaller;
  private readonly budgetGuard: BudgetGuard;
  private readonly computeFileHash?: (targetPath: string) => Promise<string | null>;
  private readonly dailyTokenLimit: number;
  private readonly defaultMaxRounds: number;
  private readonly defaultDeadlineMs: number;
  private readonly defaultApprovalTtlMs: number;
  private readonly ackThresholdMs: number;
  private readonly onSlowRunAck?: PinoAgentRuntimeOptions['onSlowRunAck'];
  private readonly setTimeoutFn: (fn: () => void, ms: number) => any;
  private readonly clearTimeoutFn: (handle: any) => void;
  private readonly now: () => number;
  private readonly registry = new Map<string, AgentTool>();

  constructor(options: PinoAgentRuntimeOptions) {
    this.store = options.store;
    this.llm = options.llm;
    this.budgetGuard = new BudgetGuard(options.store);
    this.computeFileHash = options.computeFileHash;
    this.dailyTokenLimit = options.dailyTokenLimit ?? 0;
    this.defaultMaxRounds = Math.max(1, Math.min(12, options.defaultMaxRounds ?? 6));
    this.defaultDeadlineMs = Math.max(2000, options.defaultDeadlineMs ?? 60_000);
    this.defaultApprovalTtlMs = Math.max(1000, options.defaultApprovalTtlMs ?? 30 * 60_000);
    this.ackThresholdMs = Math.max(500, options.ackThresholdMs ?? 5_000);
    this.onSlowRunAck = options.onSlowRunAck;
    this.setTimeoutFn = options.setTimeoutFn || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn = options.clearTimeoutFn || ((handle) => clearTimeout(handle));
    this.now = options.now || (() => Date.now());
    if (Array.isArray(options.tools)) {
      for (const tool of options.tools) {
        this.registry.set(tool.name, tool);
      }
    }
  }

  registerTool(tool: AgentTool): void {
    this.registry.set(tool.name, tool);
  }

  private resolveToolMap(extraTools?: AgentTool[]): Map<string, AgentTool> {
    const map = new Map(this.registry);
    if (Array.isArray(extraTools)) {
      for (const t of extraTools) map.set(t.name, t);
    }
    return map;
  }

  private needsApproval(
    tool: AgentTool,
    args: Record<string, any>,
    ctx: ToolExecutionContext,
    tainted: boolean,
  ): boolean {
    if (tool.riskLevel === 'L2_WRITE_APPROVAL' || tool.riskLevel === 'L3_RESTRICTED') {
      return true;
    }
    if (tool.riskLevel === 'L1_WRITE_REVERSIBLE' && tainted) {
      // 污点自动提级（Taint Escalation）：读取过外部不可信内容后，L1 写操作强制升级审批
      return true;
    }
    if (typeof tool.requiresApproval === 'function' && tool.requiresApproval(args, ctx)) {
      return true;
    }
    return false;
  }

  private async runSingleTool(
    tool: AgentTool,
    args: Record<string, any>,
    callId: string,
    round: number,
    ctx: ToolExecutionContext,
    remainingMs: number,
  ): Promise<{ output: string; trace: ToolTraceEntry; ok: boolean }> {
    const startedAt = this.now();
    const timeoutMs = Math.max(500, Math.min(tool.timeoutMs ?? 15_000, Math.max(500, remainingMs)));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (timer.unref) timer.unref();

    try {
      const raw = await Promise.race([
        tool.execute(args, { ...ctx, signal: controller.signal }),
        new Promise<string>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error(`工具执行超时（>${timeoutMs}ms）`)), { once: true });
        }),
      ]);
      clearTimeout(timer);
      const output = String(raw ?? '').trim() || '(工具返回空内容)';
      const durationMs = Math.max(0, this.now() - startedAt);
      let ok = true;
      try {
        const parsed = JSON.parse(output);
        if (parsed && typeof parsed === 'object' && parsed.ok === false) ok = false;
      } catch {
        // 非 JSON 文本视为正常返回
      }
      const trace: ToolTraceEntry = {
        round,
        id: callId,
        name: tool.name,
        args,
        ok,
        durationMs,
        resultChars: output.length,
        resultSnippet: output.slice(0, 300),
      };
      this.store.appendStep({
        runId: ctx.runId,
        round,
        stepType: 'tool',
        toolName: tool.name,
        argsJson: JSON.stringify(args),
        resultSnippet: trace.resultSnippet,
        ok,
        durationMs,
        createdAt: this.now(),
      });
      return { output, trace, ok };
    } catch (err: any) {
      clearTimeout(timer);
      const errMsg = String(err?.message || err || 'tool-error');
      const output = JSON.stringify({ ok: false, error: errMsg });
      const durationMs = Math.max(0, this.now() - startedAt);
      const trace: ToolTraceEntry = {
        round,
        id: callId,
        name: tool.name,
        args,
        ok: false,
        durationMs,
        resultChars: output.length,
        resultSnippet: output.slice(0, 300),
        error: errMsg,
      };
      this.store.appendStep({
        runId: ctx.runId,
        round,
        stepType: 'tool',
        toolName: tool.name,
        argsJson: JSON.stringify(args),
        resultSnippet: trace.resultSnippet,
        ok: false,
        durationMs,
        error: errMsg,
        createdAt: this.now(),
      });
      return { output, trace, ok: false };
    }
  }

  async startRun(input: StartRunInput): Promise<AgentRunOutcome> {
    const startedAt = this.now();
    const runId = newId('run');
    const maxRounds = Math.max(1, Math.min(12, input.maxRounds ?? this.defaultMaxRounds));
    const deadlineMs = Math.max(2000, input.deadlineMs ?? this.defaultDeadlineMs);
    const approvalTtlMs = Math.max(1000, input.approvalTtlMs ?? this.defaultApprovalTtlMs);
    // 若调用方显式传入 tools（如 SocialCoordinator 按角色/意图筛选后的子集），
    // startRun 只将筛选后的工具暴露给 LLM，避免 registry 中高危工具泄漏到模型 schema。
    const toolMap = Array.isArray(input.tools)
      ? new Map(input.tools.map((t) => [t.name, t]))
      : new Map(this.registry);
    const toolList = [...toolMap.values()];

    this.store.createRun({
      runId,
      status: 'running',
      origin: input.origin,
      channel: input.channel,
      conversationId: input.conversationId,
      senderId: input.sender.id,
      maxRounds,
      startedAt,
    });

    const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheTokens: 0 };
    const traces: ToolTraceEntry[] = [];

    // 日预算硬上限检查：超额降级为无工具单轮
    const budget = this.budgetGuard.check(input.channel, input.conversationId, this.dailyTokenLimit, startedAt);
    if (budget.degraded) {
      this.store.appendStep({
        runId,
        round: 0,
        stepType: 'guard',
        resultSnippet: `budget-degraded (${budget.usedTokens}/${budget.limitTokens})`,
        ok: true,
        durationMs: 0,
        createdAt: this.now(),
      });
      const llmRes = await this.llm({
        system: input.system,
        user: input.user,
        images: input.images,
      });
      mergeUsage(usage, llmRes.usage);
      const replyText = llmRes.ok ? String(llmRes.text || '').trim() : undefined;
      this.store.updateRun({
        runId,
        status: 'degraded',
        round: 1,
        tainted: false,
        snapshot: null,
        usage,
        error: llmRes.ok ? 'daily-budget-degraded' : llmRes.error,
        endedAt: this.now(),
      });
      return {
        runId,
        status: 'degraded',
        replyText,
        tainted: false,
        rounds: 1,
        usage,
        traces,
        error: llmRes.ok ? undefined : llmRes.error,
      };
    }

    const userMessage: ChatMessage = {
      role: 'user',
      content: input.user,
      images: input.images,
    };

    const snapshot: AgentRunSnapshot = {
      runId,
      version: 2,
      status: 'running',
      origin: input.origin,
      channel: input.channel,
      conversationId: input.conversationId,
      senderId: input.sender.id,
      senderRole: input.sender.role,
      system: input.system,
      round: 0,
      maxRounds,
      deadlineMs,
      messages: [userMessage],
      roundToolCalls: [],
      completedToolOutputs: {},
      pendingApprovalCallIds: [],
      taintedByUntrustedInput: false,
      repeatCallCount: 0,
      usage,
      updatedAt: startedAt,
    };

    return this.executeLoop(snapshot, toolMap, toolList, input.approverId || input.sender.id, approvalTtlMs, traces);
  }

  /**
   * 从审批单跨重启断点恢复执行：
   * 1. SQLite CAS 原子抢占（防并发连点重放与越权点击）；
   * 2. 若批准且有 expectedSha256，重新计算磁盘哈希执行乐观锁校验（防 Lost Update）；
   * 3. 混合工具场景下，凑齐本轮全部 tool_call_id 后再恢复下一轮 LLM 请求。
   */
  async resumeFromApproval(
    ticketId: string,
    decision: 'approved' | 'rejected',
    actorId: string,
  ): Promise<AgentRunOutcome> {
    const now = this.now();
    const claim = this.store.claimTicketDecision(ticketId, decision, actorId, now);
    if (!claim.claimed || !claim.ticket) {
      const existingRun = claim.ticket ? this.store.getRun(claim.ticket.runId) : null;
      return {
        runId: claim.ticket?.runId || '',
        status: existingRun?.status || (claim.reason === 'expired' ? 'expired' : 'failed'),
        tainted: existingRun?.tainted || false,
        rounds: existingRun?.round || 0,
        usage: existingRun?.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheTokens: 0 },
        traces: [],
        error: claim.reason || 'ticket-not-claimable',
      };
    }

    const ticket = claim.ticket;
    const runRow = this.store.getRun(ticket.runId);
    if (!runRow || !runRow.snapshot) {
      return {
        runId: ticket.runId,
        status: 'failed',
        tainted: runRow?.tainted || false,
        rounds: runRow?.round || 0,
        usage: runRow?.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheTokens: 0 },
        traces: [],
        error: 'run-snapshot-missing',
      };
    }

    const snapshot = runRow.snapshot;
    const toolMap = this.resolveToolMap();
    const toolList = [...toolMap.values()];
    const traces: ToolTraceEntry[] = [];

    this.store.appendStep({
      runId: snapshot.runId,
      round: snapshot.round,
      stepType: 'approval',
      toolName: ticket.toolName,
      resultSnippet: `ticket=${ticket.ticketId} decision=${decision} actor=${actorId}`,
      ok: true,
      durationMs: 0,
      createdAt: this.now(),
    });

    if (decision === 'rejected') {
      snapshot.completedToolOutputs[ticket.toolCallId] = JSON.stringify({
        ok: false,
        error: 'user_rejected',
        message: '用户拒绝了该操作的审批请求',
      });
    } else {
      // 批准前先做 expectedSha256 乐观锁二次校验（防等待审批期间文件被他人修改）
      if (ticket.expectedSha256 && ticket.targetPath && this.computeFileHash) {
        const currentHash = await this.computeFileHash(ticket.targetPath);
        if (currentHash !== ticket.expectedSha256) {
          this.store.markTicketStatus(ticket.ticketId, 'conflict', this.now());
          const conflictMsg = `文件在等待审批期间已被外部修改（乐观锁校验失败），已中止覆盖：${ticket.targetPath}`;
          this.store.appendStep({
            runId: snapshot.runId,
            round: snapshot.round,
            stepType: 'guard',
            toolName: ticket.toolName,
            resultSnippet: conflictMsg,
            ok: false,
            durationMs: 0,
            error: 'sha256-conflict',
            createdAt: this.now(),
          });
          snapshot.status = 'aborted_conflict';
          snapshot.updatedAt = this.now();
          this.store.updateRun({
            runId: snapshot.runId,
            status: 'aborted_conflict',
            round: snapshot.round,
            tainted: snapshot.taintedByUntrustedInput,
            snapshot,
            usage: snapshot.usage,
            error: 'sha256-conflict',
            endedAt: this.now(),
          });
          return {
            runId: snapshot.runId,
            status: 'aborted_conflict',
            replyText: conflictMsg,
            tainted: snapshot.taintedByUntrustedInput,
            rounds: snapshot.round,
            usage: snapshot.usage,
            traces,
            error: 'sha256-conflict',
          };
        }
      }

      const tool = toolMap.get(ticket.toolName);
      if (!tool) {
        snapshot.completedToolOutputs[ticket.toolCallId] = JSON.stringify({
          ok: false,
          error: `恢复执行失败：未找到工具 ${ticket.toolName}`,
        });
      } else {
        const args = parseArgs(ticket.argsJson);
        const ctx: ToolExecutionContext = {
          runId: snapshot.runId,
          origin: snapshot.origin,
          channel: snapshot.channel,
          conversationId: snapshot.conversationId,
          senderId: snapshot.senderId,
          senderRole: snapshot.senderRole,
          taintedByUntrustedInput: snapshot.taintedByUntrustedInput,
          signal: new AbortController().signal,
          traceId: snapshot.runId,
        };
        const execRes = await this.runSingleTool(tool, args, ticket.toolCallId, snapshot.round, ctx, snapshot.deadlineMs);
        traces.push(execRes.trace);
        snapshot.completedToolOutputs[ticket.toolCallId] = execRes.output;
        if (tool.untrustedSource) {
          snapshot.taintedByUntrustedInput = true;
        }
      }
    }

    // 移除已处理的 pendingApprovalCallId
    snapshot.pendingApprovalCallIds = snapshot.pendingApprovalCallIds.filter((id) => id !== ticket.toolCallId);

    // 若同轮仍有其他审批单未处理，继续挂起等待（绝不提前调用 LLM 导致 400 配对错误）
    if (snapshot.pendingApprovalCallIds.length > 0) {
      snapshot.status = 'awaiting_approval';
      snapshot.updatedAt = this.now();
      this.store.updateRun({
        runId: snapshot.runId,
        status: 'awaiting_approval',
        round: snapshot.round,
        tainted: snapshot.taintedByUntrustedInput,
        snapshot,
        usage: snapshot.usage,
      });
      return {
        runId: snapshot.runId,
        status: 'awaiting_approval',
        tainted: snapshot.taintedByUntrustedInput,
        rounds: snapshot.round,
        usage: snapshot.usage,
        traces,
      };
    }

    // 凑齐本轮全部 tool_call_id，按原始顺序一次性追加 role: 'tool' 消息
    for (const tc of snapshot.roundToolCalls) {
      snapshot.messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name: tc.name,
        content: snapshot.completedToolOutputs[tc.id] ?? JSON.stringify({ ok: false, error: 'missing-tool-output' }),
      });
    }
    snapshot.roundToolCalls = [];
    snapshot.completedToolOutputs = {};
    snapshot.status = 'running';
    snapshot.updatedAt = this.now();

    return this.executeLoop(
      snapshot,
      toolMap,
      toolList,
      ticket.approverId,
      this.defaultApprovalTtlMs,
      traces,
    );
  }

  private async executeLoop(
    snapshot: AgentRunSnapshot,
    toolMap: Map<string, AgentTool>,
    toolList: AgentTool[],
    approverId: string,
    approvalTtlMs: number,
    traces: ToolTraceEntry[],
  ): Promise<AgentRunOutcome> {
    const loopStartedAt = this.now();
    let finished = false;
    let ackSent = false;
    let ackTimer: any = null;
    let ackPromise: Promise<void> | null = null;
    let actionGuardRetried = false;

    const cancelAckTimer = () => {
      if (ackTimer !== null) {
        this.clearTimeoutFn(ackTimer);
        ackTimer = null;
      }
    };

    const triggerAck = (round: number) => {
      if (finished || ackSent || !this.onSlowRunAck) return;
      ackSent = true;
      cancelAckTimer();
      ackPromise = (async () => {
        try {
          await this.onSlowRunAck!({
            runId: snapshot.runId,
            channel: snapshot.channel,
            conversationId: snapshot.conversationId,
            round: Math.max(1, round),
          });
          this.store.appendStep({
            runId: snapshot.runId,
            round: Math.max(1, round),
            stepType: 'ack',
            resultSnippet: 'ack-first sent',
            ok: true,
            durationMs: 0,
            createdAt: this.now(),
          });
        } catch {
          // 回执失败不影响主执行
        }
      })();
    };

    if (this.onSlowRunAck) {
      ackTimer = this.setTimeoutFn(() => {
        triggerAck(Math.max(1, snapshot.round));
      }, this.ackThresholdMs);
      if (ackTimer && typeof ackTimer.unref === 'function') {
        ackTimer.unref();
      }
    }

    try {
      while (snapshot.round < snapshot.maxRounds) {
        const elapsed = this.now() - loopStartedAt;
        const remainingMs = snapshot.deadlineMs - elapsed;
        if (remainingMs <= 0) {
          snapshot.status = 'failed';
          this.store.updateRun({
            runId: snapshot.runId,
            status: 'failed',
            round: snapshot.round,
            tainted: snapshot.taintedByUntrustedInput,
            snapshot: null,
            usage: snapshot.usage,
            error: 'deadline-exceeded',
            endedAt: this.now(),
          });
          return {
            runId: snapshot.runId,
            status: 'failed',
            tainted: snapshot.taintedByUntrustedInput,
            rounds: snapshot.round,
            usage: snapshot.usage,
            traces,
            error: 'deadline-exceeded',
          };
        }

        if (!ackSent && this.onSlowRunAck && elapsed >= this.ackThresholdMs) {
          triggerAck(snapshot.round + 1);
          if (ackPromise) await ackPromise;
        }

        snapshot.round += 1;
        const isFinalWrapRound = snapshot.round >= snapshot.maxRounds && traces.length > 0;
        const activeTools = isFinalWrapRound
          ? toolList.filter((t) => t.terminal === true)
          : toolList;
        const lastMsg = snapshot.messages[snapshot.messages.length - 1];
        const requestMessages = isFinalWrapRound && lastMsg?.role === 'tool'
          ? [
              ...snapshot.messages,
              {
                role: 'user' as const,
                content: '系统提示：已达到本轮最大工具调用步数，请直接根据上方已获取的工具结果汇总回复用户，不要再调用新的查询工具。',
              },
            ]
          : snapshot.messages;
        const llmStartedAt = this.now();
        const llmRes = await this.llm({
          system: snapshot.system,
          user: '',
          messages: requestMessages,
          tools: activeTools.length > 0 ? toToolSchemas(activeTools) : undefined,
          toolChoice: activeTools.length > 0 ? 'auto' : undefined,
          timeoutMs: Math.max(1000, remainingMs),
        });
      const llmDurationMs = Math.max(0, this.now() - llmStartedAt);
      mergeUsage(snapshot.usage, llmRes.usage);

      this.store.appendStep({
        runId: snapshot.runId,
        round: snapshot.round,
        stepType: 'llm',
        resultSnippet: llmRes.ok
          ? (llmRes.toolCalls?.length
              ? `tool_calls=${llmRes.toolCalls.map((c) => c.name).join(',')}`
              : String(llmRes.text || '').slice(0, 260))
          : undefined,
        ok: llmRes.ok,
        durationMs: llmDurationMs,
        error: llmRes.ok ? undefined : llmRes.error,
        createdAt: this.now(),
      });

      if (!llmRes.ok) {
        snapshot.status = 'failed';
        this.store.updateRun({
          runId: snapshot.runId,
          status: 'failed',
          round: snapshot.round,
          tainted: snapshot.taintedByUntrustedInput,
          snapshot: null,
          usage: snapshot.usage,
          error: llmRes.error || 'llm-failed',
          endedAt: this.now(),
        });
        return {
          runId: snapshot.runId,
          status: 'failed',
          tainted: snapshot.taintedByUntrustedInput,
          rounds: snapshot.round,
          usage: snapshot.usage,
          traces,
          error: llmRes.error || 'llm-failed',
        };
      }

      const toolCalls: ToolCall[] = llmRes.toolCalls || [];
      if (toolCalls.length === 0) {
        const finalText = String(llmRes.text || '').trim();
        // 防“嘴上执行”幻觉护栏：若检测到声称已操作但未成功调工具，仅触发一次纠偏重试
        if (!actionGuardRetried && toolList.length > 0) {
          const claim = detectUnverifiedActionClaim(finalText, traces);
          if (claim.claimed) {
            actionGuardRetried = true;
            this.store.appendStep({
              runId: snapshot.runId,
              round: snapshot.round,
              stepType: 'guard',
              resultSnippet: `unverified-claim:${claim.actionKind} required=${claim.requiredTools.join('|')}`,
              ok: false,
              durationMs: 0,
              error: 'action-guard-retry',
              createdAt: this.now(),
            });
            snapshot.messages.push({ role: 'assistant', content: finalText });
            snapshot.messages.push({
              role: 'user',
              content: `系统校验拦截：你刚才声称已完成「${claim.actionKind}」，但本轮并未成功调用对应工具（${claim.requiredTools.join(' / ')}）。请真正调用工具执行，或如实说明尚未执行/权限不足，严禁虚构执行结果。`,
            });
            continue;
          }
        }

        snapshot.status = 'completed';
        this.store.updateRun({
          runId: snapshot.runId,
          status: 'completed',
          round: snapshot.round,
          tainted: snapshot.taintedByUntrustedInput,
          snapshot: null,
          usage: snapshot.usage,
          endedAt: this.now(),
        });
        return {
          runId: snapshot.runId,
          status: 'completed',
          replyText: finalText,
          tainted: snapshot.taintedByUntrustedInput,
          rounds: snapshot.round,
          usage: snapshot.usage,
          traces,
        };
      }

      // 连续重复参数死循环熔断
      const roundSig = toolCalls
        .map((c) => `${c.name}:${canonicalizeArgs(parseArgs(c.arguments))}`)
        .join('|');
      if (snapshot.lastCallSignature === roundSig) {
        snapshot.repeatCallCount += 1;
      } else {
        snapshot.lastCallSignature = roundSig;
        snapshot.repeatCallCount = 1;
      }
      if (snapshot.repeatCallCount >= 2) {
        this.store.appendStep({
          runId: snapshot.runId,
          round: snapshot.round,
          stepType: 'guard',
          resultSnippet: `loop-breaker triggered sig=${roundSig.slice(0, 160)}`,
          ok: false,
          durationMs: 0,
          error: 'duplicate-tool-call-loop',
          createdAt: this.now(),
        });
        snapshot.status = 'failed';
        this.store.updateRun({
          runId: snapshot.runId,
          status: 'failed',
          round: snapshot.round,
          tainted: snapshot.taintedByUntrustedInput,
          snapshot: null,
          usage: snapshot.usage,
          error: 'duplicate-tool-call-loop',
          endedAt: this.now(),
        });
        return {
          runId: snapshot.runId,
          status: 'failed',
          tainted: snapshot.taintedByUntrustedInput,
          rounds: snapshot.round,
          usage: snapshot.usage,
          traces,
          error: 'duplicate-tool-call-loop',
        };
      }

      // 写入 assistant tool_calls 消息
      snapshot.messages.push({
        role: 'assistant',
        content: llmRes.text ? String(llmRes.text) : null,
        tool_calls: toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.arguments || '{}' },
        })),
      });

      const parsedCalls = toolCalls.map((c) => ({
        id: c.id,
        name: c.name,
        args: parseArgs(c.arguments),
      }));

      // 分批：先执行无需审批的 L0/L1 工具，收集需审批的 L2/L3（含污点提级）工具
      const createdTickets: ApprovalTicket[] = [];
      const pendingIds: string[] = [];
      const completedOutputs: Record<string, string> = {};
      let allTerminalAndSucceeded = true;

      for (const call of parsedCalls) {
        const tool = toolMap.get(call.name);
        if (!tool) {
          allTerminalAndSucceeded = false;
          completedOutputs[call.id] = JSON.stringify({ ok: false, error: `未知工具: ${call.name}` });
          this.store.appendStep({
            runId: snapshot.runId,
            round: snapshot.round,
            stepType: 'tool',
            toolName: call.name,
            argsJson: JSON.stringify(call.args),
            resultSnippet: completedOutputs[call.id],
            ok: false,
            durationMs: 0,
            error: 'unknown-tool',
            createdAt: this.now(),
          });
          continue;
        }

        // 1) 仅限外部 IM 群聊工具硬校验
        if (tool.onlyGroup && (snapshot.origin !== 'group' || snapshot.channel === 'local-webui')) {
          allTerminalAndSucceeded = false;
          completedOutputs[call.id] = JSON.stringify({
            ok: false,
            error: '安全策略拦截：该群管理操作仅限在外部 IM 群聊中执行',
          });
          this.store.appendStep({
            runId: snapshot.runId,
            round: snapshot.round,
            stepType: 'guard',
            toolName: call.name,
            resultSnippet: 'only-group-tool',
            ok: false,
            durationMs: 0,
            error: 'only-group-tool',
            createdAt: this.now(),
          });
          continue;
        }

        // 2) 群聊硬禁止非只读工具（显式 allowInGroup=true 的群管工具除外）
        if (snapshot.origin === 'group' && tool.riskLevel !== 'L0_READ' && tool.allowInGroup !== true) {
          allTerminalAndSucceeded = false;
          completedOutputs[call.id] = JSON.stringify({
            ok: false,
            error: '安全策略拦截：群聊来源禁止执行文件写入/删除或高危工具',
          });
          this.store.appendStep({
            runId: snapshot.runId,
            round: snapshot.round,
            stepType: 'guard',
            toolName: call.name,
            resultSnippet: 'group-write-blocked',
            ok: false,
            durationMs: 0,
            error: 'group-write-blocked',
            createdAt: this.now(),
          });
          continue;
        }

        // 3) 显式角色白名单校验（如本地文件写删仅限 owner，群管仅限 owner/admin）
        if (tool.allowedRoles && !tool.allowedRoles.includes(snapshot.senderRole)) {
          allTerminalAndSucceeded = false;
          completedOutputs[call.id] = JSON.stringify({
            ok: false,
            error: '安全策略拦截：当前身份无权执行该操作（服务器本地文件修改仅限主人号，群主和管理员仅限只读或群管理操作）',
          });
          this.store.appendStep({
            runId: snapshot.runId,
            round: snapshot.round,
            stepType: 'guard',
            toolName: call.name,
            resultSnippet: 'role-denied',
            ok: false,
            durationMs: 0,
            error: 'role-denied',
            createdAt: this.now(),
          });
          continue;
        }

        // 4) 非主人私聊硬禁止未显式授权的写入/删除或高危工具
        if (
          snapshot.origin === 'member-direct'
          && tool.riskLevel !== 'L0_READ'
          && !(tool.allowedRoles && tool.allowedRoles.includes(snapshot.senderRole))
        ) {
          allTerminalAndSucceeded = false;
          completedOutputs[call.id] = JSON.stringify({
            ok: false,
            error: '安全策略拦截：非主人私聊禁止执行写入/删除或高危工具',
          });
          this.store.appendStep({
            runId: snapshot.runId,
            round: snapshot.round,
            stepType: 'guard',
            toolName: call.name,
            resultSnippet: 'member-direct-write-blocked',
            ok: false,
            durationMs: 0,
            error: 'member-direct-write-blocked',
            createdAt: this.now(),
          });
          continue;
        }

        const ctx: ToolExecutionContext = {
          runId: snapshot.runId,
          origin: snapshot.origin,
          channel: snapshot.channel,
          conversationId: snapshot.conversationId,
          senderId: snapshot.senderId,
          senderRole: snapshot.senderRole,
          taintedByUntrustedInput: snapshot.taintedByUntrustedInput,
          signal: new AbortController().signal,
          traceId: snapshot.runId,
        };

        if (this.needsApproval(tool, call.args, ctx, snapshot.taintedByUntrustedInput)) {
          allTerminalAndSucceeded = false;
          const desc = tool.describeAction
            ? tool.describeAction(call.args, ctx)
            : {
                title: `审批操作：${tool.name}`,
                summary: `参数：${JSON.stringify(call.args).slice(0, 200)}`,
              };
          const targetPath = desc.targetPathForLock;
          let expectedSha256: string | undefined;
          if (targetPath && this.computeFileHash) {
            const hash = await this.computeFileHash(targetPath);
            if (hash) expectedSha256 = hash;
          }
          const ticket: ApprovalTicket = {
            ticketId: newId('tkt'),
            runId: snapshot.runId,
            toolCallId: call.id,
            toolName: tool.name,
            riskLevel:
              tool.riskLevel === 'L1_WRITE_REVERSIBLE' && snapshot.taintedByUntrustedInput
                ? 'L2_WRITE_APPROVAL'
                : tool.riskLevel,
            title:
              tool.riskLevel === 'L1_WRITE_REVERSIBLE' && snapshot.taintedByUntrustedInput
                ? `${desc.title}（已读取外部内容，污点自动提级审批）`
                : desc.title,
            summary: desc.summary,
            diffPreview: desc.diffPreview,
            targetPath,
            expectedSha256,
            argsJson: JSON.stringify(call.args),
            channel: snapshot.channel,
            conversationId: snapshot.conversationId,
            approverId,
            status: 'pending',
            expiresAt: this.now() + approvalTtlMs,
            createdAt: this.now(),
          };
          this.store.createTicket(ticket);
          createdTickets.push(ticket);
          pendingIds.push(call.id);
          continue;
        }

        if (tool.terminal) {
          cancelAckTimer();
          if (ackPromise) {
            await ackPromise;
          }
        }

        const execRes = await this.runSingleTool(tool, call.args, call.id, snapshot.round, ctx, remainingMs);
        traces.push(execRes.trace);
        completedOutputs[call.id] = execRes.output;
        if (!tool.terminal || !execRes.ok) {
          allTerminalAndSucceeded = false;
        }
        // 不可信数据源执行完毕后立即置污点标记
        if (tool.untrustedSource) {
          snapshot.taintedByUntrustedInput = true;
        }
      }

      // 若存在待审批工具：序列化完整断点现场入 SQLite 并挂起退出（释放内存）
      if (pendingIds.length > 0) {
        snapshot.roundToolCalls = parsedCalls;
        snapshot.completedToolOutputs = completedOutputs;
        snapshot.pendingApprovalCallIds = pendingIds;
        snapshot.status = 'awaiting_approval';
        snapshot.updatedAt = this.now();
        this.store.updateRun({
          runId: snapshot.runId,
          status: 'awaiting_approval',
          round: snapshot.round,
          tainted: snapshot.taintedByUntrustedInput,
          snapshot,
          usage: snapshot.usage,
        });
        return {
          runId: snapshot.runId,
          status: 'awaiting_approval',
          ticketIds: createdTickets.map((t) => t.ticketId),
          tickets: createdTickets,
          tainted: snapshot.taintedByUntrustedInput,
          rounds: snapshot.round,
          usage: snapshot.usage,
          traces,
        };
      }

      // 终结型工具：单轮全部成功时直接收口，0 额外 LLM 请求
      if (allTerminalAndSucceeded && parsedCalls.length > 0) {
        snapshot.status = 'completed';
        this.store.updateRun({
          runId: snapshot.runId,
          status: 'completed',
          round: snapshot.round,
          tainted: snapshot.taintedByUntrustedInput,
          snapshot: null,
          usage: snapshot.usage,
          endedAt: this.now(),
        });
        return {
          runId: snapshot.runId,
          status: 'completed',
          replyText: llmRes.text ? String(llmRes.text).trim() : '',
          tainted: snapshot.taintedByUntrustedInput,
          rounds: snapshot.round,
          usage: snapshot.usage,
          traces,
        };
      }

      // 按原始顺序追加本轮全部 tool 结果，继续下一轮
      for (const call of parsedCalls) {
        snapshot.messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: completedOutputs[call.id] ?? JSON.stringify({ ok: false, error: 'missing-tool-output' }),
        });
      }
        snapshot.updatedAt = this.now();
      }

      snapshot.status = 'failed';
      this.store.updateRun({
        runId: snapshot.runId,
        status: 'failed',
        round: snapshot.round,
        tainted: snapshot.taintedByUntrustedInput,
        snapshot: null,
        usage: snapshot.usage,
        error: 'max-rounds-exceeded',
        endedAt: this.now(),
      });
      return {
        runId: snapshot.runId,
        status: 'failed',
        tainted: snapshot.taintedByUntrustedInput,
        rounds: snapshot.round,
        usage: snapshot.usage,
        traces,
        error: 'max-rounds-exceeded',
      };
    } finally {
      finished = true;
      cancelAckTimer();
      if (ackPromise) {
        await ackPromise;
      }
    }
  }
}
