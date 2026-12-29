/**
 * 长期记忆字级 n-gram 相关性检索与只读话题簇归纳服务。
 *
 * 原则：
 * - 零交集一条都不注入，防止无关记忆污染当前上下文；
 * - MemoryLearner 仅通过 EphemeralTopicCache.exportReadyClusters 单向只读消费活跃簇。
 */

import type { PinoSqliteStore } from '../db/sqlite-store';
import type { AgentTool, ChannelType, MemoryChannel, MemoryRecord, MemoryScopeKind } from '../types';
import type { SocialChatRecord } from './social-record';

const CJK_RE = /[\u4e00-\u9fa5]/;

/** 中文按二元组切分，英文/数字按词切分 */
export function tokenizeForMatch(text: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = String(text || '')
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ')
    .trim();
  if (!normalized) return tokens;

  for (const chunk of normalized.split(/\s+/)) {
    if (!chunk) continue;
    if (CJK_RE.test(chunk)) {
      const chars = [...chunk];
      if (chars.length === 1) {
        tokens.add(chunk);
        continue;
      }
      for (let i = 0; i < chars.length - 1; i += 1) {
        tokens.add(chars[i] + chars[i + 1]);
      }
    } else if (chunk.length >= 2) {
      tokens.add(chunk);
    }
  }
  return tokens;
}

export interface SelectMemoryOptions {
  limit?: number;
  minScore?: number;
  maxChars?: number;
}

export function selectRelevantMemories(
  memories: MemoryRecord[],
  queryTexts: string[],
  options: SelectMemoryOptions = {},
): MemoryRecord[] {
  const limit = Math.max(0, options.limit ?? 3);
  const minScore = options.minScore ?? 0.12;
  const maxChars = options.maxChars ?? 160;
  if (!limit || !memories.length) return [];

  const queryTokens = new Set<string>();
  for (const text of queryTexts) {
    for (const token of tokenizeForMatch(text)) queryTokens.add(token);
  }
  if (!queryTokens.size) return [];

  const denominator = Math.max(1, Math.min(queryTokens.size, 24));
  const scored = memories.map((mem, idx) => {
    const tokens = tokenizeForMatch(mem.content);
    let hits = 0;
    for (const tok of tokens) {
      if (queryTokens.has(tok)) hits += 1;
    }
    const score = hits >= 2 ? hits / denominator : 0;
    return { mem, idx, score };
  });

  return scored
    .filter((item) => item.score >= minScore)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, limit)
    .map((item) => ({
      ...item.mem,
      content: item.mem.content.length > maxChars ? `${item.mem.content.slice(0, maxChars)}…` : item.mem.content,
    }));
}

export interface ReadyCluster {
  slotId: string;
  name: string;
  records: SocialChatRecord[];
}

export interface MemoryLearnerOptions {
  store: PinoSqliteStore;
  /** 可选自定义归纳函数（如接入 LLM 做高质量事实摘要）；未提供时使用启发式提取 */
  summarizer?: (cluster: ReadyCluster) => Promise<string[]>;
  now?: () => number;
}

const HIGH_SIGNAL_FACT_RE = /(?:记住|别忘了|偏好|习惯|喜欢|讨厌|约定|下次|每周|每天|生日|项目叫|端口是|路径在)/;

/**
 * 独立后台记忆归纳器：单向只读消费活跃话题簇，落盘 SQLite memories 表。
 */
export class MemoryLearner {
  private readonly store: PinoSqliteStore;
  private readonly summarizer?: MemoryLearnerOptions['summarizer'];
  private readonly now: () => number;

  constructor(options: MemoryLearnerOptions) {
    this.store = options.store;
    this.summarizer = options.summarizer;
    this.now = options.now || (() => Date.now());
  }

  retrieve(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    queryTexts: string[],
    opts?: SelectMemoryOptions & { channel?: MemoryChannel },
  ): MemoryRecord[] {
    const scoped = this.store.listMemories({
      channel: opts?.channel,
      scopeKind,
      scopeId,
      limit: 200,
    });
    const globals = scopeKind === 'global'
      ? []
      : this.store.listMemories({ scopeKind: 'global', limit: 100 });
    return selectRelevantMemories([...scoped, ...globals], queryTexts, opts);
  }

