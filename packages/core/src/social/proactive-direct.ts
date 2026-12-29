/**
 * 通用定时主动私发调度器（ProactiveDirectScheduler）。
 *
 * 硬规则：
 * - 仅向外部 IM 通道（qq-onebot / dingtalk / feishu）的指定目标发送；
 * - 永远排除 local-webui 控制台对话框；
 * - 支持免打扰时段（如 0-8 点）与每日发送次数上限。
 */

import type { PinoSqliteStore } from '../db/sqlite-store';
import type { ChannelAdapter, ChannelType, LlmCaller, ProactiveDirectConfig, ProactiveDirectTarget } from '../types';

export const DEFAULT_PROACTIVE_DIRECT_CONFIG: ProactiveDirectConfig = {
  enabled: false,
  targets: [],
  quietStartHour: 0,
  quietEndHour: 8,
  maxPerDay: 1,
  maxChars: 60,
  checkIntervalMinutes: 30,
};

function isInQuietHours(hour: number, startHour: number, endHour: number): boolean {
  const s = ((Math.floor(startHour) % 24) + 24) % 24;
  const e = ((Math.floor(endHour) % 24) + 24) % 24;
  if (s === e) return false;
  if (s < e) return hour >= s && hour < e;
  return hour >= s || hour < e;
}

function localDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export class ProactiveDirectScheduler {
  private readonly store: PinoSqliteStore;
  private readonly getAdapter: (channel: ChannelType) => ChannelAdapter | undefined;
  private readonly llm: LlmCaller;
  private readonly getPersona: () => string;
  private readonly now: () => number;
  private config: ProactiveDirectConfig;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly dailyCounts = new Map<string, number>();

  constructor(options: {
    store: PinoSqliteStore;
    getAdapter: (channel: ChannelType) => ChannelAdapter | undefined;
    llm: LlmCaller;
    getPersona: () => string;
    config?: Partial<ProactiveDirectConfig>;
    now?: () => number;
  }) {
    this.store = options.store;
    this.getAdapter = options.getAdapter;
    this.llm = options.llm;
    this.getPersona = options.getPersona;
    this.now = options.now || (() => Date.now());
    this.config = this.sanitizeConfig({ ...DEFAULT_PROACTIVE_DIRECT_CONFIG, ...(options.config || {}) });
  }

  private sanitizeConfig(raw: ProactiveDirectConfig): ProactiveDirectConfig {
    const targets: ProactiveDirectTarget[] = (Array.isArray(raw.targets) ? raw.targets : [])
      .filter((t) => t && (t.channel as string) !== 'local-webui' && String(t.userId || '').trim())
      .map((t) => ({
        channel: t.channel,
        userId: String(t.userId).trim(),
        label: t.label ? String(t.label).trim() : undefined,
      }));
    return {
      enabled: raw.enabled === true,
      targets,
      quietStartHour: Math.max(0, Math.min(23, Math.floor(Number(raw.quietStartHour) || 0))),
      quietEndHour: Math.max(0, Math.min(23, Math.floor(Number(raw.quietEndHour) || 8))),
      maxPerDay: Math.max(1, Math.min(20, Math.floor(Number(raw.maxPerDay) || 1))),
      maxChars: Math.max(10, Math.min(240, Math.floor(Number(raw.maxChars) || 60))),
      checkIntervalMinutes: Math.max(5, Math.min(360, Math.floor(Number(raw.checkIntervalMinutes) || 30))),
    };
  }

  updateConfig(patch: Partial<ProactiveDirectConfig>): void {
    this.config = this.sanitizeConfig({ ...this.config, ...patch });
    if (this.timer) {
      this.stop();
      this.start();
    }
  }

  start(): void {
    if (this.timer || !this.config.enabled) return;
    const ms = this.config.checkIntervalMinutes * 60_000;
    this.timer = setInterval(() => {
      void this.tick().catch(() => {});
    }, ms);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(force = false): Promise<Array<{ channel: string; userId: string; sent: boolean; reason?: string }>> {
    const results: Array<{ channel: string; userId: string; sent: boolean; reason?: string }> = [];
    if (!this.config.enabled && !force) return results;

    const nowMs = this.now();
    const hour = new Date(nowMs).getHours();
    if (!force && isInQuietHours(hour, this.config.quietStartHour, this.config.quietEndHour)) {
      return this.config.targets.map((t) => ({ channel: t.channel, userId: t.userId, sent: false, reason: 'quiet_hours' }));
    }

    const dayKey = localDayKey(nowMs);
    for (const target of this.config.targets) {
      if ((target.channel as string) === 'local-webui') continue;
      const counterKey = `${dayKey}:${target.channel}:${target.userId}`;
      const used = this.dailyCounts.get(counterKey) || 0;
      if (!force && used >= this.config.maxPerDay) {
        results.push({ channel: target.channel, userId: target.userId, sent: false, reason: 'daily_limit' });
        continue;
      }
      const adapter = this.getAdapter(target.channel);
      if (!adapter) {
        results.push({ channel: target.channel, userId: target.userId, sent: false, reason: 'adapter_offline' });
        continue;
      }

      const mems = this.store.listMemories({ channel: target.channel, scopeKind: 'user', scopeId: target.userId, limit: 5 });
      const memHint = mems.length > 0 ? `近期关于对方的记忆：\n${mems.map((m) => `- ${m.content}`).join('\n')}` : '';
      const llmRes = await this.llm({
        system: this.getPersona(),
        user: `请像真人在聊天软件上一样，给对方发一句自然简短的主动问候（不超过 ${this.config.maxChars} 字，不要解释原因）。\n${memHint}`.trim(),
        maxTokens: 120,
        temperature: 0.85,
      });
      const text = String(llmRes.text || '').trim().slice(0, this.config.maxChars);
      if (!llmRes.ok || !text) {
        results.push({ channel: target.channel, userId: target.userId, sent: false, reason: llmRes.error || 'empty_reply' });
        continue;
      }
      const conversationId = target.channel === 'qq-onebot' ? `private:${target.userId}` : target.userId;
      const sendRes = await adapter.sendMessage({
        channel: target.channel,
        conversationId,
        text,
        noQuote: true,
      });
      if (sendRes.ok) {
        this.dailyCounts.set(counterKey, used + 1);
        results.push({ channel: target.channel, userId: target.userId, sent: true });
      } else {
        results.push({ channel: target.channel, userId: target.userId, sent: false, reason: sendRes.error || 'send_failed' });
      }
    }
    return results;
  }
}
