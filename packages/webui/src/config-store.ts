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
  ChatStyleConfig,
  ChatStyleExtraEntry,
  ChatStyleGlossaryEntry,
  ChatStyleGroupOverride,
  ChatStyleReplacementEntry,
  GroupModerationPolicy,
  GroupOverrideConfig,
  MemePolicyConfig,
  ProactiveDirectConfig,
  SocialPolicyConfig,
} from '@pinobot/core';
import {
  DEFAULT_CHAT_STYLE_CONFIG,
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
  temperature: number;
  maxOutputTokens: number;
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
  chatStyle: ChatStyleConfig;
}

export interface PublicPinoConfig {
  llm: {
    mode: 'demo' | 'live';
    provider: 'deepseek' | 'openai' | 'gemini';
    baseUrl: string;
    hasApiKey: boolean;
    apiKeyMasked: string;
    model: string;
    temperature: number;
    maxOutputTokens: number;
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
  chatStyle: ChatStyleConfig;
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
      temperature: 0.7,
      maxOutputTokens: 800,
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
    chatStyle: {
      ...DEFAULT_CHAT_STYLE_CONFIG,
      extraStyles: [],
      glossary: [],
      bannedPatterns: [],
      replacements: [],
      groupOverrides: [],
    },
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
      groupName: String((item as any).groupName || '').trim() || undefined,
      enabled: (item as any).enabled !== false,
      readOnly: (item as any).readOnly === true ? true : undefined,
      personaOverride: String((item as any).personaOverride || '').trim() || undefined,
    };
    if (typeof (item as any).proactiveInGroup === 'boolean') {
      entry.proactiveInGroup = (item as any).proactiveInGroup;
    }
    if ((item as any).proactiveMessageThreshold != null && Number.isFinite(Number((item as any).proactiveMessageThreshold))) {
      entry.proactiveMessageThreshold = Math.max(0, Math.floor(Number((item as any).proactiveMessageThreshold)));
    }
    if ((item as any).proactiveReplyProbability != null && Number.isFinite(Number((item as any).proactiveReplyProbability))) {
      entry.proactiveReplyProbability = Math.max(0, Math.min(1, Number((item as any).proactiveReplyProbability)));
    }
    if (typeof (item as any).proactivePseudoRandom === 'boolean') {
      entry.proactivePseudoRandom = (item as any).proactivePseudoRandom;
    }
    if ((item as any).proactivePseudoRandomStep != null && Number.isFinite(Number((item as any).proactivePseudoRandomStep))) {
      entry.proactivePseudoRandomStep = Math.max(0, Math.min(1, Number((item as any).proactivePseudoRandomStep)));
    }
    if ((item as any).proactiveMinIntervalSeconds != null && Number.isFinite(Number((item as any).proactiveMinIntervalSeconds))) {
      entry.proactiveMinIntervalSeconds = Math.max(0, Math.floor(Number((item as any).proactiveMinIntervalSeconds)));
    }
    if (typeof (item as any).cooldownNotice === 'boolean') {
      entry.cooldownNotice = (item as any).cooldownNotice;
    }
    if (typeof (item as any).enableRepeater === 'boolean') {
      entry.enableRepeater = (item as any).enableRepeater;
    }
    if (typeof (item as any).memoryAutoLearn === 'boolean') {
      entry.memoryAutoLearn = (item as any).memoryAutoLearn;
    }
    if (typeof (item as any).enablePrimaryStyle === 'boolean') {
      entry.enablePrimaryStyle = (item as any).enablePrimaryStyle;
    }
    if (typeof (item as any).disableStyleAll === 'boolean') {
      entry.disableStyleAll = (item as any).disableStyleAll;
    }
    if (typeof (item as any).primaryStyleOverride === 'string' && (item as any).primaryStyleOverride.trim()) {
      entry.primaryStyleOverride = (item as any).primaryStyleOverride.trim();
    }
    if (Array.isArray((item as any).extraStylesOverride)) {
      entry.extraStylesOverride = normalizeExtraStyles((item as any).extraStylesOverride);
    }
    if (typeof (item as any).memeEnabled === 'boolean') {
      entry.memeEnabled = (item as any).memeEnabled;
    }
    if ((item as any).moderation && typeof (item as any).moderation === 'object') {
      entry.moderation = normalizeModerationPatch((item as any).moderation);
    }
    out.push(entry);
  }
  return out;
}