  async consumeClusters(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    clusters: ReadyCluster[],
    channel?: MemoryChannel,
  ): Promise<MemoryRecord[]> {
    const saved: MemoryRecord[] = [];
    for (const cluster of clusters) {
      let facts: string[] = [];
      if (this.summarizer) {
        try {
          facts = (await this.summarizer(cluster)).map((s) => String(s || '').trim()).filter(Boolean);
        } catch {
          facts = [];
        }
      } else {
        // 启发式无 Token 提取：优先保留含偏好/约定/关键事实的发言
        const highSignal = cluster.records
          .filter((r) => !r.self && !r.command && HIGH_SIGNAL_FACT_RE.test(r.text))
          .map((r) => `${r.name}: ${r.text.trim()}`);
        if (highSignal.length > 0) {
          facts = [`[话题:${cluster.name}] ${highSignal.slice(0, 3).join('；')}`];
        }
      }
      for (const content of facts) {
        saved.push(this.store.upsertMemory({
          channel,
          scopeKind,
          scopeId,
          category: 'topic-summary',
          content: content.slice(0, 280),
          sourceRef: cluster.slotId,
          now: this.now(),
        }));
      }
    }
    return saved;
  }
}

export function createMemoryTools(
  store: PinoSqliteStore,
  resolveScope: (ctx: { channel: ChannelType; conversationId: string; senderId: string; origin: string }) => {
    channel: MemoryChannel;
    scopeKind: MemoryScopeKind;
    scopeId: string;
  },
): AgentTool[] {
  const searchTool: AgentTool<{ query: string }> = {
    name: 'search_memory',
    description: '检索当前平台会话与全局长期记忆中的相关事实、偏好与约定。',
    riskLevel: 'L0_READ',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词或问题' },
      },
      required: ['query'],
    },
    async execute(args, ctx) {
      const scope = resolveScope({
        channel: ctx.channel,
        conversationId: ctx.conversationId,
        senderId: ctx.senderId,
        origin: ctx.origin,
      });
      const scoped = store.listMemories({
        channel: scope.channel,
        scopeKind: scope.scopeKind,
        scopeId: scope.scopeId,
        limit: 200,
      });
      const globals = store.listMemories({ scopeKind: 'global', limit: 100 });
      const hits = selectRelevantMemories([...scoped, ...globals], [String(args.query || '')], {
        limit: 6,
        minScore: 0.08,
        maxChars: 240,
      });
      return JSON.stringify({
        ok: true,
        count: hits.length,
        memories: hits.map((m) => ({
          id: m.id,
          channel: m.channel,
          scope: `${m.scopeKind}:${m.scopeId}`,
          category: m.category,
          content: m.content,
        })),
      });
    },
  };

  const saveTool: AgentTool<{ content: string; category?: string; global?: boolean }> = {
    name: 'save_memory',
    description: '将用户明确要求记住的长期事实、偏好或约定写入长期记忆库（SQLite 按平台+作用域去重持久化）。',
    riskLevel: 'L1_WRITE_REVERSIBLE',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '需要长期记住的事实内容（简洁客观）' },
        category: { type: 'string', description: '分类，如 preference / fact / convention' },
        global: { type: 'boolean', description: '是否保存为全局记忆（默认按当前平台与会话作用域）' },
      },
      required: ['content'],
    },
    async execute(args, ctx) {
      const content = String(args.content || '').trim();
      if (!content) return JSON.stringify({ ok: false, error: '记忆内容不能为空' });
      const scope = args.global && ctx.senderRole === 'owner'
        ? { channel: 'global' as MemoryChannel, scopeKind: 'global' as MemoryScopeKind, scopeId: 'global' }
        : resolveScope({
            channel: ctx.channel,
            conversationId: ctx.conversationId,
            senderId: ctx.senderId,
            origin: ctx.origin,
          });
      const saved = store.upsertMemory({
        channel: scope.channel,
        scopeKind: scope.scopeKind,
        scopeId: scope.scopeId,
        category: String(args.category || 'fact'),
        content: content.slice(0, 320),
        sourceRef: ctx.runId,
      });
      return JSON.stringify({
        ok: true,
        id: saved.id,
        channel: saved.channel,
        scope: `${saved.scopeKind}:${saved.scopeId}`,
        content: saved.content,
      });
    },
  };

  return [searchTool, saveTool];
}
