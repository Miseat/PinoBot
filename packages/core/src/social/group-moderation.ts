/**
 * 通用自动群管控引擎（GroupModerationEngine）。
 *
 * 硬规则：
 * - 仅对外部 IM 群聊生效（channel !== 'local-webui' && conversationKind === 'group'）；
 * - 控制台对话框（local-webui）永远跳过，绝不误伤工作台交互；
 * - 按适配器能力（supportsModeration）执行撤回 / 禁言 / 踢人，不支持的平台优雅降级为提醒。
 */

import type { PinoSqliteStore } from '../db/sqlite-store';
import type { AgentTool, CanonicalMessage, ChannelAdapter, GroupModerationPolicy } from '../types';

export const DEFAULT_MODERATION_POLICY: GroupModerationPolicy = {
  enabled: false,
  scoreThreshold: 70,
  autoDelete: true,
  sendNotice: true,
  autoMute: true,
  muteThreshold: 3,
  muteMinutes: 60,
  autoKick: false,
  kickThreshold: 6,
  windowMinutes: 1440,
  dryRun: false,
  blockCardMessage: false,
  blockForwardMessage: false,
  strongKeywords: [],
  whitelistKeywords: [],
  whitelistUserIds: [],
  enableJoinRequestReview: false,
  aiModerationEnabled: false,
  aiModerationAllowKickPropose: false,
};

export interface ModerationDecision {
  triggered: boolean;
  reason?: 'blacklist' | 'word_rule' | 'strong_keyword' | 'card_message' | 'forward_message';
  score?: number;
  matchedKeywords?: string[];
  violationCount?: number;
  actionsTaken: string[];
  noticeText?: string;
}

