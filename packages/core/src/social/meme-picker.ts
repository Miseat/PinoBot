/**
 * 通用表情包随机补发服务（MemePickerService）。
 *
 * 硬规则：
 * - 仅对外部 IM 通道且支持发图的适配器生效；
 * - local-webui 对话框永远不触发随机表情包补发。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ChannelType, MemePolicyConfig } from '../types';

export const DEFAULT_MEME_POLICY: MemePolicyConfig = {
  enabled: false,
  memeRoot: '',
  probability: 0.35,
  minIntervalSeconds: 15,
  maxPerHour: 8,
  recentLimit: 8,
};

interface MemeEntry {
  filePath: string;
  tags: string[];
  mimeType: string;
}

const IMAGE_EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function scanMemeDir(rootDir: string, limit = 500): MemeEntry[] {
  const out: MemeEntry[] = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;

  const walk = (dir: string, depth: number) => {
    if (depth > 4 || out.length >= limit) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // 读取同级 memes.json 可选标签
    const tagMap = new Map<string, string[]>();
    const metaPath = path.join(dir, 'memes.json');
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const items = Array.isArray(meta) ? meta : (Array.isArray(meta?.items) ? meta.items : []);
        for (const item of items) {
          const fname = String(item?.file || item?.filename || item?.name || '').trim();
          const tags = Array.isArray(item?.tags) ? item.tags.map((t: any) => String(t || '').trim()).filter(Boolean) : [];
          if (fname && tags.length > 0) tagMap.set(path.basename(fname), tags);
        }
      } catch {
        // ignore invalid metadata
      }
    }

    for (const d of dirents) {
      if (out.length >= limit) return;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        walk(full, depth + 1);
      } else if (d.isFile()) {
        const ext = path.extname(d.name).toLowerCase();
        const mimeType = IMAGE_EXT_MIME[ext];
        if (!mimeType) continue;
        out.push({
          filePath: full,
          tags: tagMap.get(d.name) || [],
          mimeType,
        });
      }
    }
  };

  walk(rootDir, 0);
  return out;
}

export class MemePickerService {
  private policy: MemePolicyConfig;
  private entries: MemeEntry[] = [];
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly lastSentAt = new Map<string, number>();
  private readonly hourlyLog = new Map<string, number[]>();
  private readonly recentPaths = new Map<string, string[]>();

  constructor(options?: {
    policy?: Partial<MemePolicyConfig>;
    now?: () => number;
    random?: () => number;
  }) {
    this.policy = { ...DEFAULT_MEME_POLICY, ...(options?.policy || {}) };
    this.now = options?.now || (() => Date.now());
    this.random = options?.random || Math.random;
    if (this.policy.memeRoot) this.reload();
  }

  updatePolicy(policy: Partial<MemePolicyConfig>): void {
    const prevRoot = this.policy.memeRoot;
    this.policy = { ...this.policy, ...policy };
    if (this.policy.memeRoot && (this.policy.memeRoot !== prevRoot || this.entries.length === 0)) {
      this.reload();
    }
  }

  reload(): number {
    this.entries = this.policy.memeRoot ? scanMemeDir(this.policy.memeRoot) : [];
    return this.entries.length;
  }

  count(): number {
    return this.entries.length;
  }

  pickForReply(input: {
    channel: ChannelType;
    conversationId: string;
    replyText: string;
    memeEnabledOverride?: boolean;
  }): MemeEntry | null {
    // 硬隔离：本机控制台对话窗永不补发表情包
    if (input.channel === 'local-webui') return null;
    const enabled = input.memeEnabledOverride !== undefined ? input.memeEnabledOverride : this.policy.enabled;
    if (!enabled || this.entries.length === 0) return null;

    const now = this.now();
    const convKey = `${input.channel}:${input.conversationId}`;
    const last = this.lastSentAt.get(convKey) || 0;
    if (now - last < Math.max(1, this.policy.minIntervalSeconds) * 1000) return null;

    const hourHistory = (this.hourlyLog.get(convKey) || []).filter((ts) => now - ts < 3_600_000);
    if (hourHistory.length >= Math.max(1, this.policy.maxPerHour)) return null;

    if (this.random() > Math.max(0, Math.min(1, this.policy.probability))) return null;

    const recent = this.recentPaths.get(convKey) || [];
    const recentSet = new Set(recent);
    const pool = this.entries.filter((e) => !recentSet.has(e.filePath));
    const candidates = pool.length > 0 ? pool : this.entries;

    // 若有标签命中则优先抽取
    const lowerText = String(input.replyText || '').toLowerCase();
    const matched = lowerText
      ? candidates.filter((c) => c.tags.some((t) => lowerText.includes(t.toLowerCase())))
      : [];
    const finalPool = matched.length > 0 ? matched : candidates;
    const picked = finalPool[Math.min(finalPool.length - 1, Math.floor(this.random() * finalPool.length))];
    if (!picked) return null;

    this.lastSentAt.set(convKey, now);
    hourHistory.push(now);
    this.hourlyLog.set(convKey, hourHistory);
    recent.push(picked.filePath);
    const maxRecent = Math.max(1, this.policy.recentLimit);
    while (recent.length > maxRecent) recent.shift();
    this.recentPaths.set(convKey, recent);
    return picked;
  }
}