function normalizeStringListField(val: unknown): string[] | undefined {
  if (val === undefined) return undefined;
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof val === 'string') return val.split(/[,，\r\n]+/).map((x) => x.trim()).filter(Boolean);
  return undefined;
}

function normalizeModerationPatch(raw: any): Partial<GroupModerationPolicy> {
  const out: Partial<GroupModerationPolicy> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const bk of ['enabled', 'autoDelete', 'sendNotice', 'autoMute', 'autoKick', 'dryRun', 'blockCardMessage', 'blockForwardMessage', 'enableJoinRequestReview', 'aiModerationEnabled', 'aiModerationAllowKickPropose'] as const) {
    if (typeof raw[bk] === 'boolean') out[bk] = raw[bk];
  }
  for (const nk of ['scoreThreshold', 'muteThreshold', 'muteMinutes', 'kickThreshold', 'windowMinutes'] as const) {
    if (raw[nk] !== undefined && raw[nk] !== null && raw[nk] !== '' && Number.isFinite(Number(raw[nk]))) {
      out[nk] = Math.max(1, Math.floor(Number(raw[nk])));
    }
  }
  for (const lk of ['strongKeywords', 'whitelistKeywords', 'whitelistUserIds'] as const) {
    const parsed = normalizeStringListField(raw[lk]);
    if (parsed !== undefined) out[lk] = parsed;
  }
  return out;
}

function normalizeSocialPolicy(raw: any, fallback: SocialPolicyConfig): SocialPolicyConfig {
  const quoteMode = raw?.quoteMode === 'always' || raw?.quoteMode === 'off' || raw?.quoteMode === 'smart'
    ? raw.quoteMode
    : fallback.quoteMode;
  const out: SocialPolicyConfig = {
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
  const msgTh = raw?.proactiveMessageThreshold ?? fallback.proactiveMessageThreshold;
  if (msgTh != null && Number.isFinite(Number(msgTh))) {
    out.proactiveMessageThreshold = Math.max(0, Math.floor(Number(msgTh)));
  }
  const prob = raw?.proactiveReplyProbability ?? fallback.proactiveReplyProbability;
  if (prob != null && Number.isFinite(Number(prob))) {
    out.proactiveReplyProbability = Math.max(0, Math.min(1, Number(prob)));
  }
  const pseudo = raw?.proactivePseudoRandom ?? fallback.proactivePseudoRandom;
  if (typeof pseudo === 'boolean') {
    out.proactivePseudoRandom = pseudo;
  }
  const step = raw?.proactivePseudoRandomStep ?? fallback.proactivePseudoRandomStep;
  if (step != null && Number.isFinite(Number(step))) {
    out.proactivePseudoRandomStep = Math.max(0, Math.min(1, Number(step)));
  }
  const minInt = raw?.proactiveMinIntervalSeconds ?? fallback.proactiveMinIntervalSeconds;
  if (minInt != null && Number.isFinite(Number(minInt))) {
    out.proactiveMinIntervalSeconds = Math.max(0, Math.floor(Number(minInt)));
  }
  return out;
}

function normalizeExtraStyles(val: unknown): ChatStyleExtraEntry[] {
  if (!Array.isArray(val)) return [];
  const out: ChatStyleExtraEntry[] = [];
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    const style = String((item as any).style || '').trim();
    if (!style) continue;
    const entry: ChatStyleExtraEntry = {
      style,
      probability: Number.isFinite(Number((item as any).probability))
        ? Math.max(0, Math.min(1, Number((item as any).probability)))
        : 0.3,
    };
    if ((item as any).maxChars != null && Number.isFinite(Number((item as any).maxChars))) {
      entry.maxChars = Math.max(10, Math.floor(Number((item as any).maxChars)));
    }
    if ((item as any).maxLines != null && Number.isFinite(Number((item as any).maxLines))) {
      entry.maxLines = Math.max(1, Math.floor(Number((item as any).maxLines)));
    }
    out.push(entry);
  }
  return out;
}

