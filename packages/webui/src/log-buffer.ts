/**
 * PinoBot 进程内环形日志缓冲（零外部依赖）。
 * 默认保留最近 1000 条日志，供 WebUI「实时日志」页按级别与关键词筛选查看。
 */

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  scope: string;
  message: string;
}

export interface LogQueryOptions {
  level?: LogLevel | 'all';
  keyword?: string;
  limit?: number;
}

export class PinoLogBuffer {
  private readonly maxEntries: number;
  private entries: LogEntry[] = [];
  private seq = 0;

  constructor(maxEntries = 1000) {
    this.maxEntries = Math.max(50, Math.floor(maxEntries));
  }

  log(level: LogLevel, scope: string, message: string): LogEntry {
    this.seq += 1;
    const entry: LogEntry = {
      id: this.seq,
      ts: Date.now(),
      level,
      scope: String(scope || 'system').trim() || 'system',
      message: String(message || ''),
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    return entry;
  }

  info(scope: string, message: string): LogEntry {
    return this.log('info', scope, message);
  }

  warn(scope: string, message: string): LogEntry {
    return this.log('warn', scope, message);
  }

  error(scope: string, message: string): LogEntry {
    return this.log('error', scope, message);
  }

  query(options?: LogQueryOptions): LogEntry[] {
    const level = options?.level && options.level !== 'all' ? options.level : undefined;
    const kw = String(options?.keyword || '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 200)));

    const filtered: LogEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0 && filtered.length < limit; i -= 1) {
      const e = this.entries[i];
      if (level && e.level !== level) continue;
      if (kw && !e.message.toLowerCase().includes(kw) && !e.scope.toLowerCase().includes(kw)) continue;
      filtered.push(e);
    }
    return filtered;
  }

  clear(): void {
    this.entries = [];
  }

  size(): number {
    return this.entries.length;
  }
}
