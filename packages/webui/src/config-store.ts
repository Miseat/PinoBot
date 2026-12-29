/**
 * PinoBot 本地安全配置存储（secrets/config.json）。
 *
 * 硬规则：
 * - 任何对外的 public 配置接口绝不回传明文 apiKey / adminToken / clientSecret / appSecret / accessToken；
 * - 更新时若密钥留空或为脱敏掩码值（含 ****），保留原明文不被误覆盖。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  ChannelType,
  GroupModerationPolicy,
  GroupOverrideConfig,
  MemePolicyConfig,
  ProactiveDirectConfig,
  SocialPolicyConfig,
} from '@pinobot/core';
import {
  DEFAULT_MEME_POLICY,
  DEFAULT_MODERATION_POLICY,
  DEFAULT_PROACTIVE_DIRECT_CONFIG,
} from '@pinobot/core';

export interface PinoLlmConfig {
  mode: 'demo' | 'live';
  provider: 'deepseek' | 'openai' | 'gemini';
  baseUrl: string;
  apiKey: string;
  model: string;
  dailyTokenLimit: number;
  systemPrompt: string;
  priceInputPerM: number;
  priceOutputPerM: number;
  priceCachePerM: number;
}

export interface PinoSecurityConfig {
  adminToken: string;
}

export interface PinoDingTalkConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  robotCode: string;
  ownerUserIds: string[];
  cardTemplateId: string;
  proactiveInGroup: boolean;
}

export interface PinoFeishuConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  ownerOpenIds: string[];
  proactiveInGroup: boolean;
}

export interface PinoQqOneBotConfig {
  enabled: boolean;
  wsUrl: string;
  accessToken: string;
  selfId: string;
  ownerUserIds: string[];
  groupWhitelist: string[];
  proactiveInGroup: boolean;
}

export interface PinoChannelsConfig {
  dingtalk: PinoDingTalkConfig;
  feishu: PinoFeishuConfig;
  qqOneBot: PinoQqOneBotConfig;
}

export interface PinoAppConfig {
  llm: PinoLlmConfig;
  security: PinoSecurityConfig;
  channels: PinoChannelsConfig;
  social: SocialPolicyConfig;
  groupOverrides: GroupOverrideConfig[];
  moderation: GroupModerationPolicy;
  meme: MemePolicyConfig;
  proactiveDirect: ProactiveDirectConfig;
}

export interface PublicPinoConfig {
  llm: {
    mode: 'demo' | 'live';
    provider: 'deepseek' | 'openai' | 'gemini';
    baseUrl: string;
    hasApiKey: boolean;
    apiKeyMasked: string;
    model: string;
    dailyTokenLimit: number;
    systemPrompt: string;
    priceInputPerM: number;
    priceOutputPerM: number;
    priceCachePerM: number;
  };
  security: {
    hasAdminToken: boolean;
  };
  channels: {
    dingtalk: {
      enabled: boolean;
      clientId: string;
      hasClientSecret: boolean;
      clientSecretMasked: string;
      robotCode: string;
      ownerUserIds: string[];
      cardTemplateId: string;
      proactiveInGroup: boolean;
    };
    feishu: {
      enabled: boolean;
      appId: string;
      hasAppSecret: boolean;
      appSecretMasked: string;
      ownerOpenIds: string[];
      proactiveInGroup: boolean;
    };
    qqOneBot: {
      enabled: boolean;
      wsUrl: string;
      hasAccessToken: boolean;
      accessTokenMasked: string;
      selfId: string;
      ownerUserIds: string[];
      groupWhitelist: string[];
      proactiveInGroup: boolean;
    };
  };
  social: SocialPolicyConfig;
  groupOverrides: GroupOverrideConfig[];
  moderation: GroupModerationPolicy;
  meme: MemePolicyConfig;
  proactiveDirect: ProactiveDirectConfig;
}

export const DEFAULT_SYSTEM_PROMPT =
  '你是 PinoBot，一个像真人在使用聊天软件一样自然交流、又能安全调用工具办事的 AI 助手。'
  + '平时说话简洁自然、不打官腔；涉及本地或服务器文件操作时严格遵守沙箱权限，'
  + '高危操作必须等待用户审批，绝不虚构未执行的工具结果。';

export const DEFAULT_SOCIAL_POLICY: SocialPolicyConfig = {
  proactiveInGroup: false,
  quoteMode: 'smart',
  burstInitialMs: 5000,
  burstMaxWaitMs: 12000,
  burstMaxMessages: 5,
  lockMaxDurationMs: 10000,
  ackHintText: '稍等，我翻下资料核对一眼~',
};

function defaultConfig(): PinoAppConfig {
  return {
    llm: {
      mode: 'demo',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      dailyTokenLimit: 0,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      priceInputPerM: 2,
      priceOutputPerM: 3,
      priceCachePerM: 0.2,
    },
    security: {
      adminToken: '',
    },
    channels: {
      dingtalk: {
        enabled: false,
        clientId: '',
        clientSecret: '',
        robotCode: '',
        ownerUserIds: [],
        cardTemplateId: '',
        proactiveInGroup: false,
      },
      feishu: {
        enabled: false,
        appId: '',
        appSecret: '',
        ownerOpenIds: [],
        proactiveInGroup: false,
      },
      qqOneBot: {
        enabled: false,
        wsUrl: 'ws://127.0.0.1:3001',
        accessToken: '',
        selfId: '',
        ownerUserIds: [],
        groupWhitelist: [],
        proactiveInGroup: false,
      },
    },
    social: { ...DEFAULT_SOCIAL_POLICY },
    groupOverrides: [],
    moderation: { ...DEFAULT_MODERATION_POLICY },
    meme: { ...DEFAULT_MEME_POLICY },
    proactiveDirect: { ...DEFAULT_PROACTIVE_DIRECT_CONFIG, targets: [] },
  };
}

export function maskSecret(value: string): string {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '****';
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

function normalizeIdList(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof val === 'string') return val.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function normalizeChannel(raw: unknown): ChannelType {
  if (raw === 'feishu' || raw === 'qq-onebot' || raw === 'local-webui') return raw;
  return 'dingtalk';
}

function normalizeGroupOverrides(val: unknown): GroupOverrideConfig[] {
  if (!Array.isArray(val)) return [];
  const out: GroupOverrideConfig[] = [];
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    const convId = String((item as any).conversationId || '').trim();
    if (!convId) continue;
    const entry: GroupOverrideConfig = {
      channel: normalizeChannel((item as any).channel),
      conversationId: convId,
      label: String((item as any).label || '').trim() || undefined,
      enabled: (item as any).enabled !== false,
      readOnly: (item as any).readOnly === true ? true : undefined,
      personaOverride: String((item as any).personaOverride || '').trim() || undefined,
    };
    if (typeof (item as any).proactiveInGroup === 'boolean') {
      entry.proactiveInGroup = (item as any).proactiveInGroup;
    }
    if (typeof (item as any).memeEnabled === 'boolean') {
      entry.memeEnabled = (item as any).memeEnabled;
    }
    if ((item as any).moderation && typeof (item as any).moderation === 'object') {
      entry.moderation = { ...(item as any).moderation };
    }
    out.push(entry);
  }
  return out;
}

function normalizeSocialPolicy(raw: any, fallback: SocialPolicyConfig): SocialPolicyConfig {
  const quoteMode = raw?.quoteMode === 'always' || raw?.quoteMode === 'off' || raw?.quoteMode === 'smart'
    ? raw.quoteMode
    : fallback.quoteMode;
  return {
    proactiveInGroup: typeof raw?.proactiveInGroup === 'boolean' ? raw.proactiveInGroup : fallback.proactiveInGroup,
    quoteMode,
    burstInitialMs: Number.isFinite(Number(raw?.burstInitialMs))
      ? Math.max(200, Math.floor(Number(raw.burstInitialMs)))
      : fallback.burstInitialMs,
    burstMaxWaitMs: Number.isFinite(Number(raw?.burstMaxWaitMs))
      ? Math.max(500, Math.floor(Number(raw.burstMaxWaitMs)))
      : fallback.burstMaxWaitMs,
    burstMaxMessages: Number.isFinite(Number(raw?.burstMaxMessages))
      ? Math.max(1, Math.floor(Number(raw.burstMaxMessages)))
      : fallback.burstMaxMessages,
    lockMaxDurationMs: Number.isFinite(Number(raw?.lockMaxDurationMs))
      ? Math.max(1000, Math.floor(Number(raw.lockMaxDurationMs)))
      : fallback.lockMaxDurationMs,
    ackHintText: String(raw?.ackHintText ?? fallback.ackHintText).trim() || fallback.ackHintText,
  };
}

function normalizePrice(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function applySecretPatch(current: string, incoming: unknown, clearFlag?: boolean): string {
  if (clearFlag) return '';
  if (typeof incoming !== 'string') return current;
  const candidate = incoming.trim();
  if (!candidate) return current;
  if (candidate === maskSecret(current) || candidate.includes('****')) return current;
  return candidate;
}

export class PinoConfigStore {
  private readonly filePath: string;
  private config: PinoAppConfig;

  constructor(configFilePath: string) {
    this.filePath = configFilePath;
    this.config = this.loadFromDisk();
  }

  private loadFromDisk(): PinoAppConfig {
    const base = defaultConfig();
    try {
      if (!fs.existsSync(this.filePath)) return base;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const llm = raw?.llm || {};
      const sec = raw?.security || {};
      const dt = raw?.channels?.dingtalk || {};
      const fsCfg = raw?.channels?.feishu || {};
      const qqCfg = raw?.channels?.qqOneBot || {};
      const social = normalizeSocialPolicy(raw?.social, {
        ...base.social,
        proactiveInGroup: Boolean(dt.proactiveInGroup || fsCfg.proactiveInGroup || qqCfg.proactiveInGroup),
      });
      return {
        llm: {
          mode: llm.mode === 'live' ? 'live' : 'demo',
          provider: llm.provider === 'openai' || llm.provider === 'gemini' ? llm.provider : 'deepseek',
          baseUrl: String(llm.baseUrl ?? base.llm.baseUrl).trim(),
          apiKey: String(llm.apiKey ?? '').trim(),
          model: String(llm.model ?? base.llm.model).trim() || base.llm.model,
          dailyTokenLimit: Math.max(0, Math.floor(Number(llm.dailyTokenLimit) || 0)),
          systemPrompt: String(llm.systemPrompt ?? base.llm.systemPrompt).trim() || base.llm.systemPrompt,
          priceInputPerM: normalizePrice(llm.priceInputPerM, base.llm.priceInputPerM),
          priceOutputPerM: normalizePrice(llm.priceOutputPerM, base.llm.priceOutputPerM),
          priceCachePerM: normalizePrice(llm.priceCachePerM, base.llm.priceCachePerM),
        },
        security: {
          adminToken: String(sec.adminToken ?? '').trim(),
        },
        channels: {
          dingtalk: {
            enabled: dt.enabled === true,
            clientId: String(dt.clientId ?? '').trim(),
            clientSecret: String(dt.clientSecret ?? '').trim(),
            robotCode: String(dt.robotCode ?? '').trim(),
            ownerUserIds: normalizeIdList(dt.ownerUserIds),
            cardTemplateId: String(dt.cardTemplateId ?? '').trim(),
            proactiveInGroup: dt.proactiveInGroup === true,
          },
          feishu: {
            enabled: fsCfg.enabled === true,
            appId: String(fsCfg.appId ?? '').trim(),
            appSecret: String(fsCfg.appSecret ?? '').trim(),
            ownerOpenIds: normalizeIdList(fsCfg.ownerOpenIds),
            proactiveInGroup: fsCfg.proactiveInGroup === true,
          },
          qqOneBot: {
            enabled: qqCfg.enabled === true,
            wsUrl: String(qqCfg.wsUrl ?? base.channels.qqOneBot.wsUrl).trim() || base.channels.qqOneBot.wsUrl,
            accessToken: String(qqCfg.accessToken ?? '').trim(),
            selfId: String(qqCfg.selfId ?? '').trim(),
            ownerUserIds: normalizeIdList(qqCfg.ownerUserIds),
            groupWhitelist: normalizeIdList(qqCfg.groupWhitelist),
            proactiveInGroup: qqCfg.proactiveInGroup === true,
          },
        },
        social,
        groupOverrides: normalizeGroupOverrides(raw?.groupOverrides),
        moderation: { ...DEFAULT_MODERATION_POLICY, ...(raw?.moderation || {}) },
        meme: { ...DEFAULT_MEME_POLICY, ...(raw?.meme || {}) },
        proactiveDirect: {
          ...DEFAULT_PROACTIVE_DIRECT_CONFIG,
          ...(raw?.proactiveDirect || {}),
          targets: Array.isArray(raw?.proactiveDirect?.targets)
            ? raw.proactiveDirect.targets.filter((t: any) => t && t.channel !== 'local-webui' && String(t.userId || '').trim())
            : [],
        },
      };
    } catch {
      return base;
    }
  }

  private saveToDisk(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.config, null, 2), 'utf8');
  }

  getInternalConfig(): PinoAppConfig {
    return {
      llm: { ...this.config.llm },
      security: { ...this.config.security },
      channels: {
        dingtalk: { ...this.config.channels.dingtalk, ownerUserIds: [...this.config.channels.dingtalk.ownerUserIds] },
        feishu: { ...this.config.channels.feishu, ownerOpenIds: [...this.config.channels.feishu.ownerOpenIds] },
        qqOneBot: {
          ...this.config.channels.qqOneBot,
          ownerUserIds: [...this.config.channels.qqOneBot.ownerUserIds],
          groupWhitelist: [...this.config.channels.qqOneBot.groupWhitelist],
        },
      },
      social: { ...this.config.social },
      groupOverrides: this.config.groupOverrides.map((o) => ({ ...o })),
      moderation: { ...this.config.moderation },
      meme: { ...this.config.meme },
      proactiveDirect: {
        ...this.config.proactiveDirect,
        targets: this.config.proactiveDirect.targets.map((t) => ({ ...t })),
      },
    };
  }

  getPublicConfig(): PublicPinoConfig {
    const dt = this.config.channels.dingtalk;
    const fsCfg = this.config.channels.feishu;
    const qqCfg = this.config.channels.qqOneBot;
    return {
      llm: {
        mode: this.config.llm.mode,
        provider: this.config.llm.provider,
        baseUrl: this.config.llm.baseUrl,
        hasApiKey: Boolean(this.config.llm.apiKey),
        apiKeyMasked: maskSecret(this.config.llm.apiKey),
        model: this.config.llm.model,
        dailyTokenLimit: this.config.llm.dailyTokenLimit,
        systemPrompt: this.config.llm.systemPrompt,
        priceInputPerM: this.config.llm.priceInputPerM,
        priceOutputPerM: this.config.llm.priceOutputPerM,
        priceCachePerM: this.config.llm.priceCachePerM,
      },
      security: {
        hasAdminToken: Boolean(this.config.security.adminToken),
      },
      channels: {
        dingtalk: {
          enabled: dt.enabled,
          clientId: dt.clientId,
          hasClientSecret: Boolean(dt.clientSecret),
          clientSecretMasked: maskSecret(dt.clientSecret),
          robotCode: dt.robotCode,
          ownerUserIds: [...dt.ownerUserIds],
          cardTemplateId: dt.cardTemplateId,
          proactiveInGroup: dt.proactiveInGroup,
        },
        feishu: {
          enabled: fsCfg.enabled,
          appId: fsCfg.appId,
          hasAppSecret: Boolean(fsCfg.appSecret),
          appSecretMasked: maskSecret(fsCfg.appSecret),
          ownerOpenIds: [...fsCfg.ownerOpenIds],
          proactiveInGroup: fsCfg.proactiveInGroup,
        },
        qqOneBot: {
          enabled: qqCfg.enabled,
          wsUrl: qqCfg.wsUrl,
          hasAccessToken: Boolean(qqCfg.accessToken),
          accessTokenMasked: maskSecret(qqCfg.accessToken),
          selfId: qqCfg.selfId,
          ownerUserIds: [...qqCfg.ownerUserIds],
          groupWhitelist: [...qqCfg.groupWhitelist],
          proactiveInGroup: qqCfg.proactiveInGroup,
        },
      },
      social: { ...this.config.social },
      groupOverrides: this.config.groupOverrides.map((o) => ({ ...o })),
      moderation: { ...this.config.moderation },
      meme: { ...this.config.meme },
      proactiveDirect: {
        ...this.config.proactiveDirect,
        targets: this.config.proactiveDirect.targets.map((t) => ({ ...t })),
      },
    };
  }

  update(patch: {
    llm?: Partial<PinoLlmConfig> & { clearApiKey?: boolean };
    security?: { adminToken?: string; clearAdminToken?: boolean };
    channels?: {
      dingtalk?: Partial<PinoDingTalkConfig> & { clearClientSecret?: boolean };
      feishu?: Partial<PinoFeishuConfig> & { clearAppSecret?: boolean };
      qqOneBot?: Partial<PinoQqOneBotConfig> & { clearAccessToken?: boolean };
    };
    social?: Partial<SocialPolicyConfig>;
    groupOverrides?: GroupOverrideConfig[];
    moderation?: Partial<GroupModerationPolicy>;
    meme?: Partial<MemePolicyConfig>;
    proactiveDirect?: Partial<ProactiveDirectConfig>;
  }): PublicPinoConfig {
    if (patch.llm) {
      const next = { ...this.config.llm };
      if (patch.llm.mode === 'live' || patch.llm.mode === 'demo') next.mode = patch.llm.mode;
      if (patch.llm.provider === 'deepseek' || patch.llm.provider === 'openai' || patch.llm.provider === 'gemini') {
        next.provider = patch.llm.provider;
      }
      if (typeof patch.llm.baseUrl === 'string') next.baseUrl = patch.llm.baseUrl.trim();
      if (typeof patch.llm.model === 'string' && patch.llm.model.trim()) next.model = patch.llm.model.trim();
      if (patch.llm.dailyTokenLimit != null) {
        next.dailyTokenLimit = Math.max(0, Math.floor(Number(patch.llm.dailyTokenLimit) || 0));
      }
      if (typeof patch.llm.systemPrompt === 'string' && patch.llm.systemPrompt.trim()) {
        next.systemPrompt = patch.llm.systemPrompt.trim();
      }
      if (patch.llm.priceInputPerM != null) next.priceInputPerM = normalizePrice(patch.llm.priceInputPerM, next.priceInputPerM);
      if (patch.llm.priceOutputPerM != null) next.priceOutputPerM = normalizePrice(patch.llm.priceOutputPerM, next.priceOutputPerM);
      if (patch.llm.priceCachePerM != null) next.priceCachePerM = normalizePrice(patch.llm.priceCachePerM, next.priceCachePerM);
      next.apiKey = applySecretPatch(next.apiKey, patch.llm.apiKey, patch.llm.clearApiKey);
      this.config.llm = next;
    }

    if (patch.security) {
      const nextSec = { ...this.config.security };
      if (patch.security.clearAdminToken) {
        nextSec.adminToken = '';
      } else if (typeof patch.security.adminToken === 'string' && patch.security.adminToken.trim()) {
        nextSec.adminToken = patch.security.adminToken.trim();
      }
      this.config.security = nextSec;
    }

    if (patch.channels?.dingtalk) {
      const cur = this.config.channels.dingtalk;
      const dtPatch = patch.channels.dingtalk;
      this.config.channels.dingtalk = {
        enabled: dtPatch.enabled !== undefined ? Boolean(dtPatch.enabled) : cur.enabled,
        clientId: dtPatch.clientId !== undefined ? String(dtPatch.clientId).trim() : cur.clientId,
        clientSecret: applySecretPatch(cur.clientSecret, dtPatch.clientSecret, dtPatch.clearClientSecret),
        robotCode: dtPatch.robotCode !== undefined ? String(dtPatch.robotCode).trim() : cur.robotCode,
        ownerUserIds: dtPatch.ownerUserIds !== undefined ? normalizeIdList(dtPatch.ownerUserIds) : cur.ownerUserIds,
        cardTemplateId: dtPatch.cardTemplateId !== undefined ? String(dtPatch.cardTemplateId).trim() : cur.cardTemplateId,
        proactiveInGroup: dtPatch.proactiveInGroup !== undefined ? Boolean(dtPatch.proactiveInGroup) : cur.proactiveInGroup,
      };
    }

    if (patch.channels?.feishu) {
      const cur = this.config.channels.feishu;
      const fsPatch = patch.channels.feishu;
      this.config.channels.feishu = {
        enabled: fsPatch.enabled !== undefined ? Boolean(fsPatch.enabled) : cur.enabled,
        appId: fsPatch.appId !== undefined ? String(fsPatch.appId).trim() : cur.appId,
        appSecret: applySecretPatch(cur.appSecret, fsPatch.appSecret, fsPatch.clearAppSecret),
        ownerOpenIds: fsPatch.ownerOpenIds !== undefined ? normalizeIdList(fsPatch.ownerOpenIds) : cur.ownerOpenIds,
        proactiveInGroup: fsPatch.proactiveInGroup !== undefined ? Boolean(fsPatch.proactiveInGroup) : cur.proactiveInGroup,
      };
    }

    if (patch.channels?.qqOneBot) {
      const cur = this.config.channels.qqOneBot;
      const qqPatch = patch.channels.qqOneBot;
      this.config.channels.qqOneBot = {
        enabled: qqPatch.enabled !== undefined ? Boolean(qqPatch.enabled) : cur.enabled,
        wsUrl: qqPatch.wsUrl !== undefined ? String(qqPatch.wsUrl).trim() : cur.wsUrl,
        accessToken: applySecretPatch(cur.accessToken, qqPatch.accessToken, qqPatch.clearAccessToken),
        selfId: qqPatch.selfId !== undefined ? String(qqPatch.selfId).trim() : cur.selfId,
        ownerUserIds: qqPatch.ownerUserIds !== undefined ? normalizeIdList(qqPatch.ownerUserIds) : cur.ownerUserIds,
        groupWhitelist: qqPatch.groupWhitelist !== undefined ? normalizeIdList(qqPatch.groupWhitelist) : cur.groupWhitelist,
        proactiveInGroup: qqPatch.proactiveInGroup !== undefined ? Boolean(qqPatch.proactiveInGroup) : cur.proactiveInGroup,
      };
    }

    if (patch.social) {
      this.config.social = normalizeSocialPolicy(patch.social, this.config.social);
    }

    if (patch.groupOverrides !== undefined) {
      this.config.groupOverrides = normalizeGroupOverrides(patch.groupOverrides);
    }

    if (patch.moderation) {
      this.config.moderation = { ...this.config.moderation, ...patch.moderation };
    }

    if (patch.meme) {
      this.config.meme = { ...this.config.meme, ...patch.meme };
    }

    if (patch.proactiveDirect) {
      const nextTargets = patch.proactiveDirect.targets !== undefined
        ? (Array.isArray(patch.proactiveDirect.targets)
          ? patch.proactiveDirect.targets.filter((t) => t && (t.channel as string) !== 'local-webui' && String(t.userId || '').trim())
          : [])
        : this.config.proactiveDirect.targets;
      this.config.proactiveDirect = {
        ...this.config.proactiveDirect,
        ...patch.proactiveDirect,
        targets: nextTargets,
      };
    }

    this.saveToDisk();
    return this.getPublicConfig();
  }
}
