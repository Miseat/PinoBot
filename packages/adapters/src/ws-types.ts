/**
 * 统一 WebSocket 与 HTTP 传输抽象（默认使用 Node 24 原生 globalThis.WebSocket 与 fetch）。
 * 支持测试注入内存 Mock 实现，做到 100% 离线确定性协议帧回归。
 */

export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: any) => void): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export type FetchLike = (url: string, init?: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<any>;
}>;

export const defaultWsFactory: WebSocketFactory = (url: string): WebSocketLike => {
  const WsCtor = (globalThis as any).WebSocket;
  if (typeof WsCtor !== 'function') {
    throw new Error('当前 Node.js 版本不支持内置 WebSocket，请升级至 Node.js >= 22');
  }
  return new WsCtor(url) as WebSocketLike;
};

export const defaultFetch: FetchLike = async (url, init) => {
  const res = await fetch(url, init);
  return {
    ok: res.ok,
    status: res.status,
    text: () => res.text(),
    json: () => res.json(),
  };
};
