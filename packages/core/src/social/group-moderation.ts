/**
 * 通用自动群管控引擎（GroupModerationEngine）。
 *
 * 硬规则：
 * - 仅对外部 IM 群聊生效（channel !== 'local-webui' && conversationKind === 'group'）；
 * - 控制台对话框（local-webui）永远跳过，绝不误伤工作台交互；
 * - 按适配器能力（supportsModeration）执行撤回 / 禁言 / 踢人，不支持的平台优雅降级为提醒。
 */

import type { PinoSqliteStore } from '../db/sqlite-store';
import type { CanonicalMessage, ChannelAdapter, GroupModerationPolicy } from '../types';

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
};

export interface ModerationDecision {
  triggered: boolean;
  reason?: 'blacklist' | 'word_rule';
  score?: number;
  matchedKeywords?: string[];
  violationCount?: number;
  actionsTaken: string[];
  noticeText?: string;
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

    const pureGroupId = String(msg.conversationId || '').replace(/^group:/, '').trim();
    const blEntries = this.store.listBlacklist({
      channel: msg.channel,
      scopeId: pureGroupId,
      includeGlobal: true,
      activeOnly: true,
    });
    const isBlacklisted = blEntries.some((b) => b.userId === msg.sender.id);

    let matchedReason: 'blacklist' | 'word_rule' | undefined;
    let totalScore = 0;
    const matchedKeywords: string[] = [];

    if (isBlacklisted) {
      matchedReason = 'blacklist';
      totalScore = Math.max(policy.scoreThreshold, 100);
    } else {
      const rules = this.store.listModerationRules({
        channel: msg.channel,
        scopeId: pureGroupId,
        includeGlobal: true,
        activeOnly: true,
      });
      const textLower = String(msg.text || '').toLowerCase();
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

    if (actionsTaken.length === 0) {
      actionsTaken.push('recorded_only');
    }

    const detail = matchedReason === 'blacklist'
      ? '命中黑名单'
      : `触发违禁规则（累计分 ${totalScore}/${policy.scoreThreshold}）`;
    const noticeText = policy.sendNotice
      ? `@${msg.sender.displayName} 消息${detail}（近窗口第 ${violationCount} 次），已按群规处理。`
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
