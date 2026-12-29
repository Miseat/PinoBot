/**
 * 单会话日 Token 预算守卫：超额后自动降级为无工具单轮对话。
 */

import type { PinoSqliteStore } from '../db/sqlite-store';

export interface BudgetCheckResult {
  degraded: boolean;
  usedTokens: number;
  limitTokens: number;
}

export function startOfLocalDayMs(nowMs = Date.now()): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export class BudgetGuard {
  constructor(private readonly store: PinoSqliteStore) {}

  check(
    channel: string,
    conversationId: string,
    dailyLimitTokens: number,
    nowMs = Date.now(),
  ): BudgetCheckResult {
    const limit = Math.max(0, Math.floor(Number(dailyLimitTokens) || 0));
    if (limit <= 0) {
      return { degraded: false, usedTokens: 0, limitTokens: 0 };
    }
    const usedTokens = this.store.getDailyTokenUsage(channel, conversationId, startOfLocalDayMs(nowMs));
    return {
      degraded: usedTokens >= limit,
      usedTokens,
      limitTokens: limit,
    };
  }
}