const CARD_MSG_RE = /\[CQ:(?:json|xml)|当前QQ版本不支持此应用/i;
const FORWARD_MSG_RE = /\[(?:合并转发|forward)\]/i;

function parseScoredKeyword(entry: string, fallbackScore: number): { word: string; score: number } | null {
  const s = String(entry || '').trim();
  if (!s) return null;
  const idx = s.lastIndexOf('|');
  if (idx > 0) {
    const word = s.slice(0, idx).trim();
    const score = Number(s.slice(idx + 1).trim());
    if (word) return { word, score: Number.isFinite(score) && score > 0 ? score : fallbackScore };
  }
  return { word: s, score: fallbackScore };
}

export class GroupModerationEngine {
  private readonly store: PinoSqliteStore;
  private readonly now: () => number;
  private defaultPolicy: GroupModerationPolicy;
  private readonly violations = new Map<string, number[]>();

  constructor(options: {
    store: PinoSqliteStore;
    policy?: Partial<GroupModerationPolicy>;
    now?: () => number;
  }) {
    this.store = options.store;
    this.now = options.now || (() => Date.now());
    this.defaultPolicy = { ...DEFAULT_MODERATION_POLICY, ...(options.policy || {}) };
  }

  updatePolicy(policy: Partial<GroupModerationPolicy>): void {
    this.defaultPolicy = { ...this.defaultPolicy, ...policy };
  }

  getPolicy(): GroupModerationPolicy {
    return { ...this.defaultPolicy };
  }

  async evaluateAndEnforce(
    msg: CanonicalMessage,
    adapter?: ChannelAdapter,
    groupPolicyOverride?: Partial<GroupModerationPolicy>,
  ): Promise<ModerationDecision> {
    // 硬隔离：本机控制台对话框与非群聊绝不触发自动群管控
    if (msg.channel === 'local-webui' || msg.conversationKind !== 'group') {
      return { triggered: false, actionsTaken: [] };
    }
    // 主人 / 群管豁免自动惩罚
    if (msg.sender.role === 'owner' || msg.sender.role === 'admin' || msg.sender.isBot) {
      return { triggered: false, actionsTaken: [] };
    }

    const policy: GroupModerationPolicy = {
      ...this.defaultPolicy,
      ...(groupPolicyOverride || {}),
    };
    if (!policy.enabled) {
      return { triggered: false, actionsTaken: [] };
    }

    // 白名单用户直接豁免
    const wlUsers = Array.isArray(policy.whitelistUserIds) ? policy.whitelistUserIds : [];
    if (wlUsers.includes(msg.sender.id)) {
      return { triggered: false, actionsTaken: [] };
    }

    const pureGroupId = String(msg.conversationId || '').replace(/^group:/, '').trim();
    const blEntries = this.store.listBlacklist({
      channel: msg.channel,
      scopeId: pureGroupId,
      includeGlobal: true,
      activeOnly: true,
    });
    const isBlacklisted = blEntries.some((b) => b.userId === msg.sender.id);

    const textRaw = String(msg.text || '');
    const textLower = textRaw.toLowerCase();
    const wlKeywords = Array.isArray(policy.whitelistKeywords)
      ? policy.whitelistKeywords.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
      : [];
    const hitWhitelistKeyword = wlKeywords.some((kw) => textLower.includes(kw));

    let matchedReason: ModerationDecision['reason'];
    let totalScore = 0;
    const matchedKeywords: string[] = [];

    if (isBlacklisted) {
      matchedReason = 'blacklist';
      totalScore = Math.max(policy.scoreThreshold, 100);
    } else if (policy.blockCardMessage && (msg.attachments.some((a) => a.kind === 'card') || CARD_MSG_RE.test(textRaw))) {
      matchedReason = 'card_message';
      totalScore = policy.scoreThreshold;
    } else if (policy.blockForwardMessage && (msg.attachments.some((a) => String((a.meta as any)?.type || '') === 'forward') || FORWARD_MSG_RE.test(textRaw))) {
      matchedReason = 'forward_message';
      totalScore = policy.scoreThreshold;
    } else if (!hitWhitelistKeyword) {
      const strongList = Array.isArray(policy.strongKeywords) ? policy.strongKeywords : [];
      for (const entry of strongList) {
        const parsed = parseScoredKeyword(entry, Math.max(policy.scoreThreshold, 100));
        if (parsed && textLower.includes(parsed.word.toLowerCase())) {
          matchedReason = 'strong_keyword';
          totalScore = Math.max(policy.scoreThreshold, parsed.score);
          matchedKeywords.push(parsed.word);
        }
      }
      if (!matchedReason) {
        const rules = this.store.listModerationRules({
          channel: msg.channel,
          scopeId: pureGroupId,
          includeGlobal: true,
          activeOnly: true,
        });
        if (textLower && rules.length > 0) {
          for (const r of rules) {
            const kw = r.keyword.toLowerCase();
            if (kw && textLower.includes(kw)) {
              totalScore += r.score;
              matchedKeywords.push(r.keyword);
            }
          }
          if (totalScore >= policy.scoreThreshold) {
            matchedReason = 'word_rule';
          }
        }
      }
    }

    if (!matchedReason) {
      return { triggered: false, actionsTaken: [] };
    }

    // 记录窗口期违规次数
    const now = this.now();
    const windowMs = Math.max(60_000, policy.windowMinutes * 60_000);
    const vKey = `${msg.channel}:${pureGroupId}:${msg.sender.id}`;
    const recent = (this.violations.get(vKey) || []).filter((ts) => now - ts <= windowMs);
    recent.push(now);
    this.violations.set(vKey, recent);
    const violationCount = recent.length;

    const actionsTaken: string[] = [];
    const canModerate = Boolean(adapter?.capabilities?.supportsModeration);

    if (policy.dryRun) {
      actionsTaken.push('dry_run');
    } else {
      if (policy.autoDelete && canModerate && adapter?.deleteMessage) {
        const del = await adapter.deleteMessage(msg.conversationId, msg.messageId);
        actionsTaken.push(del.ok ? 'deleted' : `delete_failed:${del.error || 'unknown'}`);
      }

      if (policy.autoKick && violationCount >= policy.kickThreshold && canModerate && adapter?.kickMember) {
        const kick = await adapter.kickMember(msg.conversationId, msg.sender.id);
        actionsTaken.push(kick.ok ? 'kicked' : `kick_failed:${kick.error || 'unknown'}`);
      } else if (policy.autoMute && violationCount >= policy.muteThreshold && canModerate && adapter?.muteMember) {
        const durationSec = Math.max(60, Math.floor(policy.muteMinutes * 60));
        const mute = await adapter.muteMember(msg.conversationId, msg.sender.id, durationSec);
        actionsTaken.push(mute.ok ? `muted_${policy.muteMinutes}m` : `mute_failed:${mute.error || 'unknown'}`);
      }
    }

    if (actionsTaken.length === 0) {
      actionsTaken.push('recorded_only');
    }

    const detailMap: Record<NonNullable<ModerationDecision['reason']>, string> = {
      blacklist: '命中黑名单',
      strong_keyword: `命中强关键词（${matchedKeywords.join(', ')}）`,
      card_message: '触发禁卡片消息策略',
      forward_message: '触发禁合并转发策略',
      word_rule: `触发违禁规则（累计分 ${totalScore}/${policy.scoreThreshold}）`,
    };
    const detail = detailMap[matchedReason];
    const noticeText = policy.sendNotice
      ? `@${msg.sender.displayName} 消息${detail}（近窗口第 ${violationCount} 次）${policy.dryRun ? '（演练模式，未实际执行）' : '，已按群规处理。'}`
      : undefined;

    if (noticeText && adapter) {
      await adapter.sendMessage({
        channel: msg.channel,
        conversationId: msg.conversationId,
        text: noticeText,
        mentionUserIds: [msg.sender.id],
        noQuote: true,
      });
    }

    return {
      triggered: true,
      reason: matchedReason,
      score: totalScore,
      matchedKeywords,
      violationCount,
      actionsTaken,
      noticeText,
    };
  }
}

export interface GroupModerationToolsOptions {
  store: PinoSqliteStore;
  adapter: ChannelAdapter;
  ownerIds?: Set<string>;
  knownAdminIds?: Set<string>;
  botIds?: Set<string>;
}

/**
 * 构建供群主/管理员/主人在外部 IM 群聊中调用的群管工具集。
 * - 硬限定 onlyGroup: true、allowInGroup: true、allowedRoles: ['owner', 'admin']；
 * - 仅操作当前群作用域，严禁对主人/其他管理员/机器人自身执行禁言、踢人或拉黑。
 */
export function createGroupModerationTools(options: GroupModerationToolsOptions): AgentTool[] {
  const { store, adapter } = options;
  const ownerIds = options.ownerIds || new Set<string>();
  const knownAdminIds = options.knownAdminIds || new Set<string>();
  const botIds = options.botIds || new Set<string>();

  const checkCaller = (ctx: { channel: string; origin: string; senderRole: string }): string | null => {
    if (ctx.channel === 'local-webui' || ctx.origin !== 'group') {
      return '安全策略拦截：群管理操作仅限在外部 IM 群聊中执行';
    }
    if (ctx.senderRole !== 'owner' && ctx.senderRole !== 'admin') {
      return '安全策略拦截：仅主人、群主或群管理员可执行群管理操作';
    }
    return null;
  };

  const checkTargetProtected = (targetId: string, senderRole: string): string | null => {
    if (!targetId) return '目标用户 ID 不能为空';
    if (botIds.has(targetId)) return '安全策略拦截：不能对机器人自身执行该群管操作';
    if (ownerIds.has(targetId)) return '安全策略拦截：禁止对主人号执行禁言、踢人或拉黑';
    if (knownAdminIds.has(targetId) && senderRole !== 'owner') {
      return '安全策略拦截：群管理员不能对其他管理员执行禁言、踢人或拉黑';
    }
    return null;
  };

  const pureGroupIdOf = (conversationId: string) => String(conversationId || '').replace(/^group:/, '').trim();

  const deleteMsgTool: AgentTool<{ message_id: string }> = {
    name: 'group_delete_message',
    description: '撤回当前群聊中的指定消息（仅主人/群主/管理员可用）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner', 'admin'],
    allowInGroup: true,
    onlyGroup: true,
    parameters: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: '待撤回的消息 ID' },
      },
      required: ['message_id'],
    },
    async execute(args, ctx) {
      const denied = checkCaller(ctx);
      if (denied) return JSON.stringify({ ok: false, error: denied });
      if (!adapter.capabilities?.supportsModeration || !adapter.deleteMessage) {
        return JSON.stringify({ ok: false, error: '当前通道适配器不支持撤回消息' });
      }
      const mid = String(args?.message_id || '').trim();
      if (!mid) return JSON.stringify({ ok: false, error: 'message_id 不能为空' });
      const res = await adapter.deleteMessage(ctx.conversationId, mid);
      return JSON.stringify({ ok: res.ok, action: 'delete_message', messageId: mid, error: res.error });
    },
  };

  const muteTool: AgentTool<{ user_id: string; duration_minutes: number }> = {
    name: 'group_mute_member',
    description: '禁言当前群聊中的指定成员（仅主人/群主/管理员可用，禁止禁言主人/其他管理员）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner', 'admin'],
    allowInGroup: true,
    onlyGroup: true,
    parameters: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: '目标成员 QQ/用户 ID' },
        duration_minutes: { type: 'number', description: '禁言时长（分钟，范围 1~43200）' },
      },
      required: ['user_id', 'duration_minutes'],
    },
    async execute(args, ctx) {
      const denied = checkCaller(ctx);
      if (denied) return JSON.stringify({ ok: false, error: denied });
      if (!adapter.capabilities?.supportsModeration || !adapter.muteMember) {
        return JSON.stringify({ ok: false, error: '当前通道适配器不支持禁言成员' });
      }
      const uid = String(args?.user_id || '').trim();
      const targetErr = checkTargetProtected(uid, ctx.senderRole);
      if (targetErr) return JSON.stringify({ ok: false, error: targetErr });
      const mins = Math.max(1, Math.min(43200, Math.floor(Number(args?.duration_minutes) || 10)));
      const res = await adapter.muteMember(ctx.conversationId, uid, mins * 60);
      return JSON.stringify({ ok: res.ok, action: 'mute_member', userId: uid, durationMinutes: mins, error: res.error });
    },
  };

  const kickTool: AgentTool<{ user_id: string }> = {
    name: 'group_kick_member',
    description: '将指定成员移出当前群聊（仅主人/群主/管理员可用，禁止踢出主人/其他管理员）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner', 'admin'],
    allowInGroup: true,
    onlyGroup: true,
    parameters: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: '目标成员 QQ/用户 ID' },
      },
      required: ['user_id'],
    },
    async execute(args, ctx) {
      const denied = checkCaller(ctx);
      if (denied) return JSON.stringify({ ok: false, error: denied });
      if (!adapter.capabilities?.supportsModeration || !adapter.kickMember) {
        return JSON.stringify({ ok: false, error: '当前通道适配器不支持踢出成员' });
      }
      const uid = String(args?.user_id || '').trim();
      const targetErr = checkTargetProtected(uid, ctx.senderRole);
      if (targetErr) return JSON.stringify({ ok: false, error: targetErr });
      const res = await adapter.kickMember(ctx.conversationId, uid);
      return JSON.stringify({ ok: res.ok, action: 'kick_member', userId: uid, error: res.error });
    },
  };

  const addRuleTool: AgentTool<{ keyword: string; score?: number }> = {
    name: 'group_add_moderation_rule',
    description: '为当前群聊添加违禁词/屏蔽词规则（仅限本群作用域，仅主人/群主/管理员可用）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner', 'admin'],
    allowInGroup: true,
    onlyGroup: true,
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '违禁词关键词' },
        score: { type: 'number', description: '风险分值（默认 70）' },
      },
      required: ['keyword'],
    },
    async execute(args, ctx) {
      const denied = checkCaller(ctx);
      if (denied) return JSON.stringify({ ok: false, error: denied });
      const keyword = String(args?.keyword || '').trim();
      if (!keyword) return JSON.stringify({ ok: false, error: 'keyword 不能为空' });
      const pureGroupId = pureGroupIdOf(ctx.conversationId);
      if (!pureGroupId) return JSON.stringify({ ok: false, error: '无法解析当前群 ID' });
      const score = Math.max(1, Math.min(1000, Math.floor(Number(args?.score) || 70)));
      const saved = store.upsertModerationRule({
        channel: ctx.channel,
        scopeId: pureGroupId,
        keyword,
        score,
      });
      return JSON.stringify({ ok: true, action: 'add_moderation_rule', ruleId: saved.id, scopeId: pureGroupId, keyword, score });
    },
  };

  const addBlacklistTool: AgentTool<{ user_id: string; reason?: string }> = {
    name: 'group_add_blacklist',
    description: '将指定用户加入当前群聊黑名单（仅限本群作用域，仅主人/群主/管理员可用，禁止拉黑主人/其他管理员）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner', 'admin'],
    allowInGroup: true,
    onlyGroup: true,
    parameters: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: '目标用户 ID' },
        reason: { type: 'string', description: '拉黑原因（可选）' },
      },
      required: ['user_id'],
    },
    async execute(args, ctx) {
      const denied = checkCaller(ctx);
      if (denied) return JSON.stringify({ ok: false, error: denied });
      const uid = String(args?.user_id || '').trim();
      const targetErr = checkTargetProtected(uid, ctx.senderRole);
      if (targetErr) return JSON.stringify({ ok: false, error: targetErr });
      const pureGroupId = pureGroupIdOf(ctx.conversationId);
      if (!pureGroupId) return JSON.stringify({ ok: false, error: '无法解析当前群 ID' });
      const saved = store.upsertBlacklist({
        channel: ctx.channel,
        scopeId: pureGroupId,
        userId: uid,
        reason: args?.reason ? String(args.reason).trim() : undefined,
      });
      return JSON.stringify({ ok: true, action: 'add_blacklist', entryId: saved.id, scopeId: pureGroupId, userId: uid });
    },
  };

  return [deleteMsgTool, muteTool, kickTool, addRuleTool, addBlacklistTool];
}
