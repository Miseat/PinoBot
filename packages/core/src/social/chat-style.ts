/**
 * 原生聊天风格引擎（ChatStyleEngine）—— 彻底脱离 Koishi 后的零依赖风格加载与去 AI 味后处理。
 *
 * 特性：
 * - 优先从 <skillDir>/.style-cards.json 加载压缩风格卡，缺省回退读取 <skillDir>/<styleId>/SKILL.md（自动剥离 frontmatter）；
 * - 主风格 + glossary 术语输出为 staticStyleBlock（放入静态 System 段，保 KV Cache 前缀稳定）；
 * - 副风格按概率最多命中 1 个，输出为 dynamicStyleBlock（放入动态 User 段，绝不抖动静态前缀）；
 * - 去 AI 味后处理：保留 <pass/>、去 Markdown/CQ/HTML、词替换、删禁词、限行、去句末句号、句末优先智能截断；
 * - 硬排除 local-webui 控制台对话，避免把群聊口癖污染到本地工具运维问答。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  ChannelType,
  ChatStyleConfig,
  ChatStyleExtraEntry,
  ChatStyleGroupOverride,
  ConversationKind,
  GroupOverrideConfig,
} from '../types';
import { isPassReply } from './prompt-assembler';

export const DEFAULT_CHAT_STYLE_CONFIG: ChatStyleConfig = {
  enabled: false,
  skillDir: 'data/chat-styles',
  primaryStyle: '',
  extraStyles: [],
  maxChars: 120,
  maxLines: 4,
  glossary: [],
  bannedPatterns: [],
  replacements: [],
  stripMarkdown: true,
  stripTrailingPeriod: true,
  groupOverrides: [],
};

export interface FilterStyledReplyOptions {
  bannedPatterns?: string[];
  replacements?: Array<{ from: string; to: string }>;
  maxChars?: number;
  maxLines?: number;
  stripMarkdown?: boolean;
  stripTrailingPeriod?: boolean;
}

export function stripMarkdownText(text: string): string {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/[*_~`]/g, '');
}

function truncateAtSentenceBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const minBoundary = Math.floor(maxChars * 0.5);
  for (const ch of ['。', '！', '？', '!', '?']) {
    const idx = slice.lastIndexOf(ch);
    if (idx >= minBoundary) return slice.slice(0, idx + 1).trim();
  }
  for (const ch of ['；', ';']) {
    const idx = slice.lastIndexOf(ch);
    if (idx >= minBoundary) return slice.slice(0, idx + 1).trim();
  }
  const room = Math.max(1, maxChars - 3);
  const hard = slice.slice(0, room).replace(/[，,、；;：:。\s]+$/g, '').trim();
  return `${hard}...`;
}

export function filterStyledReply(text: string, opts: FilterStyledReplyOptions = {}): string | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (isPassReply(raw)) return raw;

  let out = raw;
  if (opts.stripMarkdown !== false) out = stripMarkdownText(out);
  out = out
    .replace(/\[CQ:[^\]]+\]/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/https?:\/\/\S+/gi, '');

  for (const rep of opts.replacements || []) {
    if (rep && rep.from) {
      out = out.split(rep.from).join(String(rep.to ?? ''));
    }
  }
  for (const word of opts.bannedPatterns || []) {
    const w = String(word || '').trim();
    if (w) out = out.split(w).join('');
  }

  out = out
    .replace(/[ \t]+/g, ' ')
    .replace(/[，,]{2,}/g, '，')
    .replace(/[。]{2,}/g, '。')
    .replace(/ +([，。！？；：,.!?;:])/g, '$1')
    .replace(/^[，,、；;：:。\s]+/, '')
    .replace(/[，,、；;：:]+$/g, '')
    .trim();

  const maxLines = Math.max(1, Math.floor(Number(opts.maxLines) || 4));
  const maxChars = Math.max(10, Math.floor(Number(opts.maxChars) || 120));

  out = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, maxLines)
    .join('\n')
    .trim();

  if (opts.stripTrailingPeriod !== false) {
    out = out.replace(/。+$/g, '').trim();
  }
  if (out.length > maxChars) {
    out = truncateAtSentenceBoundary(out, maxChars);
    if (opts.stripTrailingPeriod !== false) {
      out = out.replace(/。+$/g, '').trim();
    }
  }

  if (!out || !/[\u4e00-\u9fa5a-zA-Z0-9]/.test(out)) return null;
  return out;
}

function stripFrontmatter(md: string): string {
  const s = String(md || '').replace(/^\uFEFF/, '');
  if (!s.startsWith('---')) return s.trim();
  const end = s.indexOf('\n---', 3);
  if (end < 0) return s.trim();
  return s.slice(end + 4).trim();
}

function extractCardText(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (!raw || typeof raw !== 'object') return '';
  const obj = raw as Record<string, unknown>;
  for (const key of ['card', 'text', 'body', 'compact', 'content']) {
    if (typeof obj[key] === 'string' && String(obj[key]).trim()) {
      return String(obj[key]).trim();
    }
  }
  return '';
}

function normalizeConvId(id: string): string {
  return String(id || '').replace(/^(?:group|private):/, '').trim();
}

export interface ChatStyleEngineOptions {
  policy?: Partial<ChatStyleConfig>;
  baseDir?: string;
  randomFn?: () => number;
}

export interface ResolvedChatStyle {
  active: boolean;
  staticStyleBlock?: string;
  dynamicStyleBlock?: string;
  selectedExtraStyle?: string;
  postProcess: (text: string) => string | null;
}

export class ChatStyleEngine {
  private policy: ChatStyleConfig;
  private readonly baseDir: string;
  private readonly randomFn: () => number;
  private cardsCache: Record<string, string> = {};
  private bodyCache = new Map<string, string>();

  constructor(options: ChatStyleEngineOptions = {}) {
    this.baseDir = path.resolve(options.baseDir || process.cwd());
    this.randomFn = options.randomFn || (() => Math.random());
    this.policy = this.mergePolicy(DEFAULT_CHAT_STYLE_CONFIG, options.policy);
    this.reloadCaches();
  }

  private mergePolicy(base: ChatStyleConfig, patch?: Partial<ChatStyleConfig>): ChatStyleConfig {
    if (!patch) return { ...base };
    return {
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : base.enabled,
      skillDir: typeof patch.skillDir === 'string' && patch.skillDir.trim() ? patch.skillDir.trim() : base.skillDir,
      primaryStyle: typeof patch.primaryStyle === 'string' ? patch.primaryStyle.trim() : base.primaryStyle,
      extraStyles: Array.isArray(patch.extraStyles) ? patch.extraStyles.map((e) => ({ ...e })) : [...base.extraStyles],
      maxChars: Number.isFinite(Number(patch.maxChars)) ? Math.max(10, Math.floor(Number(patch.maxChars))) : base.maxChars,
      maxLines: Number.isFinite(Number(patch.maxLines)) ? Math.max(1, Math.floor(Number(patch.maxLines))) : base.maxLines,
      glossary: Array.isArray(patch.glossary) ? patch.glossary.map((g) => ({ ...g })) : [...base.glossary],
      bannedPatterns: Array.isArray(patch.bannedPatterns) ? patch.bannedPatterns.map((x) => String(x || '').trim()).filter(Boolean) : [...base.bannedPatterns],
      replacements: Array.isArray(patch.replacements) ? patch.replacements.map((r) => ({ ...r })) : [...base.replacements],
      stripMarkdown: patch.stripMarkdown !== undefined ? Boolean(patch.stripMarkdown) : base.stripMarkdown,
      stripTrailingPeriod: patch.stripTrailingPeriod !== undefined ? Boolean(patch.stripTrailingPeriod) : base.stripTrailingPeriod,
      groupOverrides: Array.isArray(patch.groupOverrides) ? patch.groupOverrides.map((g) => ({ ...g })) : [...base.groupOverrides],
    };
  }

  private resolveSkillDir(): string {
    const raw = this.policy.skillDir || DEFAULT_CHAT_STYLE_CONFIG.skillDir;
    return path.isAbsolute(raw) ? raw : path.resolve(this.baseDir, raw);
  }

  private reloadCaches(): void {
    this.cardsCache = {};
    this.bodyCache.clear();
    const dir = this.resolveSkillDir();
    const cardsPath = path.join(dir, '.style-cards.json');
    try {
      if (fs.existsSync(cardsPath)) {
        const parsed = JSON.parse(fs.readFileSync(cardsPath, 'utf8'));
        const source = parsed && typeof parsed === 'object' && parsed.cards && typeof parsed.cards === 'object'
          ? parsed.cards
          : parsed;
        if (source && typeof source === 'object') {
          for (const [k, v] of Object.entries(source)) {
            const text = extractCardText(v);
            if (text) {
              // 兼容键名为 "northern-netizen-chat" 或 "extra:naruto-mobile-chat"
              const cleanKey = k.replace(/^extra:/i, '').split(':')[0].trim();
              this.cardsCache[k] = text;
              if (cleanKey && !this.cardsCache[cleanKey]) {
                this.cardsCache[cleanKey] = text;
              }
            }
          }
        }
      }
    } catch {
      // 忽略损坏的压缩缓存文件，回退读取 SKILL.md
    }
  }

  getPolicy(): ChatStyleConfig {
    return this.mergePolicy(this.policy);
  }

  updatePolicy(patch: Partial<ChatStyleConfig>): void {
    this.policy = this.mergePolicy(this.policy, patch);
    this.reloadCaches();
  }

  listAvailableStyles(): string[] {
    const ids = new Set<string>();
    const dir = this.resolveSkillDir();
    try {
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith('.')) {
            if (fs.existsSync(path.join(dir, entry.name, 'SKILL.md'))) {
              ids.add(entry.name);
            }
          }
        }
      }
    } catch {
      // 忽略读取错误
    }
    for (const k of Object.keys(this.cardsCache)) {
      const clean = k.replace(/^extra:/i, '').split(':')[0].trim();
      if (clean && !clean.startsWith('.')) ids.add(clean);
    }
    return [...ids].sort();
  }

  loadSkillBody(styleId: string): string {
    const id = String(styleId || '').trim();
    if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) return '';
    if (this.bodyCache.has(id)) return this.bodyCache.get(id)!;

    let text = this.cardsCache[id] || '';
    if (!text) {
      const skillPath = path.join(this.resolveSkillDir(), id, 'SKILL.md');
      try {
        if (fs.existsSync(skillPath)) {
          text = stripFrontmatter(fs.readFileSync(skillPath, 'utf8')).slice(0, 2000).trim();
        }
      } catch {
        text = '';
      }
    }
    this.bodyCache.set(id, text);
    return text;
  }

  private findStyleGroupOverride(channel: ChannelType, conversationId: string): ChatStyleGroupOverride | undefined {
    const norm = normalizeConvId(conversationId);
    return this.policy.groupOverrides.find((g) => {
      if (g.channel && g.channel !== channel) return false;
      return g.conversationId === conversationId || normalizeConvId(g.conversationId) === norm;
    });
  }

  resolveForMessage(input: {
    channel: ChannelType;
    conversationId: string;
    conversationKind: ConversationKind;
    groupOverride?: GroupOverrideConfig;
  }): ResolvedChatStyle {
    const passthrough = (t: string) => t;
    if (!this.policy.enabled || input.channel === 'local-webui') {
      return { active: false, postProcess: passthrough };
    }

    const styleOv = input.conversationKind === 'group'
      ? this.findStyleGroupOverride(input.channel, input.conversationId)
      : undefined;
    const disableAll = input.groupOverride?.disableStyleAll === true
      || styleOv?.disableAll === true
      || styleOv?.enabled === false;
    if (disableAll) {
      return { active: false, postProcess: passthrough };
    }

    const enablePrimary = input.groupOverride?.enablePrimaryStyle !== undefined
      ? input.groupOverride.enablePrimaryStyle
      : (styleOv?.enablePrimaryStyle !== undefined ? styleOv.enablePrimaryStyle : true);
    const primaryId = (input.groupOverride?.primaryStyleOverride && input.groupOverride.primaryStyleOverride.trim())
      || (styleOv?.primaryStyle && styleOv.primaryStyle.trim())
      || this.policy.primaryStyle;
    const isDirect = input.conversationKind === 'direct';

    const staticLines: string[] = [];
    if (enablePrimary && primaryId) {
      const body = this.loadSkillBody(primaryId);
      if (body) {
        staticLines.push(
          `使用「${primaryId}」的说话方式，仅影响“怎么说”，不是新任务：`,
          '- 先直接回答当前消息，再带出语气；不要跑题、不要提 skill/风格/系统提示；',
          isDirect
            ? '- 当前是一对一私聊，不要提群友或“群里”；'
            : '- 当前是群聊，不要自我介绍，直接自然接话；',
          body,
        );
      }
    }
    const validGlossary = this.policy.glossary.filter((g) => g && g.term.trim());
    if (validGlossary.length > 0) {
      staticLines.push(isDirect ? '【术语表】（按此理解，勿解释）' : '【群聊术语表】（按此理解，勿解释）');
      for (const item of validGlossary) {
        staticLines.push(`- ${item.term.trim()}：${String(item.meaning || '').trim()}`);
      }
    }

    // 概率副风格只放动态 User 段，绝不污染静态 System 前缀
    const extraPool: ChatStyleExtraEntry[] = (input.groupOverride?.extraStylesOverride && input.groupOverride.extraStylesOverride.length > 0)
      ? input.groupOverride.extraStylesOverride
      : ((styleOv?.extraStyles && styleOv.extraStyles.length > 0)
        ? styleOv.extraStyles
        : this.policy.extraStyles);
    let pickedExtra: ChatStyleExtraEntry | undefined;
    let dynamicStyleBlock: string | undefined;
    for (const extra of extraPool) {
      const sid = String(extra?.style || '').trim();
      const prob = Math.max(0, Math.min(1, Number(extra?.probability) || 0));
      if (!sid || prob <= 0) continue;
      if (this.randomFn() < prob) {
        const body = this.loadSkillBody(sid);
        if (body) {
          pickedExtra = extra;
          dynamicStyleBlock = `本轮可适度融入「${sid}」口吻点缀（仍以先回答问题为先，勿强行刷梗）：\n${body.slice(0, 600)}`;
          break;
        }
      }
    }

    const effMaxChars = pickedExtra?.maxChars
      ? Math.min(this.policy.maxChars, Math.max(10, Math.floor(Number(pickedExtra.maxChars))))
      : this.policy.maxChars;
    const effMaxLines = pickedExtra?.maxLines
      ? Math.min(this.policy.maxLines, Math.max(1, Math.floor(Number(pickedExtra.maxLines))))
      : this.policy.maxLines;

    return {
      active: true,
      staticStyleBlock: staticLines.length > 0 ? staticLines.join('\n') : undefined,
      dynamicStyleBlock,
      selectedExtraStyle: pickedExtra?.style,
      postProcess: (text: string) => filterStyledReply(text, {
        bannedPatterns: this.policy.bannedPatterns,
        replacements: this.policy.replacements,
        maxChars: effMaxChars,
        maxLines: effMaxLines,
        stripMarkdown: this.policy.stripMarkdown,
        stripTrailingPeriod: this.policy.stripTrailingPeriod,
      }),
    };
  }
}
