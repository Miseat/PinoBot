/**
 * 零框架依赖模型调用层：OpenAI 兼容（含 DeepSeek）与 Gemini 原生接口。
 *
 * 特性：
 * - 保留第 0 字节静态 system 前缀，不暗改消息结构以保 KV Cache 命中率；
 * - 网络瞬断 / 双栈 IPv6 超时自动退避重试并兜底强制 IPv4；
 * - 支持多轮 tool_calls 与 disableThinking；
 * - 可通过 LlmCaller 抽象注入确定性 Mock。
 */

import * as http from 'node:http';
import * as https from 'node:https';
import type { ChatMessage, ChatRequest, ChatResult, ToolCall } from '../types';

export interface ProviderConfig {
  provider: 'openai' | 'deepseek' | 'gemini';
  baseUrl?: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_BASE_URL: Record<ProviderConfig['provider'], string> = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isTransientNetworkError(err: any): boolean {
  const msg = `${err?.message || ''} ${err?.cause?.code || ''} ${err?.code || ''}`;
  return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ECONNREFUSED|socket hang up/i.test(msg);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function postJsonIpv4(
  urlStr: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        method: 'POST',
        family: 4,
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(body, 'utf8'),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`ipv4-timeout(${timeoutMs}ms)`));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function formatOpenAiMessages(req: ChatRequest): any[] {
  const out: any[] = [];
  if (req.system) {
    out.push({ role: 'system', content: req.system });
  }
  if (Array.isArray(req.messages) && req.messages.length > 0) {
    for (const msg of req.messages) {
      if (msg.role === 'system') continue;
      if (msg.role === 'tool') {
        out.push({
          role: 'tool',
          tool_call_id: msg.tool_call_id,
          content: msg.content ?? '',
        });
        continue;
      }
      if (msg.role === 'assistant') {
        const entry: any = { role: 'assistant', content: msg.content ?? null };
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          entry.tool_calls = msg.tool_calls;
        }
        out.push(entry);
        continue;
      }
      if (Array.isArray(msg.images) && msg.images.length > 0) {
        const parts: any[] = [{ type: 'text', text: msg.content ?? '' }];
        for (const img of msg.images) {
          parts.push({ type: 'image_url', image_url: { url: img } });
        }
        out.push({ role: 'user', content: parts });
      } else {
        out.push({ role: 'user', content: msg.content ?? '' });
      }
    }
    return out;
  }
  if (Array.isArray(req.images) && req.images.length > 0) {
    const parts: any[] = [{ type: 'text', text: req.user || '' }];
    for (const img of req.images) {
      parts.push({ type: 'image_url', image_url: { url: img } });
    }
    out.push({ role: 'user', content: parts });
  } else {
    out.push({ role: 'user', content: req.user || '' });
  }
  return out;
}

export class ChatProvider {
  private readonly cfg: ProviderConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly thinkingUnsupportedModels = new Set<string>();

  constructor(config: ProviderConfig) {
    this.cfg = config;
    this.fetchImpl = config.fetchImpl || fetch;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    if (this.cfg.provider === 'gemini') {
      return this.callGemini(req);
    }
    return this.callOpenAiCompatible(req);
  }

