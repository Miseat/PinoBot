/**
 * 拟人社交外核协调器（SocialCoordinator）。
 *
 * 替代历史 3,218 行 engine.ts 中的消息路由与攒批调度胶水逻辑：
 * - 串联 BurstCoordinator + EphemeralTopicCache + MemoryLearner + PromptAssembler + decideQuoteTarget + PinoAgentRuntime；
 * - 支持群聊 @机器人 即时抢占、主动发言多句攒批与连续活跃段目标锁定、长任务 Ack-first 先回执；
 * - 支持审批卡片下发、按钮回调 CAS 幂等恢复与主人文本审批快捷兜底（/approve <id>）。
 */

import type { PinoSqliteStore } from '../db/sqlite-store';
import { PinoAgentRuntime, type AgentRunOutcome } from '../runtime/agent-runtime';
import type {
  AgentTool,
  CanonicalMessage,
  CardActionEvent,
  ChannelAdapter,
  ChannelType,
  ConversationKind,
  GroupOverrideConfig,
  MemoryChannel,
  MemoryScopeKind,
  SocialPolicyConfig,
  ToolOrigin,
} from '../types';
import { BurstCoordinator, type BurstConfig } from './burst-coordinator';
import { createGroupModerationTools, type GroupModerationEngine } from './group-moderation';
import type { MemePickerService } from './meme-picker';
import { createMemoryTools, MemoryLearner } from './memory-matcher';
import { createTerminalSendMessageTool, isPassReply, PromptAssembler, type SentMessageChunk } from './prompt-assembler';
import { decideQuoteTarget, parseReplyTarget, resolveReplyTarget, type QuoteReplyMode } from './reply-target';
import { canonicalToSocialRecord, truncateText, type SocialChatRecord } from './social-record';
import { EphemeralTopicCache, isTopicNoise, selectBurstTarget } from './topic-cache';

export interface SocialCoordinatorOptions {
  store: PinoSqliteStore;
  runtime: PinoAgentRuntime;
  adapters?: ChannelAdapter[];
  getTools?: () => AgentTool[];
  personaPrompt?: string;
  quoteMode?: QuoteReplyMode;
  burstConfig?: BurstConfig;
  /** 群聊是否开启主动攒批接话（默认仅在 @机器人 时触发，设为 true 启用主动攒批） */
  proactiveInGroup?: boolean;
  /** 主动接话判定回调（默认命中问句或同话题活跃发言时进入攒批） */
  shouldProactivelyRespond?: (record: SocialChatRecord, history: SocialChatRecord[]) => boolean;
  maxHistoryPerConversation?: number;
  /** 多句连发条间停顿毫秒数（默认 650ms，设为 0 关闭） */
  multiMessageDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  /** @ 后追问跟随有效期（默认 120000ms = 2 分钟） */
  followupWindowMs?: number;
  /** 单次 @ 后最多连续追问轮数（默认 3） */
  followupMaxTurns?: number;
  /** 其他群友连续插话多少条后自动结束跟随（默认 3） */
  followupMaxIntervening?: number;
  /** 追问窗口短静默攒批时长（默认 2000ms；设为 0 时立即送审） */
  followupBurstWaitMs?: number;
  /** 群聊主动旁听冷却时长（默认 30000ms；设为 0 关闭） */
  proactiveCooldownMs?: number;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => any;
  clearTimeoutFn?: (handle: any) => void;
  ackHintText?: string;
  moderation?: GroupModerationEngine;
  memePicker?: MemePickerService;
}

interface FollowupSession {
  userId: string;
  userName: string;
  topicSummary: string;
  startedAt: number;
  expiresAt: number;
  remainingTurns: number;
  interveningCount: number;
}

const DEFAULT_QUESTION_TRIGGER_RE = /[?？]|怎么|为啥|为什么|推荐|帮忙|有人吗|怎么办|请问/;
const APPROVE_CMD_RE = /^\/(?:approve|批准)\s+(tkt_[a-z0-9_]+)$/i;
const REJECT_CMD_RE = /^\/(?:reject|拒绝)\s+(tkt_[a-z0-9_]+)$/i;

