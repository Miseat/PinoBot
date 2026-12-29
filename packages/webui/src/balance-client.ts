/**
 * 账户余额 / 额度智能查询（零依赖）。
 *
 * 严格按 baseUrl 域名优先（避免将其他平台的 API Key 误发往官方厂家接口）：
 * - balance（余额）: DeepSeek、Moonshot、硅基流动、OpenRouter 主 Key
 * - quota（额度）  : OpenRouter 子 Key（回退 /api/v1/auth/key）、兼容 One-API / New-API 的中转站（探测 /dashboard/billing/subscription）
 * - unsupported   : Gemini、OpenAI、Anthropic 等无公开 Key 余额/额度接口的官方域名，或探测不可用的中转站
 */

export type BalanceKind = 'balance' | 'quota' | 'unsupported';

export interface BalanceEntry {
  currency: string;
  total: number;
  granted: number;
  toppedUp: number;
}

export interface QuotaInfo {
  currency: string;
  total?: number;
  used?: number;
  remaining?: number;
  unlimited?: boolean;
  expiresAt?: number;
}

export interface BalanceQueryResult {
  supported: boolean;
  kind: BalanceKind;
  ok?: boolean;
  provider?: string;
  providerLabel?: string;
  model?: string;
  balances?: BalanceEntry[];
  quota?: QuotaInfo;
  error?: string;
  reason?: string;
  cached?: boolean;
}

export interface BalanceTarget {
  id: string;
  label: string;
  mode: 'balance' | 'balance_or_quota' | 'quota_probe' | 'unsupported';
  host?: string;
}

let balanceCache: { at: number; key: string; value: BalanceQueryResult } | null = null;
const CACHE_MS = 60_000;

export function clearBalanceCache(): void {
  balanceCache = null;
}

const KNOWN_UNSUPPORTED_HOSTS: Array<{ match: (host: string) => boolean; id: string; label: string }> = [
  { match: (h) => h === 'generativelanguage.googleapis.com' || h.endsWith('.googleapis.com'), id: 'gemini', label: 'Gemini' },
  { match: (h) => h === 'api.openai.com', id: 'openai', label: 'OpenAI' },
  { match: (h) => h === 'api.anthropic.com', id: 'anthropic', label: 'Anthropic' },
  { match: (h) => h === 'dashscope.aliyuncs.com' || h === 'dashscope-intl.aliyuncs.com', id: 'dashscope', label: '阿里云百炼' },
  { match: (h) => h === 'open.bigmodel.cn', id: 'zhipu', label: '智谱 AI' },
  { match: (h) => h === 'volces.com' || h.endsWith('.volces.com'), id: 'volcengine', label: '火山方舟' },
  { match: (h) => h === 'api.minimaxi.com' || h === 'api.minimax.chat', id: 'minimax', label: 'MiniMax' },
  { match: (h) => h === 'api.stepfun.com', id: 'stepfun', label: '阶跃星辰' },
  { match: (h) => h === 'api.groq.com', id: 'groq', label: 'Groq' },
  { match: (h) => h === 'api.x.ai', id: 'xai', label: 'xAI' },
  { match: (h) => h === 'api.mistral.ai', id: 'mistral', label: 'Mistral' },
  { match: (h) => h === 'api.perplexity.ai', id: 'perplexity', label: 'Perplexity' },
];

