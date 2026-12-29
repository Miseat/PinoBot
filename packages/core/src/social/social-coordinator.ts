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
import type { ChatStyleEngine } from './chat-style';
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
  /** 跨群主动发言同群冷却时长（默认 10000ms；设为 0 关闭） */
  crossGroupCooldownMs?: number;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => any;
  clearTimeoutFn?: (handle: any) => void;
  ackHintText?: string;
  moderation?: GroupModerationEngine;
  memePicker?: MemePickerService;
  chatStyle?: ChatStyleEngine;
  randomFn?: () => number;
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

function formatRunFailureFallback(error?: string): string {
  const raw = String(error || '').trim();
  if (raw === 'deadline-exceeded') {
    return '刚才查超时了没跑完，要不你再试一次？';
  }
  if (raw === 'max-rounds-exceeded') {
    return '刚才绕了好几步还没查出结果，我先停下来了，你可以说得更具体一点我再试。';
  }
  if (raw === 'duplicate-tool-call-loop') {
    return '刚才调用工具卡住循环了，已自动中止，换个说法或检查下配置再试试？';
  }
  const sanitized = raw
    .replace(/\s+/g, ' ')
    .replace(/\b(sk-[a-zA-Z0-9_-]{8,}|Bearer\s+[^\s]+)\b/gi, '***')
    .slice(0, 60)
    .trim();
  if (sanitized) {
    return `刚才处理时接口开了个小差（${sanitized}），没能查完，你可以再发一次试试。`;
  }
  return '刚才处理时出了点状况没能查完，你可以再发一次试试。';
}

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
  private readonly crossGroupCooldownMs: number;
  private proactiveMessageThreshold?: number;
  private proactiveReplyProbability?: number;
  private proactivePseudoRandom?: boolean;
  private proactivePseudoRandomStep?: number;
  private proactiveMinIntervalMs?: number;
  private readonly randomFn: () => number;
  private readonly now: () => number;
  private ackHintText: string;
  private groupOverrides: GroupOverrideConfig[] = [];
  readonly moderation?: GroupModerationEngine;
  readonly memePicker?: MemePickerService;
  readonly chatStyle?: ChatStyleEngine;

  readonly topicCache = new EphemeralTopicCache();
  readonly burst: BurstCoordinator<{ msg: CanonicalMessage; lockedUserId?: string; lockedUserName?: string; topicName?: string }>;
  readonly memoryLearner: MemoryLearner;
  private readonly histories = new Map<string, SocialChatRecord[]>();
  private readonly knownAdmins = new Map<string, Set<string>>();
  private readonly knownOwners = new Map<string, Set<string>>();
  private readonly followups = new Map<string, FollowupSession>();
  private readonly botSentMessageIds = new Map<string, string[]>();
  private readonly lastProactiveAt = new Map<string, number>();
  private readonly proactiveMsgCount = new Map<string, number>();
  private readonly proactiveMissCount = new Map<string, number>();
  private readonly lastCrossGroupSendAt = new Map<string, number>();
  private readonly ackedRuns = new Set<string>();
  private readonly crossGroupTools: AgentTool[];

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
    this.crossGroupCooldownMs = Math.max(0, Math.floor(options.crossGroupCooldownMs ?? 10_000));
    this.randomFn = options.randomFn || (() => Math.random());
    this.now = options.now || (() => Date.now());
    this.ackHintText = options.ackHintText || '稍等，我翻下资料核对一眼~';
    this.moderation = options.moderation;
    this.memePicker = options.memePicker;
    this.chatStyle = options.chatStyle;
    this.burst = new BurstCoordinator({
      now: this.now,
      setTimeoutFn: options.setTimeoutFn,
      clearTimeoutFn: options.clearTimeoutFn,
    });
    this.memoryLearner = new MemoryLearner({ store: this.store, now: this.now });
    for (const adapter of options.adapters || []) {
      this.registerAdapter(adapter);
    }
    this.crossGroupTools = this.createCrossGroupTools();
    for (const tool of this.crossGroupTools) {
      this.runtime.registerTool(tool);
    }
  }

  private resolveTargetExternalChannel(originChannel: ChannelType): ChannelType | null {
    if (originChannel !== 'local-webui' && this.adapters.has(originChannel)) {
      return originChannel;
    }
    for (const ch of this.adapters.keys()) {
      if (ch !== 'local-webui') return ch;
    }
    return null;
  }

  private async collectKnownGroups(channel: ChannelType): Promise<Array<{
    groupId: string;
    conversationId: string;
    groupName: string;
    remark: string;
    enabled: boolean;
    recentCount: number;
  }>> {
    const map = new Map<string, {
      groupId: string;
      conversationId: string;
      groupName: string;
      remark: string;
      enabled: boolean;
      recentCount: number;
    }>();
    const ensure = (rawId: string) => {
      const groupId = String(rawId || '').replace(/^group:/, '').trim();
      if (!groupId) return null;
      let item = map.get(groupId);
      if (!item) {
        item = {
          groupId,
          conversationId: `group:${groupId}`,
          groupName: '',
          remark: '',
          enabled: true,
          recentCount: 0,
        };
        map.set(groupId, item);
      }
      return item;
    };

    const adapter = this.adapters.get(channel);
    if (adapter && typeof adapter.listGroups === 'function') {
      try {
        const liveGroups = await adapter.listGroups();
        for (const g of liveGroups || []) {
          const item = ensure(g.id);
          if (item && g.name) item.groupName = String(g.name).trim();
        }
      } catch {
        // 忽略适配器实时拉群失败，回退配置与历史缓存
      }
    }

    for (const ov of this.groupOverrides) {
      if (ov.channel !== channel && !String(ov.conversationId || '').startsWith('group:')) continue;
      if (ov.channel !== channel) continue;
      const item = ensure(ov.conversationId);
      if (!item) continue;
      if (ov.groupName) item.groupName = String(ov.groupName).trim();
      if (ov.label) item.remark = String(ov.label).trim();
      if (ov.enabled === false) item.enabled = false;
    }

    const prefix = `${channel}:group:`;
    for (const [key, list] of this.histories.entries()) {
      if (!key.startsWith(prefix)) continue;
      const item = ensure(key.slice(prefix.length));
      if (item) item.recentCount = list.length;
    }

    return [...map.values()];
  }

  private async resolveTargetGroup(channel: ChannelType, rawTarget: string): Promise<
    | { ok: true; group: { groupId: string; conversationId: string; groupName: string; remark: string; enabled: boolean; recentCount: number } }
    | { ok: false; error: string; candidates?: Array<{ groupId: string; groupName: string; remark: string }> }
  > {
    const clean = String(rawTarget || '').replace(/^group:/, '').trim();
    if (!clean) {
      return { ok: false, error: '未指定目标群（请提供群号、群名或备注名）' };
    }
    const groups = await this.collectKnownGroups(channel);
    const byId = groups.find((g) => g.groupId === clean);
    if (byId) return { ok: true, group: byId };

    const low = clean.toLowerCase();
    const exactName = groups.filter(
      (g) => (g.remark && g.remark.toLowerCase() === low) || (g.groupName && g.groupName.toLowerCase() === low),
    );
    if (exactName.length === 1) return { ok: true, group: exactName[0] };
    if (exactName.length > 1) {
      return {
        ok: false,
        error: `目标群「${clean}」匹配到多个群，请直接指定群号`,
        candidates: exactName.map((g) => ({ groupId: g.groupId, groupName: g.groupName, remark: g.remark })),
      };
    }

    const partial = groups.filter(
      (g) => (g.remark && g.remark.toLowerCase().includes(low)) || (g.groupName && g.groupName.toLowerCase().includes(low)),
    );
    if (partial.length === 1) return { ok: true, group: partial[0] };
    if (partial.length > 1) {
      return {
        ok: false,
        error: `目标群「${clean}」存在多个相似匹配，请直接指定群号`,
        candidates: partial.map((g) => ({ groupId: g.groupId, groupName: g.groupName, remark: g.remark })),
      };
    }

    if (/^\d{5,}$/.test(clean)) {
      const ov = this.findGroupOverride(channel, `group:${clean}`);
      return {
        ok: true,
        group: {
          groupId: clean,
          conversationId: `group:${clean}`,
          groupName: ov?.groupName || '',
          remark: ov?.label || '',
          enabled: ov?.enabled !== false,
          recentCount: (this.histories.get(`${channel}:group:${clean}`) || []).length,
        },
      };
    }

    return {
      ok: false,
      error: `未找到名为「${clean}」的群，可先调用 list_known_groups 查看可用群列表`,
      candidates: groups.slice(0, 10).map((g) => ({ groupId: g.groupId, groupName: g.groupName, remark: g.remark })),
    };
  }

  private createCrossGroupTools(): AgentTool[] {
    const listKnownGroups: AgentTool<Record<string, never>> = {
      name: 'list_known_groups',
      description: '列出机器人当前通道已加入或已配置的群聊（群号、群名、备注、启用状态），便于主人指定目标群。',
      riskLevel: 'L0_READ',
      allowedRoles: ['owner'],
      allowInGroup: true,
      parameters: { type: 'object', properties: {} },
      execute: async (_args, ctx) => {
        if (ctx.senderRole !== 'owner') {
          return JSON.stringify({ ok: false, error: '仅主人号可查看跨群列表' });
        }
        const targetChannel = this.resolveTargetExternalChannel(ctx.channel);
        if (!targetChannel) {
          return JSON.stringify({ ok: false, error: '当前没有可用的外部 IM 通道' });
        }
        const groups = await this.collectKnownGroups(targetChannel);
        return JSON.stringify({ ok: true, channel: targetChannel, count: groups.length, groups });
      },
    };

    const peekGroupContext: AgentTool<{ target_group: string }> = {
      name: 'peek_group_context',
      description: '只读查看目标群最近的聊天片段与该群长期记忆（常聊话题/梗），用于自然贴合目标群氛围发起话题。',
      riskLevel: 'L0_READ',
      allowedRoles: ['owner'],
      allowInGroup: true,
      parameters: {
        type: 'object',
        properties: {
          target_group: { type: 'string', description: '目标群号、群名或备注名' },
        },
        required: ['target_group'],
      },
      execute: async (args, ctx) => {
        if (ctx.senderRole !== 'owner') {
          return JSON.stringify({ ok: false, error: '仅主人号可查看其他群上下文' });
        }
        const targetChannel = this.resolveTargetExternalChannel(ctx.channel);
        if (!targetChannel) {
          return JSON.stringify({ ok: false, error: '当前没有可用的外部 IM 通道' });
        }
        const resolved = await this.resolveTargetGroup(targetChannel, args?.target_group);
        if (!resolved.ok) return JSON.stringify(resolved);
        const g = resolved.group;
        const recentMessages = this.getHistory(targetChannel, g.conversationId).slice(-8).map((r) => ({
          sender: r.self ? 'PinoBot' : r.name,
          text: truncateText(r.text, 120),
          at: r.at,
        }));
        const memories = this.store.listMemories({
          channel: targetChannel,
          scopeKind: 'group',
          scopeId: g.groupId,
          limit: 6,
        }).map((m) => ({ category: m.category, content: m.content }));
        return JSON.stringify({
          ok: true,
          channel: targetChannel,
          groupId: g.groupId,
          groupName: g.groupName,
          remark: g.remark,
          enabled: g.enabled,
          recentMessages,
          memories,
        });
      },
    };

    const sendToGroup: AgentTool<{ target_group: string; messages?: string[]; message?: string }> = {
      name: 'send_to_group',
      description: '受主人指令向指定目标群主动发送 1~2 条自然消息或发起新话题（自动校验停用群/白名单并套用目标群风格）。',
      riskLevel: 'L1_WRITE_REVERSIBLE',
      allowedRoles: ['owner'],
      allowInGroup: true,
      parameters: {
        type: 'object',
        properties: {
          target_group: { type: 'string', description: '目标群号、群名或备注名' },
          messages: {
            type: 'array',
            items: { type: 'string' },
            description: '要发送到目标群的 1~2 条自然简短消息',
          },
          message: {
            type: 'string',
            description: '可选：单条消息文本（与 messages 二选一）',
          },
        },
        required: ['target_group'],
      },
      describeAction: (args) => {
        const preview = Array.isArray(args?.messages) && args.messages.length > 0
          ? args.messages.join(' / ')
          : String(args?.message || '');
        return {
          title: `跨群发言：${String(args?.target_group || '')}`,
          summary: preview.slice(0, 160),
        };
      },
      execute: async (args, ctx) => {
        if (ctx.senderRole !== 'owner') {
          return JSON.stringify({ ok: false, error: '仅主人号可执行跨群发言' });
        }
        const targetChannel = this.resolveTargetExternalChannel(ctx.channel);
        if (!targetChannel) {
          return JSON.stringify({ ok: false, error: '当前没有可用的外部 IM 通道' });
        }
        const adapter = this.adapters.get(targetChannel);
        if (!adapter) {
          return JSON.stringify({ ok: false, error: `未找到通道适配器：${targetChannel}` });
        }
        const resolved = await this.resolveTargetGroup(targetChannel, args?.target_group);
        if (!resolved.ok) return JSON.stringify(resolved);
        const g = resolved.group;
        const groupOverride = this.findGroupOverride(targetChannel, g.conversationId);
        if (!g.enabled || groupOverride?.enabled === false) {
          return JSON.stringify({ ok: false, error: `目标群 ${g.groupId} 已停用，已拒绝跨群发言` });
        }
        if (typeof adapter.isGroupAllowed === 'function' && !adapter.isGroupAllowed(g.groupId)) {
          return JSON.stringify({ ok: false, error: `目标群 ${g.groupId} 不在该通道的群白名单内，已拒绝跨群发言` });
        }

        const targetConvKey = `${targetChannel}:${g.conversationId}`;
        const lastAt = this.lastCrossGroupSendAt.get(targetConvKey) || 0;
        if (this.crossGroupCooldownMs > 0 && lastAt > 0 && (this.now() - lastAt) < this.crossGroupCooldownMs) {
          const waitSec = Math.ceil((this.crossGroupCooldownMs - (this.now() - lastAt)) / 1000);
          return JSON.stringify({ ok: false, error: `跨群发言冷却中，请在 ${waitSec} 秒后再试` });
        }

        const rawList = Array.isArray(args?.messages) && args.messages.length > 0
          ? args.messages
          : (args?.message ? [args.message] : []);
        const styleCtx = this.chatStyle?.resolveForMessage({
          channel: targetChannel,
          conversationId: g.conversationId,
          conversationKind: 'group',
          groupOverride,
        });
        const cleanList: string[] = [];
        for (const rawItem of rawList) {
          let txt = String(rawItem || '').trim();
          if (!txt || isPassReply(txt)) continue;
          if (styleCtx?.active) {
            const filtered = styleCtx.postProcess(txt);
            if (!filtered || isPassReply(filtered)) continue;
            txt = filtered;
          }
          cleanList.push(txt);
          if (cleanList.length >= 2) break;
        }
        if (cleanList.length === 0) {
          return JSON.stringify({ ok: false, error: '待发送消息内容为空' });
        }

        const sentMessages: string[] = [];
        for (let i = 0; i < cleanList.length; i += 1) {
          if (sentMessages.length > 0 && this.multiMessageDelayMs > 0) {
            await this.sleepFn(this.multiMessageDelayMs);
          }
          const sendRes = await adapter.sendMessage({
            channel: targetChannel,
            conversationId: g.conversationId,
            text: cleanList[i],
            noQuote: true,
          });
          if (!sendRes?.ok) {
            if (sentMessages.length === 0) {
              return JSON.stringify({ ok: false, error: sendRes?.error || '跨群消息发送失败' });
            }
            break;
          }
          sentMessages.push(cleanList[i]);
          this.recordBotMessageId(targetConvKey, sendRes.messageId);
          this.pushHistory(targetConvKey, {
            id: sendRes.messageId || `xgrp-${this.now()}-${i}`,
            userId: 'pinobot',
            name: 'PinoBot',
            text: cleanList[i],
            at: this.now(),
            self: true,
          });
        }

        this.lastCrossGroupSendAt.set(targetConvKey, this.now());
        return JSON.stringify({
          ok: true,
          channel: targetChannel,
          targetGroupId: g.groupId,
          targetGroupName: g.remark || g.groupName || g.groupId,
          sentCount: sentMessages.length,
          sentMessages,
        });
      },
    };

    return [listKnownGroups, peekGroupContext, sendToGroup];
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
    if (policy.proactiveMessageThreshold !== undefined && Number.isFinite(Number(policy.proactiveMessageThreshold))) {
      this.proactiveMessageThreshold = Math.max(0, Math.floor(Number(policy.proactiveMessageThreshold)));
    }
    if (policy.proactiveReplyProbability !== undefined && Number.isFinite(Number(policy.proactiveReplyProbability))) {
      this.proactiveReplyProbability = Math.max(0, Math.min(1, Number(policy.proactiveReplyProbability)));
    }
    if (typeof policy.proactivePseudoRandom === 'boolean') {
      this.proactivePseudoRandom = policy.proactivePseudoRandom;
    }
    if (policy.proactivePseudoRandomStep !== undefined && Number.isFinite(Number(policy.proactivePseudoRandomStep))) {
      this.proactivePseudoRandomStep = Math.max(0, Math.min(1, Number(policy.proactivePseudoRandomStep)));
    }
    if (policy.proactiveMinIntervalSeconds !== undefined && Number.isFinite(Number(policy.proactiveMinIntervalSeconds))) {
      this.proactiveMinIntervalMs = Math.max(0, Math.floor(Number(policy.proactiveMinIntervalSeconds) * 1000));
    }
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
    const ackText = hint || this.ackHintText;
    const sendRes = await adapter.sendMessage({
      channel,
      conversationId,
      text: ackText,
      noQuote: true,
    });
    if (sendRes?.ok) {
      const convKey = `${channel}:${conversationId}`;
      this.recordBotMessageId(convKey, sendRes.messageId);
      this.pushHistory(convKey, {
        id: sendRes.messageId || `ack-${this.now()}`,
        userId: 'pinobot',
        name: 'PinoBot',
        text: ackText,
        at: this.now(),
        self: true,
      });
    }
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

    // 群聊主动接话：支持分群冷却 + 消息阈值/概率/伪随机步进，兼容原有问句触发逻辑
    if (effectiveProactive) {
      const effCooldownMs = groupOverride?.proactiveMinIntervalSeconds !== undefined
        ? Math.max(0, Math.floor(groupOverride.proactiveMinIntervalSeconds * 1000))
        : (this.proactiveMinIntervalMs !== undefined ? this.proactiveMinIntervalMs : this.proactiveCooldownMs);
      const lastPro = this.lastProactiveAt.get(convKey) || 0;
      const inCooldown = effCooldownMs > 0 && lastPro > 0 && (this.now() - lastPro) < effCooldownMs;

      const effThreshold = groupOverride?.proactiveMessageThreshold !== undefined
        ? Math.max(0, Math.floor(groupOverride.proactiveMessageThreshold))
        : this.proactiveMessageThreshold;
      let shouldStartBurst = false;

      if (!inCooldown) {
        if (effThreshold !== undefined && effThreshold > 0) {
          // 已配置消息阈值时严格遵守「计数阈值 + 概率/伪随机步进」，不再被问号绕过抢答
          const nextCount = (this.proactiveMsgCount.get(convKey) || 0) + 1;
          if (nextCount >= effThreshold) {
            this.proactiveMsgCount.set(convKey, 0);
            const baseProb = groupOverride?.proactiveReplyProbability !== undefined
              ? Math.max(0, Math.min(1, groupOverride.proactiveReplyProbability))
              : (this.proactiveReplyProbability !== undefined ? this.proactiveReplyProbability : 0.5);
            const pseudo = groupOverride?.proactivePseudoRandom !== undefined
              ? groupOverride.proactivePseudoRandom
              : Boolean(this.proactivePseudoRandom);
            const step = groupOverride?.proactivePseudoRandomStep !== undefined
              ? Math.max(0, Math.min(1, groupOverride.proactivePseudoRandomStep))
              : (this.proactivePseudoRandomStep ?? 0.01);
            const misses = this.proactiveMissCount.get(convKey) || 0;
            const effProb = Math.min(1, baseProb + (pseudo ? misses * step : 0));
            if (this.randomFn() < effProb) {
              this.proactiveMissCount.set(convKey, 0);
              shouldStartBurst = true;
            } else {
              this.proactiveMissCount.set(convKey, misses + 1);
            }
          } else {
            this.proactiveMsgCount.set(convKey, nextCount);
          }
        } else if (this.shouldProactivelyRespond(record, history)) {
          shouldStartBurst = true;
        }
      }

      if (shouldStartBurst) {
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
    const groupOverride = msg.conversationKind === 'group'
      ? this.findGroupOverride(msg.channel, msg.conversationId)
      : undefined;
    const styleCtx = this.chatStyle?.resolveForMessage({
      channel: msg.channel,
      conversationId: msg.conversationId,
      conversationKind: msg.conversationKind,
      groupOverride,
    });
    const activePersona = (input.personaOverride && input.personaOverride.trim())
      ? input.personaOverride.trim()
      : this.personaPrompt;
    const systemPrompt = PromptAssembler.buildStaticSystemPrompt(activePersona, styleCtx?.staticStyleBlock);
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
      dynamicStyleBlock: styleCtx?.dynamicStyleBlock,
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
        let text = chunk.messages[i];
        if (styleCtx?.active) {
          const filtered = styleCtx.postProcess(text);
          if (!filtered || isPassReply(filtered)) continue;
          text = filtered;
        }
        if (actuallySent && this.multiMessageDelayMs > 0) {
          await this.sleepFn(this.multiMessageDelayMs);
        }
        const sendRes = await adapter.sendMessage({
          channel: msg.channel,
          conversationId: msg.conversationId,
          text,
          quoteMessageId: !actuallySent && quote.shouldQuote ? quote.quoteId : undefined,
          noQuote: actuallySent || !quote.shouldQuote,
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
    const crossTools = msg.sender.role === 'owner' ? this.crossGroupTools : [];
    const candidateTools = [...this.getTools(), ...memoryTools, ...modTools, ...crossTools, sendTool];
    const recentTexts = history.slice(-4, -1).map((r) => r.text).filter(Boolean);
    const selectedTools = PromptAssembler.selectToolsByIntent({
      text: record.text,
      recentTexts,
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
      maxRounds: origin === 'group' || origin === 'member-direct' ? 5 : 8,
      deadlineMs: origin === 'group' || origin === 'member-direct' ? 30_000 : 120_000,
    });

    const wasAcked = this.ackedRuns.has(outcome.runId);
    try {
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
        const finalText = styleCtx?.active ? styleCtx.postProcess(parsed.text) : parsed.text;
        if (finalText && !isPassReply(finalText)) {
          const resolved = resolveReplyTarget(assembled.indexMap, record, parsed.index);
          const quote = decideQuoteTarget({
            mode: this.quoteMode,
            replyText: finalText,
            records: history,
            current: record,
            explicitRecord: resolved.explicit && resolved.valid ? resolved.record : null,
            lockedUserId: input.lockedUserId,
            mention: msg.mentionsBot,
          });
          const sendRes = await adapter.sendMessage({
            channel: msg.channel,
            conversationId: msg.conversationId,
            text: finalText,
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
            text: finalText,
            at: this.now(),
            self: true,
          });

          // 外部 IM 回复后按策略补发表情包（硬排除 local-webui）
          if (this.memePicker && msg.channel !== 'local-webui' && adapter.capabilities.supportsImageSend) {
            const gOv = msg.conversationKind === 'group' ? this.findGroupOverride(msg.channel, msg.conversationId) : undefined;
            const pickedMeme = this.memePicker.pickForReply({
              channel: msg.channel,
              conversationId: msg.conversationId,
              replyText: finalText,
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

      // 长任务/显式触发失败或已发回执却无正文收口兜底（绝不发完「稍等」就失联）
      if (!actuallySent && adapter) {
        let fallbackText = '';
        if (outcome.status === 'failed' && (wasAcked || triggerMode === 'direct' || triggerMode === 'mention')) {
          fallbackText = formatRunFailureFallback(outcome.error);
        } else if (
          outcome.status !== 'failed'
          && outcome.status !== 'awaiting_approval'
          && wasAcked
          && !sentViaTerminalTool
          && (!outcome.replyText || isPassReply(outcome.replyText))
        ) {
          fallbackText = '刚才核对完了，不过没查到有效结果。';
        }
        if (fallbackText) {
          const quote = decideQuoteTarget({
            mode: this.quoteMode,
            replyText: fallbackText,
            records: history,
            current: record,
            lockedUserId: input.lockedUserId,
            mention: msg.mentionsBot,
          });
          const sendRes = await adapter.sendMessage({
            channel: msg.channel,
            conversationId: msg.conversationId,
            text: fallbackText,
            quoteMessageId: quote.shouldQuote ? quote.quoteId : undefined,
            noQuote: !quote.shouldQuote,
          });
          if (sendRes?.ok) {
            actuallySent = true;
            this.recordBotMessageId(convKey, sendRes.messageId);
          }
          this.pushHistory(convKey, {
            id: sendRes?.messageId || `fallback-${this.now()}`,
            userId: 'pinobot',
            name: 'PinoBot',
            text: fallbackText,
            at: this.now(),
            self: true,
          });
        }
      }
    } finally {
      this.ackedRuns.delete(outcome.runId);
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
    this.proactiveMsgCount.clear();
    this.proactiveMissCount.clear();
    this.lastCrossGroupSendAt.clear();
  }
}