export class SocialCoordinator {
  private readonly store: PinoSqliteStore;
  private readonly runtime: PinoAgentRuntime;
  private readonly adapters = new Map<ChannelType, ChannelAdapter>();
  private readonly getTools: () => AgentTool[];
  private personaPrompt?: string;
  private quoteMode: QuoteReplyMode;
  private burstConfig: BurstConfig;
  private proactiveInGroup: boolean;
  private readonly shouldProactivelyRespond: (record: SocialChatRecord, history: SocialChatRecord[]) => boolean;
  private readonly maxHistory: number;
  private readonly multiMessageDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly followupWindowMs: number;
  private readonly followupMaxTurns: number;
  private readonly followupMaxIntervening: number;
  private readonly followupBurstWaitMs: number;
  private readonly proactiveCooldownMs: number;
  private readonly now: () => number;
  private ackHintText: string;
  private groupOverrides: GroupOverrideConfig[] = [];
  readonly moderation?: GroupModerationEngine;
  readonly memePicker?: MemePickerService;

  readonly topicCache = new EphemeralTopicCache();
  readonly burst: BurstCoordinator<{ msg: CanonicalMessage; lockedUserId?: string; lockedUserName?: string; topicName?: string }>;
  readonly memoryLearner: MemoryLearner;
  private readonly histories = new Map<string, SocialChatRecord[]>();
  private readonly knownAdmins = new Map<string, Set<string>>();
  private readonly knownOwners = new Map<string, Set<string>>();
  private readonly followups = new Map<string, FollowupSession>();
  private readonly botSentMessageIds = new Map<string, string[]>();
  private readonly lastProactiveAt = new Map<string, number>();
  private readonly ackedRuns = new Set<string>();