function parseHostname(rawUrl?: string): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    return new URL(s).hostname.toLowerCase();
  } catch {
    try {
      return new URL(`https://${s}`).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
}

export function detectBalanceTarget(cfg: { baseUrl?: string; provider?: string; model?: string }): BalanceTarget {
  const rawBase = String(cfg?.baseUrl || '').trim();
  const provider = String(cfg?.provider || '').trim().toLowerCase();

  if (rawBase) {
    const host = parseHostname(rawBase);
    if (host === 'api.deepseek.com') return { id: 'deepseek', label: 'DeepSeek', mode: 'balance', host };
    if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return { id: 'openrouter', label: 'OpenRouter', mode: 'balance_or_quota', host };
    if (host === 'api.moonshot.cn' || host === 'api.moonshot.ai') return { id: 'moonshot', label: 'Moonshot', mode: 'balance', host };
    if (host === 'api.siliconflow.cn' || host === 'api.siliconflow.com') return { id: 'siliconflow', label: '硅基流动', mode: 'balance', host };

    for (const entry of KNOWN_UNSUPPORTED_HOSTS) {
      if (entry.match(host)) {
        return { id: entry.id, label: entry.label, mode: 'unsupported', host };
      }
    }
    if (provider === 'gemini') {
      return { id: 'gemini', label: 'Gemini', mode: 'unsupported', host };
    }
    if (!host) {
      return { id: 'unknown', label: 'API', mode: 'unsupported' };
    }
    return { id: 'openai-compat', label: host, mode: 'quota_probe', host };
  }

  if (provider === 'deepseek') return { id: 'deepseek', label: 'DeepSeek', mode: 'balance', host: 'api.deepseek.com' };
  if (provider === 'gemini') return { id: 'gemini', label: 'Gemini', mode: 'unsupported', host: 'generativelanguage.googleapis.com' };
  if (provider === 'openai') return { id: 'openai', label: 'OpenAI', mode: 'unsupported', host: 'api.openai.com' };
  return { id: 'unknown', label: 'API', mode: 'unsupported' };
}

export function detectBalanceProvider(baseUrl?: string, configuredProvider?: string, model?: string): string {
  return detectBalanceTarget({ baseUrl, provider: configuredProvider, model }).id;
}

function pickData(payload: any): any {
  if (payload && payload.data && typeof payload.data === 'object') return payload.data;
  return payload || {};
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data?: any; error?: string; aborted?: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    const text = await res.text();
    try {
      return { ok: true, status: res.status, data: JSON.parse(text) };
    } catch {
      return { ok: false, status: res.status, error: '响应非 JSON' };
    }
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      aborted: controller.signal.aborted,
      error: controller.signal.aborted ? '查询超时' : String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeCompatRootBase(rawBase: string): string {
  let clean = rawBase.trim().replace(/\/+$/, '');
  clean = clean.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  if (!/\/v\d+(?:alpha|beta)?$/i.test(clean)) {
    clean = `${clean}/v1`;
  }
  return clean;
}

function formatDateYmd(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function saveCache(key: string, value: BalanceQueryResult): BalanceQueryResult {
  balanceCache = { at: Date.now(), key, value };
  return value;
}

export async function fetchAccountBalance(
  cfg: { baseUrl?: string; provider?: string; model?: string; apiKey?: string },
  opts?: { forceRefresh?: boolean; fetchImpl?: typeof fetch },
): Promise<BalanceQueryResult> {
  const target = detectBalanceTarget(cfg);
  const model = cfg?.model ? String(cfg.model).trim() : undefined;

  if (target.mode === 'unsupported') {
    return {
      supported: false,
      kind: 'unsupported',
      provider: target.id,
      providerLabel: target.label,
      model,
      reason: 'unsupported_provider',
    };
  }

  const key = String(cfg?.apiKey || '').trim();
  if (!key) {
    if (target.mode === 'quota_probe') {
      return {
        supported: false,
        kind: 'unsupported',
        provider: target.id,
        providerLabel: target.label,
        model,
        reason: 'missing_api_key',
      };
    }
    return {
      supported: true,
      kind: 'balance',
      ok: false,
      provider: target.id,
      providerLabel: target.label,
      model,
      error: '未配置 API Key',
    };
  }

  const cacheKey = `${target.id}|${String(cfg?.baseUrl || '').trim()}|${model || ''}|${key.slice(-8)}`;
  if (!opts?.forceRefresh && balanceCache && balanceCache.key === cacheKey && Date.now() - balanceCache.at < CACHE_MS) {
    return { ...balanceCache.value, cached: true };
  }

  const fetchImpl = opts?.fetchImpl || globalThis.fetch;

  if (target.id === 'deepseek') {
    const res = await fetchJsonWithTimeout(fetchImpl, 'https://api.deepseek.com/user/balance', key, 4000);
    if (!res.ok) {
      return saveCache(cacheKey, {
        supported: true,
        kind: 'balance',
        ok: false,
        provider: target.id,
        providerLabel: target.label,
        model,
        error: res.error,
      });
    }
    const balances: BalanceEntry[] = Array.isArray(res.data?.balance_infos)
      ? res.data.balance_infos.map((item: any) => ({
          currency: String(item?.currency || 'CNY'),
          total: Number(item?.total_balance || 0),
          granted: Number(item?.granted_balance || 0),
          toppedUp: Number(item?.topped_up_balance || 0),
        }))
      : [];
    return saveCache(cacheKey, {
      supported: true,
      kind: 'balance',
      ok: true,
      provider: target.id,
      providerLabel: target.label,
      model,
      balances,
    });
  }

  if (target.id === 'moonshot') {
    const host = target.host || 'api.moonshot.cn';
    const currency = host.endsWith('.ai') ? 'USD' : 'CNY';
    const res = await fetchJsonWithTimeout(fetchImpl, `https://${host}/v1/users/me/balance`, key, 4000);
    if (!res.ok) {
      return saveCache(cacheKey, {
        supported: true,
        kind: 'balance',
        ok: false,
        provider: target.id,
        providerLabel: target.label,
        model,
        error: res.error,
      });
    }
    const data = pickData(res.data);
    return saveCache(cacheKey, {
      supported: true,
      kind: 'balance',
      ok: true,
      provider: target.id,
      providerLabel: target.label,
      model,
      balances: [{
        currency,
        total: Number(data.available_balance ?? data.total_balance ?? 0),
        granted: Number(data.voucher_balance || 0),
        toppedUp: Number(data.cash_balance || 0),
      }],
    });
  }

  if (target.id === 'siliconflow') {
    const host = target.host || 'api.siliconflow.cn';
    const currency = host.endsWith('.com') ? 'USD' : 'CNY';
    const res = await fetchJsonWithTimeout(fetchImpl, `https://${host}/v1/user/info`, key, 4000);
    if (!res.ok) {
      return saveCache(cacheKey, {
        supported: true,
        kind: 'balance',
        ok: false,
        provider: target.id,
        providerLabel: target.label,
        model,
        error: res.error,
      });
    }
    const data = pickData(res.data);
    const total = Number(data.totalBalance ?? data.balance ?? data.chargeBalance ?? 0);
    return saveCache(cacheKey, {
      supported: true,
      kind: 'balance',
      ok: true,
      provider: target.id,
      providerLabel: target.label,
      model,
      balances: [{ currency, total, granted: 0, toppedUp: total }],
    });
  }

  if (target.id === 'openrouter') {
    const creditsRes = await fetchJsonWithTimeout(fetchImpl, 'https://openrouter.ai/api/v1/credits', key, 4000);
    if (creditsRes.ok) {
      const data = pickData(creditsRes.data);
      if (Number.isFinite(Number(data?.total_credits)) && data?.total_credits !== undefined) {
        const credits = Number(data.total_credits || 0);
        const usage = Number(data.total_usage || 0);
        return saveCache(cacheKey, {
          supported: true,
          kind: 'balance',
          ok: true,
          provider: target.id,
          providerLabel: target.label,
          model,
          balances: [{ currency: 'USD', total: Number((credits - usage).toFixed(4)), granted: 0, toppedUp: credits }],
        });
      }
    }
    // 子 Key 无 credits 权限时自动降级查询 Key 额度
    const keyRes = await fetchJsonWithTimeout(fetchImpl, 'https://openrouter.ai/api/v1/auth/key', key, 4000);
    if (keyRes.ok) {
      const data = pickData(keyRes.data);
      const used = Number(data?.usage || 0);
      if (data && data.limit === null) {
        return saveCache(cacheKey, {
          supported: true,
          kind: 'quota',
          ok: true,
          provider: target.id,
          providerLabel: target.label,
          model,
          quota: { currency: 'USD', unlimited: true, used },
        });
      }
      if (data && data.limit !== undefined && Number.isFinite(Number(data.limit))) {
        const limit = Number(data.limit);
        const remaining = data.limit_remaining != null && Number.isFinite(Number(data.limit_remaining))
          ? Number(data.limit_remaining)
          : Math.max(0, Number((limit - used).toFixed(4)));
        return saveCache(cacheKey, {
          supported: true,
          kind: 'quota',
          ok: true,
          provider: target.id,
          providerLabel: target.label,
          model,
          quota: { currency: 'USD', total: limit, used, remaining },
        });
      }
    }
    return saveCache(cacheKey, {
      supported: true,
      kind: 'balance',
      ok: false,
      provider: target.id,
      providerLabel: target.label,
      model,
      error: creditsRes.error || keyRes.error || '查询失败',
    });
  }

  // 自定义 OpenAI 兼容中转站（One-API / New-API 等）：探测额度接口
  const rootBase = normalizeCompatRootBase(String(cfg?.baseUrl || ''));
  const subRes = await fetchJsonWithTimeout(fetchImpl, `${rootBase}/dashboard/billing/subscription`, key, 3000);
  if (!subRes.ok || !subRes.data || typeof subRes.data !== 'object') {
    return saveCache(cacheKey, {
      supported: false,
      kind: 'unsupported',
      provider: target.id,
      providerLabel: target.label,
      model,
      reason: 'quota_api_unavailable',
    });
  }
  const sub = pickData(subRes.data);
  if (sub.unlimited_quota === true) {
    return saveCache(cacheKey, {
      supported: true,
      kind: 'quota',
      ok: true,
      provider: target.id,
      providerLabel: target.label,
      model,
      quota: { currency: 'USD', unlimited: true },
    });
  }
  const rawTotal = sub.hard_limit_usd ?? sub.system_hard_limit_usd;
  if (rawTotal === undefined || rawTotal === null || !Number.isFinite(Number(rawTotal))) {
    return saveCache(cacheKey, {
      supported: false,
      kind: 'unsupported',
      provider: target.id,
      providerLabel: target.label,
      model,
      reason: 'quota_api_unavailable',
    });
  }
  const total = Number(rawTotal);
  const nowMs = Date.now();
  const startDate = formatDateYmd(nowMs - 90 * 86_400_000);
  const endDate = formatDateYmd(nowMs + 86_400_000);
  const usageRes = await fetchJsonWithTimeout(
    fetchImpl,
    `${rootBase}/dashboard/billing/usage?start_date=${startDate}&end_date=${endDate}`,
    key,
    3000,
  );
  const used = usageRes.ok && Number.isFinite(Number(usageRes.data?.total_usage))
    ? Number((Number(usageRes.data.total_usage) / 100).toFixed(4))
    : 0;
  const remaining = Math.max(0, Number((total - used).toFixed(4)));
  const expiresAt = Number.isFinite(Number(sub.access_until)) && Number(sub.access_until) > 0
    ? Number(sub.access_until) * 1000
    : undefined;

  return saveCache(cacheKey, {
    supported: true,
    kind: 'quota',
    ok: true,
    provider: target.id,
    providerLabel: target.label,
    model,
    quota: { currency: 'USD', total, used, remaining, expiresAt },
  });
}