function normalizeGlossary(val: unknown): ChatStyleGlossaryEntry[] {
  if (!Array.isArray(val)) return [];
  const out: ChatStyleGlossaryEntry[] = [];
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    const term = String((item as any).term || '').trim();
    if (!term) continue;
    out.push({ term, meaning: String((item as any).meaning ?? '').trim() });
  }
  return out;
}

function normalizeReplacements(val: unknown): ChatStyleReplacementEntry[] {
  if (!Array.isArray(val)) return [];
  const out: ChatStyleReplacementEntry[] = [];
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    const from = String((item as any).from ?? '');
    if (!from) continue;
    out.push({ from, to: String((item as any).to ?? '') });
  }
  return out;
}

function normalizeStyleGroupOverrides(val: unknown): ChatStyleGroupOverride[] {
  if (!Array.isArray(val)) return [];
  const out: ChatStyleGroupOverride[] = [];
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    const convId = String((item as any).conversationId || '').trim();
    if (!convId) continue;
    const entry: ChatStyleGroupOverride = { conversationId: convId };
    if ((item as any).channel) entry.channel = normalizeChannel((item as any).channel);
    if (typeof (item as any).enabled === 'boolean') entry.enabled = (item as any).enabled;
    if (typeof (item as any).disableAll === 'boolean') entry.disableAll = (item as any).disableAll;
    if (typeof (item as any).enablePrimaryStyle === 'boolean') entry.enablePrimaryStyle = (item as any).enablePrimaryStyle;
    if (typeof (item as any).primaryStyle === 'string' && (item as any).primaryStyle.trim()) {
      entry.primaryStyle = (item as any).primaryStyle.trim();
    }
    if (Array.isArray((item as any).extraStyles)) {
      entry.extraStyles = normalizeExtraStyles((item as any).extraStyles);
    }
    out.push(entry);
  }
  return out;
}