  private async requestWithRetry(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number,
  ): Promise<{ status: number; text: string; retries: number; error?: string }> {
    const maxRetries = Math.max(0, Math.min(3, this.cfg.maxRetries ?? 2));
    let lastError = '';
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });
        const text = await res.text();
        clearTimeout(timer);
        if (isRetryableStatus(res.status) && attempt < maxRetries) {
          await sleep(250 * (attempt + 1));
          continue;
        }
        return { status: res.status, text, retries: attempt };
      } catch (err: any) {
        clearTimeout(timer);
        if (err?.name === 'AbortError') {
          return { status: 0, text: '', retries: attempt, error: `请求超时（>${timeoutMs}ms）` };
        }
        lastError = String(err?.message || err || 'network-error');
        if (isTransientNetworkError(err)) {
          try {
            const fallback = await postJsonIpv4(url, headers, body, timeoutMs);
            return { ...fallback, retries: attempt + 1 };
          } catch (fbErr: any) {
            lastError = String(fbErr?.message || lastError);
          }
          if (attempt < maxRetries) {
            await sleep(250 * (attempt + 1));
            continue;
          }
        }
        return { status: 0, text: '', retries: attempt, error: lastError };
      }
    }
    return { status: 0, text: '', retries: maxRetries, error: lastError || 'request-failed' };
  }

  private async callOpenAiCompatible(req: ChatRequest): Promise<ChatResult> {
    const base = String(this.cfg.baseUrl || DEFAULT_BASE_URL[this.cfg.provider]).replace(/\/+$/, '');
    const url = `${base}/chat/completions`;
    const model = req.model || this.cfg.model;
    const timeoutMs = req.timeoutMs || this.cfg.timeoutMs || 30_000;

    const payload: any = {
      model,
      messages: formatOpenAiMessages(req),
    };
    if (req.temperature != null) payload.temperature = req.temperature;
    if (req.maxTokens != null) payload.max_tokens = req.maxTokens;
    if (req.tools && req.tools.length > 0) {
      payload.tools = req.tools;
      payload.tool_choice = req.toolChoice || 'auto';
    }
    if (req.disableThinking && !this.thinkingUnsupportedModels.has(model)) {
      payload.thinking = { type: 'disabled' };
    }

    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.cfg.apiKey}`,
    };
    const res = await this.requestWithRetry(url, headers, JSON.stringify(payload), timeoutMs);
    if (res.error && res.status === 0) {
      return { ok: false, error: res.error, retries: res.retries };
    }

    let parsed: any = null;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      return {
        ok: false,
        status: res.status,
        error: `响应非合法 JSON (HTTP ${res.status})`,
        retries: res.retries,
      };
    }

    if (res.status < 200 || res.status >= 300) {
      const errMsg = String(parsed?.error?.message || parsed?.message || `HTTP ${res.status}`);
      if (req.disableThinking && /thinking/i.test(errMsg) && !this.thinkingUnsupportedModels.has(model)) {
        this.thinkingUnsupportedModels.add(model);
        return this.callOpenAiCompatible({ ...req, disableThinking: false });
      }
      return { ok: false, status: res.status, error: errMsg, retries: res.retries };
    }

    const choice = parsed?.choices?.[0];
    const message = choice?.message || {};
    const toolCalls: ToolCall[] = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((tc: any, idx: number) => ({
          id: String(tc?.id || `call_${idx}`),
          name: String(tc?.function?.name || ''),
          arguments: String(tc?.function?.arguments ?? '{}'),
        }))
      : [];
    const text = typeof message.content === 'string' ? message.content : '';
    if (!text && toolCalls.length === 0) {
      return {
        ok: false,
        status: res.status,
        error: '模型返回空内容',
        finishReason: choice?.finish_reason,
        usage: parsed?.usage,
        retries: res.retries,
      };
    }
    return {
      ok: true,
      text,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      status: res.status,
      finishReason: choice?.finish_reason,
      usage: parsed?.usage,
      retries: res.retries,
    };
  }

  private async callGemini(req: ChatRequest): Promise<ChatResult> {
    const base = String(this.cfg.baseUrl || DEFAULT_BASE_URL.gemini).replace(/\/+$/, '');
    const model = req.model || this.cfg.model;
    const timeoutMs = req.timeoutMs || this.cfg.timeoutMs || 30_000;
    const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.cfg.apiKey)}`;

    const contents: any[] = [];
    const srcMessages: ChatMessage[] = Array.isArray(req.messages) && req.messages.length > 0
      ? req.messages
      : [{ role: 'user', content: req.user || '' }];

    for (const msg of srcMessages) {
      if (msg.role === 'system') continue;
      if (msg.role === 'user') {
        contents.push({ role: 'user', parts: [{ text: msg.content ?? '' }] });
      } else if (msg.role === 'assistant') {
        const parts: any[] = [];
        if (msg.content) parts.push({ text: msg.content });
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            let args: Record<string, any> = {};
            try { args = JSON.parse(tc.function.arguments || '{}'); } catch { args = {}; }
            parts.push({ functionCall: { name: tc.function.name, args } });
          }
        }
        contents.push({ role: 'model', parts });
      } else if (msg.role === 'tool') {
        contents.push({
          role: 'user',
          parts: [{
            functionResponse: {
              name: msg.name || 'tool',
              response: { result: msg.content ?? '' },
            },
          }],
        });
      }
    }

    const payload: any = { contents };
    if (req.system) {
      payload.systemInstruction = { parts: [{ text: req.system }] };
    }
    if (req.tools && req.tools.length > 0) {
      payload.tools = [{
        functionDeclarations: req.tools.map((t) => ({
          name: t.function.name,
          description: t.function.description,
          parameters: t.function.parameters,
        })),
      }];
    }
    const genCfg: any = {};
    if (req.temperature != null) genCfg.temperature = req.temperature;
    if (req.maxTokens != null) genCfg.maxOutputTokens = req.maxTokens;
    if (req.disableThinking) genCfg.thinkingConfig = { thinkingBudget: 0 };
    if (Object.keys(genCfg).length > 0) payload.generationConfig = genCfg;

    const res = await this.requestWithRetry(url, { 'Content-Type': 'application/json' }, JSON.stringify(payload), timeoutMs);
    if (res.error && res.status === 0) {
      return { ok: false, error: res.error, retries: res.retries };
    }

    let parsed: any = null;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      return { ok: false, status: res.status, error: `Gemini 响应非合法 JSON (HTTP ${res.status})`, retries: res.retries };
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        status: res.status,
        error: String(parsed?.error?.message || `HTTP ${res.status}`),
        retries: res.retries,
      };
    }

    const candidate = parsed?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const texts: string[] = [];
    const toolCalls: ToolCall[] = [];
    parts.forEach((p: any, idx: number) => {
      if (typeof p?.text === 'string') texts.push(p.text);
      if (p?.functionCall?.name) {
        toolCalls.push({
          id: `gcall_${Date.now()}_${idx}`,
          name: String(p.functionCall.name),
          arguments: JSON.stringify(p.functionCall.args || {}),
        });
      }
    });
    const text = texts.join('');
    const meta = parsed?.usageMetadata;
    const usage = meta
      ? {
          prompt_tokens: Number(meta.promptTokenCount || 0),
          completion_tokens: Number(meta.candidatesTokenCount || 0),
          total_tokens: Number(meta.totalTokenCount || 0),
          cached_tokens: Number(meta.cachedContentTokenCount || 0),
        }
      : undefined;

    if (!text && toolCalls.length === 0) {
      return { ok: false, status: res.status, error: 'Gemini 返回空内容', usage, retries: res.retries };
    }
    return {
      ok: true,
      text,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      status: res.status,
      finishReason: candidate?.finishReason,
      usage,
      retries: res.retries,
    };
  }
}
