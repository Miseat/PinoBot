/**
 * PinoBot 本地安全配置存储（secrets/config.json）。
 *
 * 硬规则：
 * - 任何对外的 public 配置接口绝不回传明文 apiKey / adminToken / clientSecret / appSecret；
 * - 更新时若密钥留空或为脱敏掩码值（含 ****），保留原明文不被误覆盖。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PinoLlmConfig {
  mode: 'demo' | 'live';
  provider: 'deepseek' | 'openai' | 'gemini';
  baseUrl: string;
  apiKey: string;
  model: string;
  dailyTokenLimit: number;
  systemPrompt: string;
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

export interface PinoChannelsConfig {
  dingtalk: PinoDingTalkConfig;
  feishu: PinoFeishuConfig;
}

export interface PinoAppConfig {
  llm: PinoLlmConfig;
  security: PinoSecurityConfig;
  channels: PinoChannelsConfig;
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
  };
}

export const DEFAULT_SYSTEM_PROMPT =
  '你是 PinoBot，一个像真人在使用聊天软件一样自然交流、又能安全调用工具办事的 AI 助手。'
  + '平时说话简洁自然、不打官腔；涉及本地或服务器文件操作时严格遵守沙箱权限，'
  + '高危操作必须等待用户审批，绝不虚构未执行的工具结果。';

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
      return {
        llm: {
          mode: llm.mode === 'live' ? 'live' : 'demo',
          provider: llm.provider === 'openai' || llm.provider === 'gemini' ? llm.provider : 'deepseek',
          baseUrl: String(llm.baseUrl ?? base.llm.baseUrl).trim(),
          apiKey: String(llm.apiKey ?? '').trim(),
          model: String(llm.model ?? base.llm.model).trim() || base.llm.model,
          dailyTokenLimit: Math.max(0, Math.floor(Number(llm.dailyTokenLimit) || 0)),
          systemPrompt: String(llm.systemPrompt ?? base.llm.systemPrompt).trim() || base.llm.systemPrompt,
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
      },
    };
  }

  getPublicConfig(): PublicPinoConfig {
    const dt = this.config.channels.dingtalk;
    const fsCfg = this.config.channels.feishu;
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
      },
    };
  }

  update(patch: {
    llm?: Partial<PinoLlmConfig> & { clearApiKey?: boolean };
    security?: { adminToken?: string; clearAdminToken?: boolean };
    channels?: {
      dingtalk?: Partial<PinoDingTalkConfig> & { clearClientSecret?: boolean };
      feishu?: Partial<PinoFeishuConfig> & { clearAppSecret?: boolean };
    };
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

    this.saveToDisk();
    return this.getPublicConfig();
  }
}