function normalizeChatStyle(raw: any, fallback: ChatStyleConfig): ChatStyleConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...fallback,
      extraStyles: fallback.extraStyles.map((e) => ({ ...e })),
      glossary: fallback.glossary.map((g) => ({ ...g })),
      bannedPatterns: [...fallback.bannedPatterns],
      replacements: fallback.replacements.map((r) => ({ ...r })),
      groupOverrides: fallback.groupOverrides.map((g) => ({ ...g })),
    };
  }
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : fallback.enabled,
    skillDir: typeof raw.skillDir === 'string' && raw.skillDir.trim() ? raw.skillDir.trim() : fallback.skillDir,
    primaryStyle: typeof raw.primaryStyle === 'string' ? raw.primaryStyle.trim() : fallback.primaryStyle,
    extraStyles: raw.extraStyles !== undefined ? normalizeExtraStyles(raw.extraStyles) : fallback.extraStyles.map((e) => ({ ...e })),
    maxChars: Number.isFinite(Number(raw.maxChars)) ? Math.max(10, Math.floor(Number(raw.maxChars))) : fallback.maxChars,
    maxLines: Number.isFinite(Number(raw.maxLines)) ? Math.max(1, Math.floor(Number(raw.maxLines))) : fallback.maxLines,
    glossary: raw.glossary !== undefined ? normalizeGlossary(raw.glossary) : fallback.glossary.map((g) => ({ ...g })),
    bannedPatterns: raw.bannedPatterns !== undefined
      ? (Array.isArray(raw.bannedPatterns)
        ? raw.bannedPatterns.map((x: unknown) => String(x || '').trim()).filter(Boolean)
        : String(raw.bannedPatterns || '').split(/[,，\r\n]+/).map((x) => x.trim()).filter(Boolean))
      : [...fallback.bannedPatterns],
    replacements: raw.replacements !== undefined ? normalizeReplacements(raw.replacements) : fallback.replacements.map((r) => ({ ...r })),
    stripMarkdown: typeof raw.stripMarkdown === 'boolean' ? raw.stripMarkdown : fallback.stripMarkdown,
    stripTrailingPeriod: typeof raw.stripTrailingPeriod === 'boolean' ? raw.stripTrailingPeriod : fallback.stripTrailingPeriod,
    groupOverrides: raw.groupOverrides !== undefined ? normalizeStyleGroupOverrides(raw.groupOverrides) : fallback.groupOverrides.map((g) => ({ ...g })),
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
          temperature: Number.isFinite(Number(llm.temperature))
            ? Math.max(0, Math.min(2, Number(llm.temperature)))
            : base.llm.temperature,
          maxOutputTokens: Number.isFinite(Number(llm.maxOutputTokens))
            ? Math.max(64, Math.floor(Number(llm.maxOutputTokens)))
            : base.llm.maxOutputTokens,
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
        moderation: { ...DEFAULT_MODERATION_POLICY, ...normalizeModerationPatch(raw?.moderation) },
        meme: { ...DEFAULT_MEME_POLICY, ...(raw?.meme || {}) },
        proactiveDirect: {
          ...DEFAULT_PROACTIVE_DIRECT_CONFIG,
          ...(raw?.proactiveDirect || {}),
          targets: Array.isArray(raw?.proactiveDirect?.targets)
            ? raw.proactiveDirect.targets.filter((t: any) => t && t.channel !== 'local-webui' && String(t.userId || '').trim())
            : [],
        },
        chatStyle: normalizeChatStyle(raw?.chatStyle, base.chatStyle),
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
      chatStyle: normalizeChatStyle(this.config.chatStyle, DEFAULT_CHAT_STYLE_CONFIG),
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
        temperature: this.config.llm.temperature,
        maxOutputTokens: this.config.llm.maxOutputTokens,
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
      chatStyle: normalizeChatStyle(this.config.chatStyle, DEFAULT_CHAT_STYLE_CONFIG),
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
    chatStyle?: Partial<ChatStyleConfig>;
  }): PublicPinoConfig {
    if (patch.llm) {
      const next = { ...this.config.llm };
      if (patch.llm.mode === 'live' || patch.llm.mode === 'demo') next.mode = patch.llm.mode;
      if (patch.llm.provider === 'deepseek' || patch.llm.provider === 'openai' || patch.llm.provider === 'gemini') {
        next.provider = patch.llm.provider;
      }
      if (typeof patch.llm.baseUrl === 'string') next.baseUrl = patch.llm.baseUrl.trim();
      if (typeof patch.llm.model === 'string' && patch.llm.model.trim()) next.model = patch.llm.model.trim();
      if (patch.llm.temperature != null && Number.isFinite(Number(patch.llm.temperature))) {
        next.temperature = Math.max(0, Math.min(2, Number(patch.llm.temperature)));
      }
      if (patch.llm.maxOutputTokens != null && Number.isFinite(Number(patch.llm.maxOutputTokens))) {
        next.maxOutputTokens = Math.max(64, Math.floor(Number(patch.llm.maxOutputTokens)));
      }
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
      this.config.moderation = { ...this.config.moderation, ...normalizeModerationPatch(patch.moderation) };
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

    if (patch.chatStyle) {
      this.config.chatStyle = normalizeChatStyle(patch.chatStyle, this.config.chatStyle);
    }

    this.saveToDisk();
    return this.getPublicConfig();
  }
}
