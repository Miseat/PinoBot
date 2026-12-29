/**
 * PinoBot 本地安全配置存储（secrets/config.json）。
 *
 * 硬规则：
 * - 任何对外的 public 配置接口绝不回传明文 apiKey / adminToken；
 * - 更新时若 apiKey/adminToken 留空或为脱敏掩码值，保留原明文不被误覆盖。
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

export interface PinoAppConfig {
  llm: PinoLlmConfig;
  security: PinoSecurityConfig;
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
  };
}

export function maskSecret(value: string): string {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '****';
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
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
    };
  }

  getPublicConfig(): PublicPinoConfig {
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
    };
  }

  update(patch: {
    llm?: Partial<PinoLlmConfig> & { clearApiKey?: boolean };
    security?: { adminToken?: string; clearAdminToken?: boolean };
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
      if (patch.llm.clearApiKey) {
        next.apiKey = '';
      } else if (typeof patch.llm.apiKey === 'string') {
        const candidate = patch.llm.apiKey.trim();
        const currentMasked = maskSecret(this.config.llm.apiKey);
        if (candidate && candidate !== currentMasked && !candidate.includes('****')) {
          next.apiKey = candidate;
        }
      }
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

    this.saveToDisk();
    return this.getPublicConfig();
  }
}