  constructor(options: SocialCoordinatorOptions) {
    this.store = options.store;
    this.runtime = options.runtime;
    this.getTools = options.getTools || (() => []);
    this.personaPrompt = options.personaPrompt;
    this.quoteMode = options.quoteMode || 'smart';
    this.burstConfig = options.burstConfig || {};
    this.proactiveInGroup = options.proactiveInGroup === true;
    this.shouldProactivelyRespond = options.shouldProactivelyRespond
      || ((rec) => DEFAULT_QUESTION_TRIGGER_RE.test(rec.text || ''));
    this.maxHistory = Math.max(10, options.maxHistoryPerConversation ?? 40);
    this.multiMessageDelayMs = Math.max(0, options.multiMessageDelayMs ?? 650);
    this.sleepFn = options.sleepFn || ((ms) => new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }));
    this.followupWindowMs = Math.max(10_000, options.followupWindowMs ?? 120_000);
    this.followupMaxTurns = Math.max(1, Math.floor(options.followupMaxTurns ?? 3));
    this.followupMaxIntervening = Math.max(1, Math.floor(options.followupMaxIntervening ?? 3));
    this.followupBurstWaitMs = Math.max(0, Math.floor(options.followupBurstWaitMs ?? 2000));
    this.proactiveCooldownMs = Math.max(0, Math.floor(options.proactiveCooldownMs ?? 30_000));
    this.now = options.now || (() => Date.now());
    this.ackHintText = options.ackHintText || '稍等，我翻下资料核对一眼~';
    this.moderation = options.moderation;
    this.memePicker = options.memePicker;
    this.burst = new BurstCoordinator({
      now: this.now,
      setTimeoutFn: options.setTimeoutFn,
      clearTimeoutFn: options.clearTimeoutFn,
    });
    this.memoryLearner = new MemoryLearner({ store: this.store, now: this.now });
    for (const adapter of options.adapters || []) {
      this.registerAdapter(adapter);
    }
  }

  registerAdapter(adapter: ChannelAdapter): void {
    this.adapters.set(adapter.channel, adapter);
  }

  setPersonaPrompt(prompt: string | undefined): void {
    this.personaPrompt = prompt;
  }

  updateSocialPolicy(policy: Partial<SocialPolicyConfig>): void {
    if (typeof policy.proactiveInGroup === 'boolean') {
      this.proactiveInGroup = policy.proactiveInGroup;
    }
    if (policy.quoteMode === 'smart' || policy.quoteMode === 'always' || policy.quoteMode === 'off') {
      this.quoteMode = policy.quoteMode === 'off' ? 'never' : policy.quoteMode;
    }
    if (typeof policy.ackHintText === 'string' && policy.ackHintText.trim()) {
      this.ackHintText = policy.ackHintText.trim();
    }
    const nextBurst: BurstConfig = { ...this.burstConfig };
    if (Number.isFinite(policy.burstInitialMs)) {
      nextBurst.initialWaitMs = Math.max(200, Math.floor(Number(policy.burstInitialMs)));
    }
    if (Number.isFinite(policy.burstMaxWaitMs)) {
      nextBurst.maxTotalWaitMs = Math.max(500, Math.floor(Number(policy.burstMaxWaitMs)));
    }
    if (Number.isFinite(policy.burstMaxMessages)) {
      nextBurst.maxBurstMessages = Math.max(1, Math.floor(Number(policy.burstMaxMessages)));
    }
    if (Number.isFinite(policy.lockMaxDurationMs)) {
      nextBurst.lockMaxDurationMs = Math.max(1000, Math.floor(Number(policy.lockMaxDurationMs)));
    }
    this.burstConfig = nextBurst;
  }

  setGroupOverrides(overrides: GroupOverrideConfig[]): void {
    this.groupOverrides = Array.isArray(overrides) ? overrides.map((o) => ({ ...o })) : [];
  }

  private findGroupOverride(channel: ChannelType, conversationId: string): GroupOverrideConfig | undefined {
    const exactKey = `${channel}:${conversationId}`;
    return this.groupOverrides.find((o) => `${o.channel}:${o.conversationId}` === exactKey)
      || this.groupOverrides.find((o) => o.channel === channel && o.conversationId === conversationId)
      || this.groupOverrides.find((o) => o.conversationId === conversationId);
  }

  getHistory(channel: ChannelType, conversationId: string): SocialChatRecord[] {
    return [...(this.histories.get(`${channel}:${conversationId}`) || [])];
  }

  hasFollowup(channel: ChannelType, conversationId: string): boolean {
    return Boolean(this.getActiveFollowup(`${channel}:${conversationId}`));
  }

  private recordBotMessageId(convKey: string, messageId?: string): void {
    const mid = String(messageId || '').trim();
    if (!mid) return;
    let list = this.botSentMessageIds.get(convKey);
    if (!list) {
      list = [];
      this.botSentMessageIds.set(convKey, list);
    }
    if (!list.includes(mid)) {
      list.push(mid);
      if (list.length > 30) {
        list.splice(0, list.length - 30);
      }
    }
  }

  private isBotMessageId(convKey: string, messageId?: string): boolean {
    const mid = String(messageId || '').trim();
    if (!mid) return false;
    const list = this.botSentMessageIds.get(convKey);
    return Boolean(list && list.includes(mid));
  }

  private getActiveFollowup(convKey: string): FollowupSession | null {
    const session = this.followups.get(convKey);
    if (!session) return null;
    if (this.now() > session.expiresAt || session.remainingTurns <= 0) {
      this.followups.delete(convKey);
      return null;
    }
    return session;
  }

  private pushHistory(convKey: string, rec: SocialChatRecord): SocialChatRecord[] {
    let list = this.histories.get(convKey);
    if (!list) {
      list = [];
      this.histories.set(convKey, list);
    }
    list.push(rec);
    if (list.length > this.maxHistory) {
      list.splice(0, list.length - this.maxHistory);
    }
    return list;
  }

  private resolveMemoryScope(
    channel: ChannelType,
    conversationKind: ConversationKind,
    conversationId: string,
    senderId: string,
  ): { channel: MemoryChannel; scopeKind: MemoryScopeKind; scopeId: string } {
    if (conversationKind === 'group') {
      return {
        channel,
        scopeKind: 'group',
        scopeId: String(conversationId || '').replace(/^group:/, '').trim() || 'default',
      };
    }
    if (conversationKind === 'direct') {
      return {
        channel,
        scopeKind: 'user',
        scopeId: String(senderId || '').trim() || String(conversationId || '').replace(/^private:/, '').trim() || 'default',
      };
    }
    return { channel: 'global', scopeKind: 'global', scopeId: 'global' };
  }

  async sendAckIfSlow(runId: string, channel: ChannelType, conversationId: string, hint?: string): Promise<void> {
    if (this.ackedRuns.has(runId)) return;
    const adapter = this.adapters.get(channel);
    if (!adapter) return;
    this.ackedRuns.add(runId);
    await adapter.sendMessage({
      channel,
      conversationId,
      text: hint || this.ackHintText,
      noQuote: true,
    });
  }

  /**
   * 统一接收来自任一 ChannelAdapter 的标准消息事件。
   */
  async ingest(msg: CanonicalMessage): Promise<AgentRunOutcome | null> {
    if (msg.sender.isBot) return null;
    const convKey = `${msg.channel}:${msg.conversationId}`;
    if (msg.sender.role === 'owner') {
      let s = this.knownOwners.get(msg.channel);
      if (!s) { s = new Set(); this.knownOwners.set(msg.channel, s); }
      s.add(msg.sender.id);
    } else if (msg.conversationKind === 'group' && msg.sender.role === 'admin') {
      let s = this.knownAdmins.get(convKey);
      if (!s) { s = new Set(); this.knownAdmins.set(convKey, s); }
      s.add(msg.sender.id);
    }
    const record = canonicalToSocialRecord(msg);
    const history = this.pushHistory(convKey, record);

    // 长期记忆命中则单向隔离不写入短期新话题池（按平台 + 作用域类型 + 对象ID 严格隔离）
    const scope = this.resolveMemoryScope(msg.channel, msg.conversationKind, msg.conversationId, msg.sender.id);
    const matchedMemories = this.memoryLearner.retrieve(scope.scopeKind, scope.scopeId, [record.text], {
      channel: scope.channel,
      limit: 3,
    });
    const topicRes = this.topicCache.ingest(convKey, record, this.now(), {
      matchedMemory: matchedMemories.length > 0,
    });

    // 主人私聊文本审批兜底指令（/approve tkt_xxx / /reject tkt_xxx）
    if (msg.conversationKind === 'direct' && msg.sender.role === 'owner') {
      const approveMatch = APPROVE_CMD_RE.exec(record.text.trim());
      if (approveMatch) {
        return this.handleCardAction({
          channel: msg.channel,
          ticketId: approveMatch[1],
          decision: 'approved',
          actorId: msg.sender.id,
          conversationId: msg.conversationId,
          timestamp: this.now(),
        });
      }
      const rejectMatch = REJECT_CMD_RE.exec(record.text.trim());
      if (rejectMatch) {
        return this.handleCardAction({
          channel: msg.channel,
          ticketId: rejectMatch[1],
          decision: 'rejected',
          actorId: msg.sender.id,
          conversationId: msg.conversationId,
          timestamp: this.now(),
        });
      }
    }

    // 私聊直通执行
    if (msg.conversationKind === 'direct') {
      return this.dispatchRun({ msg, record, history, matchedMemories });
    }

    // 群聊分群覆盖规则检查（禁言/停用群直接忽略）
    const groupOverride = msg.conversationKind === 'group'
      ? this.findGroupOverride(msg.channel, msg.conversationId)
      : undefined;
    if (groupOverride && groupOverride.enabled === false) {
      return null;
    }

    // 外部 IM 群聊自动群管控（硬排除 local-webui 与私聊）
    if (this.moderation && msg.channel !== 'local-webui' && msg.conversationKind === 'group') {
      const adapter = this.adapters.get(msg.channel);
      const modRes = await this.moderation.evaluateAndEnforce(msg, adapter, groupOverride?.moderation);
      if (modRes.triggered) {
        return null;
      }
    }
    const effectiveProactive = groupOverride?.proactiveInGroup !== undefined
      ? groupOverride.proactiveInGroup
      : this.proactiveInGroup;

    // 群聊 @机器人 或直接引用机器人消息：立即取消 pending 攒批并即时快回
    const quotesBot = Boolean(msg.quote?.messageId && this.isBotMessageId(convKey, msg.quote.messageId));
    const directlyAddressingBot = msg.mentionsBot || quotesBot;
    if (directlyAddressingBot) {
      this.burst.cancel(convKey, 'mentioned');
      return this.dispatchRun({
        msg,
        record,
        history,
        matchedMemories,
        personaOverride: groupOverride?.personaOverride,
        triggerMode: 'mention',
      });
    }

    const recordTopicId = topicRes.slotId || this.topicCache.matchSlot(convKey, record, this.now())?.id || 'misc';

    // @ 后智能追问跟随：先做本地 0 Token 换对象硬剪枝，再交大模型单次联合判定
    const followup = this.getActiveFollowup(convKey);
    if (followup) {
      if (msg.sender.id === followup.userId) {
        // 明确 @ 了别人，或引用了群里别人的消息 -> 立即退订跟随，0 Token
        if (msg.mentionedUserIds.length > 0) {
          this.followups.delete(convKey);
          this.burst.cancel(convKey, 'followup-mentioned-other');
          return null;
        }
        if (msg.quote?.messageId) {
          this.followups.delete(convKey);
          this.burst.cancel(convKey, 'followup-quoted-other');
          return null;
        }
        // 纯水句/无附件噪声且无攒批 -> 跳过且不打断窗口
        if (isTopicNoise(record) && msg.attachments.length === 0 && !this.burst.has(convKey)) {
          return null;
        }
        // 已有攒批（例如追问短攒批）则并入
        if (this.burst.has(convKey)) {
          this.burst.onIncoming(convKey, {
            record,
            context: { msg },
            recordTopicId,
          });
          return null;
        }
        if (this.followupBurstWaitMs <= 0) {
          return this.dispatchRun({
            msg,
            record,
            history,
            matchedMemories,
            personaOverride: groupOverride?.personaOverride,
            triggerMode: 'followup',
            followupTopic: followup.topicSummary,
          });
        }
        const followupTopic = followup.topicSummary;
        this.burst.start(
          {
            conversationKey: convKey,
            context: {
              msg,
              lockedUserId: followup.userId,
              lockedUserName: followup.userName,
              topicName: followupTopic,
            },
            record,
            traceId: `followup_${this.now()}`,
            lockedUserId: followup.userId,
            lockedUserName: followup.userName,
            topicId: recordTopicId,
            topicName: topicRes.slotName || '杂聊',
            anchorTexts: [record.text].filter(Boolean),
          },
          {
            initialWaitMs: this.followupBurstWaitMs,
            minWaitMs: Math.min(1200, this.followupBurstWaitMs),
            maxTotalWaitMs: Math.max(this.followupBurstWaitMs * 2, 5000),
            maxBurstMessages: 4,
          },
          (payload) => {
            const active = this.getActiveFollowup(convKey);
            if (!active || active.userId !== payload.context.msg.sender.id) return;
            const latestHistory = this.getHistory(msg.channel, msg.conversationId);
            void this.dispatchRun({
              msg: payload.context.msg,
              record: payload.record,
              history: latestHistory,
              lockedUserId: active.userId,
              lockedUserName: active.userName,
              topicName: payload.topicName,
              matchedMemories,
              personaOverride: groupOverride?.personaOverride,
              triggerMode: 'followup',
              followupTopic: active.topicSummary,
            });
          },
        );
        return null;
      }
      // 其他群友发言：累计插话次数，达阈值自动过期退订
      followup.interveningCount += 1;
      if (followup.interveningCount >= this.followupMaxIntervening) {
        this.followups.delete(convKey);
      }
    }

    // 若当前已有 pending 攒批，判定是否续期或平滑改锁
    if (this.burst.has(convKey)) {
      this.burst.onIncoming(convKey, {
        record,
        context: { msg },
        recordTopicId,
        relock: () => {
          const picked = selectBurstTarget({
            records: history,
            triggerRecord: record,
            topicId: recordTopicId,
            topicName: topicRes.slotName || '杂聊',
            tagTopicOf: (r) => this.topicCache.matchSlot(convKey, r, this.now())?.id || 'misc',
            now: this.now(),
          });
          return {
            lockedUserId: picked.lockedUserId,
            lockedUserName: picked.lockedUserName,
            topicId: picked.topicId,
            topicName: picked.topicName,
            anchorTexts: picked.anchorTexts,
          };
        },
      });
      return null;
    }

    // 群聊主动接话：进入前置多句攒批（受群级冷却保护）
    if (effectiveProactive && this.shouldProactivelyRespond(record, history)) {
      const lastPro = this.lastProactiveAt.get(convKey) || 0;
      if (this.proactiveCooldownMs > 0 && lastPro > 0 && (this.now() - lastPro) < this.proactiveCooldownMs) {
        return null;
      }
      const target = selectBurstTarget({
        records: history,
        triggerRecord: record,
        topicId: recordTopicId,
        topicName: topicRes.slotName || '杂聊',
        tagTopicOf: (r) => this.topicCache.matchSlot(convKey, r, this.now())?.id || 'misc',
        now: this.now(),
      });
      this.burst.start(
        {
          conversationKey: convKey,
          context: {
            msg,
            lockedUserId: target.lockedUserId,
            lockedUserName: target.lockedUserName,
            topicName: target.topicName,
          },
          record,
          traceId: `burst_${this.now()}`,
          lockedUserId: target.lockedUserId,
          lockedUserName: target.lockedUserName,
          topicId: target.topicId,
          topicName: target.topicName,
          anchorTexts: target.anchorTexts,
        },
        this.burstConfig,
        (payload) => {
          const latestHistory = this.getHistory(msg.channel, msg.conversationId);
          void this.dispatchRun({
            msg: payload.context.msg,
            record: payload.record,
            history: latestHistory,
            lockedUserId: payload.lockedUserId || undefined,
            lockedUserName: payload.lockedUserName || undefined,
            topicName: payload.topicName,
            matchedMemories,
            personaOverride: groupOverride?.personaOverride,
            triggerMode: 'proactive',
          });
        },
      );
    }

    return null;
  }

  /**
   * 处理互动审批卡片按钮回调（CAS 幂等 + 乐观锁 + 更新卡片状态 + 投递恢复结果）。
   */
  async handleCardAction(action: CardActionEvent): Promise<AgentRunOutcome> {
    const adapter = this.adapters.get(action.channel);
    const outcome = await this.runtime.resumeFromApproval(action.ticketId, action.decision, action.actorId);
    const ticket = this.store.getTicket(action.ticketId);
    const cardMsgId = action.channelMessageId || ticket?.channelMessageId;

    if (adapter && cardMsgId) {
      let state: 'approved' | 'rejected' | 'expired' | 'conflict' = action.decision;
      if (outcome.status === 'aborted_conflict') state = 'conflict';
      else if (outcome.status === 'expired' || outcome.error === 'expired') state = 'expired';
      await adapter.updateApprovalCard(cardMsgId, state, outcome.error || outcome.replyText);
    }

    if (adapter && !outcome.error?.includes('already_resolved') && outcome.replyText) {
      await adapter.sendMessage({
        channel: action.channel,
        conversationId: action.conversationId,
        text: outcome.replyText,
        noQuote: true,
      });
    }
    return outcome;
  }

  private async dispatchRun(input: {
    msg: CanonicalMessage;
    record: SocialChatRecord;
    history: SocialChatRecord[];
    lockedUserId?: string;
    lockedUserName?: string;
    topicName?: string;
    matchedMemories?: ReturnType<MemoryLearner['retrieve']>;
    personaOverride?: string;
    triggerMode?: 'mention' | 'followup' | 'proactive' | 'direct';
    followupTopic?: string;
  }): Promise<AgentRunOutcome> {
    const { msg, record, history } = input;
    const convKey = `${msg.channel}:${msg.conversationId}`;
    const triggerMode = input.triggerMode || (msg.conversationKind === 'direct' ? 'direct' : 'mention');
    const origin: ToolOrigin = msg.conversationKind === 'group'
      ? 'group'
      : (msg.channel === 'local-webui'
          ? 'local-webui'
          : (msg.sender.role === 'owner' ? 'owner-direct' : 'member-direct'));

    const adapter = this.adapters.get(msg.channel);
    const activePersona = (input.personaOverride && input.personaOverride.trim())
      ? input.personaOverride.trim()
      : this.personaPrompt;
    const systemPrompt = PromptAssembler.buildStaticSystemPrompt(activePersona);
    const assembled = PromptAssembler.assembleUserPrompt({
      nowMs: this.now(),
      conversationKind: msg.conversationKind,
      lockedUserId: input.lockedUserId,
      lockedUserName: input.lockedUserName,
      topicName: input.topicName,
      memories: input.matchedMemories,
      history,
      current: record,
      triggerMode,
      followupTopic: input.followupTopic,
    });

    let sentViaTerminalTool = false;
    let actuallySent = false;
    const sendTool = createTerminalSendMessageTool(async (chunk: SentMessageChunk) => {
      sentViaTerminalTool = true;
      if (!adapter) return;
      const resolved = resolveReplyTarget(assembled.indexMap, record, chunk.replyToIndex);
      const quote = decideQuoteTarget({
        mode: this.quoteMode,
        replyText: chunk.messages.join(' '),
        records: history,
        current: record,
        explicitRecord: resolved.explicit && resolved.valid ? resolved.record : null,
        lockedUserId: input.lockedUserId,
        mention: msg.mentionsBot,
      });
      for (let i = 0; i < chunk.messages.length; i += 1) {
        if (i > 0 && this.multiMessageDelayMs > 0) {
          await this.sleepFn(this.multiMessageDelayMs);
        }
        const text = chunk.messages[i];
        const sendRes = await adapter.sendMessage({
          channel: msg.channel,
          conversationId: msg.conversationId,
          text,
          quoteMessageId: i === 0 && quote.shouldQuote ? quote.quoteId : undefined,
          noQuote: i > 0 || !quote.shouldQuote,
        });
        if (sendRes?.ok) {
          actuallySent = true;
          this.recordBotMessageId(convKey, sendRes.messageId);
        }
        this.pushHistory(convKey, {
          id: sendRes?.messageId || `self-${this.now()}-${i}`,
          userId: 'pinobot',
          name: 'PinoBot',
          text,
          at: this.now(),
          self: true,
        });
      }
    });

    const memoryTools = createMemoryTools(this.store, (ctx) =>
      this.resolveMemoryScope(ctx.channel, ctx.origin === 'group' ? 'group' : 'direct', ctx.conversationId, ctx.senderId),
    );
    const modTools = (
      origin === 'group'
      && msg.channel !== 'local-webui'
      && adapter
      && (msg.sender.role === 'owner' || msg.sender.role === 'admin')
    )
      ? createGroupModerationTools({
          store: this.store,
          adapter,
          ownerIds: this.knownOwners.get(msg.channel),
          knownAdminIds: this.knownAdmins.get(convKey),
        })
      : [];
    const candidateTools = [...this.getTools(), ...memoryTools, ...modTools, sendTool];
    const selectedTools = PromptAssembler.selectToolsByIntent({
      text: record.text,
      origin,
      senderRole: msg.sender.role,
      channel: msg.channel,
      tools: candidateTools,
    });

    const outcome = await this.runtime.startRun({
      origin,
      channel: msg.channel,
      conversationId: msg.conversationId,
      sender: msg.sender,
      system: systemPrompt,
      user: assembled.userText,
      tools: selectedTools,
      maxRounds: origin === 'group' || origin === 'member-direct' ? 3 : 8,
      deadlineMs: origin === 'group' || origin === 'member-direct' ? 20_000 : 120_000,
    });

    // 挂起待审批：自动向对应 IM 通道发送互动审批卡片
    if (outcome.status === 'awaiting_approval' && outcome.tickets?.length && adapter) {
      for (const ticket of outcome.tickets) {
        const cardRes = await adapter.sendApprovalCard(msg.conversationId, {
          ticketId: ticket.ticketId,
          title: ticket.title,
          summary: ticket.summary,
          diffPreview: ticket.diffPreview,
          riskLevel: ticket.riskLevel,
          expiresAt: ticket.expiresAt,
        });
        if (cardRes.ok && cardRes.channelMessageId) {
          this.store.setTicketChannelMessageId(ticket.ticketId, cardRes.channelMessageId);
        }
      }
      return outcome;
    }

    // 常规文本回复（未走终结型 send_message 工具时由协调器统一解析引用并发送；识别 <pass/> 静默退订）
    if (!sentViaTerminalTool && outcome.replyText && !isPassReply(outcome.replyText) && adapter) {
      const parsed = parseReplyTarget(outcome.replyText);
      if (!isPassReply(parsed.text)) {
        const resolved = resolveReplyTarget(assembled.indexMap, record, parsed.index);
        const quote = decideQuoteTarget({
          mode: this.quoteMode,
          replyText: parsed.text,
          records: history,
          current: record,
          explicitRecord: resolved.explicit && resolved.valid ? resolved.record : null,
          lockedUserId: input.lockedUserId,
          mention: msg.mentionsBot,
        });
        const sendRes = await adapter.sendMessage({
          channel: msg.channel,
          conversationId: msg.conversationId,
          text: parsed.text,
          quoteMessageId: quote.shouldQuote ? quote.quoteId : undefined,
          noQuote: !quote.shouldQuote,
        });
        if (sendRes?.ok) {
          actuallySent = true;
          this.recordBotMessageId(convKey, sendRes.messageId);
        }
        this.pushHistory(convKey, {
          id: sendRes?.messageId || `self-${this.now()}`,
          userId: 'pinobot',
          name: 'PinoBot',
          text: parsed.text,
          at: this.now(),
          self: true,
        });

        // 外部 IM 回复后按策略补发表情包（硬排除 local-webui）
        if (this.memePicker && msg.channel !== 'local-webui' && adapter.capabilities.supportsImageSend) {
          const gOv = msg.conversationKind === 'group' ? this.findGroupOverride(msg.channel, msg.conversationId) : undefined;
          const pickedMeme = this.memePicker.pickForReply({
            channel: msg.channel,
            conversationId: msg.conversationId,
            replyText: parsed.text,
            memeEnabledOverride: gOv?.memeEnabled,
          });
          if (pickedMeme) {
            await adapter.sendMessage({
              channel: msg.channel,
              conversationId: msg.conversationId,
              text: '',
              noQuote: true,
              images: [{ localPath: pickedMeme.filePath, mimeType: pickedMeme.mimeType }],
            });
          }
        }
      }
    }

    // 维护智能追问跟随状态机与主动旁听冷却
    if (msg.conversationKind === 'group') {
      const now = this.now();
      if (triggerMode === 'proactive') {
        this.lastProactiveAt.set(convKey, now);
      } else if (triggerMode === 'mention' && actuallySent) {
        this.followups.set(convKey, {
          userId: msg.sender.id,
          userName: msg.sender.displayName,
          topicSummary: truncateText(record.text, 40),
          startedAt: now,
          expiresAt: now + this.followupWindowMs,
          remainingTurns: this.followupMaxTurns,
          interveningCount: 0,
        });
      } else if (triggerMode === 'followup') {
        if (!actuallySent) {
          this.followups.delete(convKey);
        } else {
          const cur = this.followups.get(convKey);
          if (cur && cur.userId === msg.sender.id) {
            cur.remainingTurns -= 1;
            cur.interveningCount = 0;
            cur.expiresAt = now + this.followupWindowMs;
            if (cur.remainingTurns <= 0) {
              this.followups.delete(convKey);
            }
          }
        }
      }
    }

    // 只读异步沉淀已达热度的新话题簇到长期记忆（不影响主响应）
    const scope = this.resolveMemoryScope(msg.channel, msg.conversationKind, msg.conversationId, msg.sender.id);
    const ready = this.topicCache.exportReadyClusters(convKey, this.now(), { minMessages: 3 });
    if (ready.length > 0) {
      await this.memoryLearner.consumeClusters(scope.scopeKind, scope.scopeId, ready, scope.channel);
    }

    return outcome;
  }

  cancelPending(conversationKey: string, reason = 'cancelled'): void {
    this.burst.cancel(conversationKey, reason);
  }

  dispose(): void {
    this.burst.dispose();
    this.topicCache.clear();
    this.followups.clear();
    this.botSentMessageIds.clear();
    this.lastProactiveAt.clear();
  }
}
