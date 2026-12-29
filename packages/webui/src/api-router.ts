/**
 * PinoBot WebUI 后端 HTTP API 路由（原生 node:http，零第三方 Web 框架）。
 * 覆盖 M1~M4 全部能力：对话与审批、授权目录与快照、回收站三策略回滚、
 * 通道配置与状态、长期记忆、worker_threads 插件管理、工坊对话与静态市场。
 */

import * as http from 'node:http';
import * as crypto from 'node:crypto';
import type { ChannelManager } from '@pinobot/adapters';
import {
  ChatProvider,
  PinoAgentRuntime,
  type ChannelType,
  type LlmCaller,
  type MemoryChannel,
  type MemoryScopeKind,
  type MonitorQueryOptions,
  type PinoSqliteStore,
  type ProactiveDirectScheduler,
  type SocialCoordinator,
  type ToolOrigin,
  type TrashRestoreConflictStrategy,
} from '@pinobot/core';
import {
  PluginBuilderService,
  type PluginHost,
  type PluginMarketplaceClient,
  type PluginPermission,
} from '@pinobot/plugin-host';
import {
  createFileSandboxTools,
  createReadWebpageTool,
  createWebSearchTool,
  type LocalFileSandbox,
} from '@pinobot/tools';
import { fetchAccountBalance } from './balance-client';
import type { PinoConfigStore } from './config-store';
import { createDemoBuilderLlmCaller, createDemoLlmCaller } from './demo-llm';
import { PinoLogBuffer, type LogLevel } from './log-buffer';
import { renderWebUiHtml } from './ui-page';

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5MB（支持本地 .zip 插件包导入）

export interface WebUiServerOptions {
  store: PinoSqliteStore;
  sandbox: LocalFileSandbox;
  configStore: PinoConfigStore;
  version?: string;
  pluginHost?: PluginHost;
  marketplace?: PluginMarketplaceClient;
  channelManager?: ChannelManager;
  coordinator?: SocialCoordinator;
  proactiveScheduler?: ProactiveDirectScheduler;
  logBuffer?: PinoLogBuffer;
  llmOverride?: LlmCaller;
  builderLlmOverride?: LlmCaller;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('请求体超过 5MB 上限'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req: http.IncomingMessage): Promise<any> {
  const buf = await readRawBody(req);
  const raw = buf.toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

function safeTokenEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function extractToken(req: http.IncomingMessage): string {
  const auth = String(req.headers.authorization || '').trim();
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  return String(req.headers['x-pinobot-token'] || '').trim();
}

export function createWebUiServer(options: WebUiServerOptions): http.Server {
  const { store, sandbox, configStore, pluginHost, marketplace, channelManager, coordinator, proactiveScheduler } = options;
  const logBuffer = options.logBuffer || new PinoLogBuffer(1000);
  const version = options.version || '0.5.0';
  const demoLlm = createDemoLlmCaller(() => store.listGrants()[0]?.realPath ?? null);
  const demoBuilderLlm = createDemoBuilderLlmCaller();
  logBuffer.info('webui', `PinoBot WebUI v${version} 初始化完成`);

  const buildTools = () => [
    ...createFileSandboxTools(sandbox),
    createWebSearchTool(),
    createReadWebpageTool(),
    ...(pluginHost ? pluginHost.getAgentTools() : []),
  ];

  const resolveLlm: LlmCaller = (req) => {
    if (options.llmOverride) return options.llmOverride(req);
    const cfg = configStore.getInternalConfig().llm;
    if (cfg.mode === 'live' && cfg.apiKey) {
      const provider = new ChatProvider({
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
      });
      return provider.chat({
        ...req,
        temperature: req.temperature ?? cfg.temperature,
        maxTokens: req.maxTokens ?? cfg.maxOutputTokens,
      });
    }
    return demoLlm(req);
  };

  const resolveBuilderLlm: LlmCaller = (req) => {
    if (options.builderLlmOverride) return options.builderLlmOverride(req);
    const cfg = configStore.getInternalConfig().llm;
    if (cfg.mode === 'live' && cfg.apiKey) {
      const provider = new ChatProvider({
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
      });
      return provider.chat({
        ...req,
        temperature: req.temperature ?? cfg.temperature,
        maxTokens: req.maxTokens ?? cfg.maxOutputTokens,
      });
    }
    return demoBuilderLlm(req);
  };

  const makeRuntime = () => new PinoAgentRuntime({
    store,
    llm: resolveLlm,
    tools: buildTools(),
    computeFileHash: (p) => sandbox.computeSha256(p),
    dailyTokenLimit: configStore.getInternalConfig().llm.dailyTokenLimit,
  });

  const applyChannelConfig = async () => {
    if (!channelManager) return [];
    const ch = configStore.getInternalConfig().channels;
    const statuses = await channelManager.applyConfig({
      dingtalk: ch.dingtalk,
      feishu: ch.feishu,
      qqOneBot: ch.qqOneBot,
    });
    logBuffer.info('channels', `通道重连完成: ${statuses.map((s) => `${s.channel}=${s.status}`).join(', ')}`);
    return statuses;
  };

  const getChannelStatuses = () => {
    const ch = configStore.getPublicConfig().channels;
    return channelManager
      ? channelManager.getStatuses()
      : [
          { channel: 'dingtalk', enabled: ch.dingtalk.enabled, configured: Boolean(ch.dingtalk.clientId && ch.dingtalk.hasClientSecret), status: 'disconnected', lastError: '' },
          { channel: 'feishu', enabled: ch.feishu.enabled, configured: Boolean(ch.feishu.appId && ch.feishu.hasAppSecret), status: 'disconnected', lastError: '' },
          { channel: 'qq-onebot', enabled: ch.qqOneBot.enabled, configured: Boolean(ch.qqOneBot.wsUrl), status: 'disconnected', lastError: '' },
        ];
  };

  const parseMonitorQuery = (urlObj: URL): MonitorQueryOptions => {
    const cfg = configStore.getInternalConfig().llm;
    const daysParam = urlObj.searchParams.get('days');
    const startParam = urlObj.searchParams.get('startDate');
    const endParam = urlObj.searchParams.get('endDate');
    let startMs: number | undefined;
    let endMs: number | undefined;

    if (startParam) {
      const parsed = Date.parse(`${startParam}T00:00:00`);
      if (Number.isFinite(parsed)) startMs = parsed;
    } else if (daysParam && Number(daysParam) > 0) {
      const d = Math.max(1, Math.min(365, Math.floor(Number(daysParam))));
      const now = new Date();
      now.setHours(0, 0, 0, 0);
      startMs = now.getTime() - (d - 1) * 86_400_000;
    }
    if (endParam) {
      const parsed = Date.parse(`${endParam}T23:59:59.999`);
      if (Number.isFinite(parsed)) endMs = parsed;
    }
    return {
      startMs,
      endMs,
      channel: urlObj.searchParams.get('channel') || undefined,
      conversationId: urlObj.searchParams.get('conversationId') || undefined,
      priceInputPerM: cfg.priceInputPerM,
      priceOutputPerM: cfg.priceOutputPerM,
      priceCachePerM: cfg.priceCachePerM,
    };
  };

  return http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = renderWebUiHtml(version);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (!pathname.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: 'Not Found' });
      return;
    }

    const adminToken = configStore.getInternalConfig().security.adminToken;
    if (pathname === '/api/auth/check' && method === 'GET') {
      const provided = extractToken(req);
      sendJson(res, 200, {
        ok: true,
        authRequired: Boolean(adminToken),
        authenticated: !adminToken || Boolean(provided && safeTokenEquals(provided, adminToken)),
      });
      return;
    }

    if (adminToken) {
      const provided = extractToken(req);
      if (!provided || !safeTokenEquals(provided, adminToken)) {
        sendJson(res, 401, { ok: false, error: '未授权：请提供正确的管理密令（adminToken）' });
        return;
      }
    }

    try {
      // 1. 健康状态
      if (method === 'GET' && pathname === '/api/health') {
        const cfg = configStore.getInternalConfig().llm;
        sendJson(res, 200, {
          ok: true,
          version,
          mode: cfg.mode === 'live' && cfg.apiKey ? 'live' : 'demo',
          grantCount: store.listGrants().length,
          pendingTicketCount: store.listTickets('pending').length,
          pluginCount: pluginHost ? pluginHost.listPlugins().length : 0,
        });
        return;
      }

      // 2. 配置读取（严格脱敏）与更新
      if (pathname === '/api/config') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, config: configStore.getPublicConfig() });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const updated = configStore.update({
            llm: body?.llm,
            security: body?.security,
            channels: body?.channels,
            social: body?.social,
            groupOverrides: body?.groupOverrides,
            moderation: body?.moderation,
            meme: body?.meme,
            proactiveDirect: body?.proactiveDirect,
            chatStyle: body?.chatStyle,
          });
          if (coordinator) {
            const internal = configStore.getInternalConfig();
            coordinator.setPersonaPrompt(internal.llm.systemPrompt);
            coordinator.updateSocialPolicy(internal.social);
            coordinator.setGroupOverrides(internal.groupOverrides);
            coordinator.moderation?.updatePolicy(internal.moderation);
            coordinator.memePicker?.updatePolicy(internal.meme);
            coordinator.chatStyle?.updatePolicy(internal.chatStyle);
          }
          if (proactiveScheduler) {
            proactiveScheduler.updateConfig(configStore.getInternalConfig().proactiveDirect);
          }
          logBuffer.info('config', '配置已保存并热同步至运行时');
          sendJson(res, 200, { ok: true, config: updated });
          return;
        }
      }

      // 2.2 已扫描聊天风格列表
      if (pathname === '/api/styles' && method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          styles: coordinator?.chatStyle?.listAvailableStyles() || [],
        });
        return;
      }

      // 2.25 账户余额查询（自动识别 DeepSeek 等厂家，60s 缓存）
      if (pathname === '/api/monitor/balance' && method === 'GET') {
        const llmCfg = configStore.getInternalConfig().llm;
        const forceRefresh = urlObj.searchParams.get('refresh') === '1';
        const balance = await fetchAccountBalance(
          { baseUrl: llmCfg.baseUrl, provider: llmCfg.provider, model: llmCfg.model, apiKey: llmCfg.apiKey },
          { forceRefresh },
        );
        sendJson(res, 200, { ok: true, balance });
        return;
      }

      // 2.3 统一群目录（实时拉取 OneBot 等适配器群名 + 已配置分群覆盖 + 记忆库已出现群号）
      if (pathname === '/api/groups/catalog' && method === 'GET') {
        const map = new Map<string, {
          channel: ChannelType;
          conversationId: string;
          groupId: string;
          groupName: string;
          label: string;
          configured: boolean;
          override?: any;
        }>();
        const ensure = (ch: ChannelType, gidRaw: string) => {
          const gid = String(gidRaw || '').replace(/^group:/, '').trim();
          const convId = gid.startsWith('group:') ? gid : `group:${gid}`;
          const key = `${ch}:${gid}`;
          let item = map.get(key);
          if (!item) {
            item = { channel: ch, conversationId: convId, groupId: gid, groupName: '', label: '', configured: false };
            map.set(key, item);
          }
          return item;
        };

        const adapters = channelManager ? channelManager.getAdapters() : [];
        await Promise.all(adapters.map(async (ad) => {
          if (typeof ad.listGroups !== 'function') return;
          try {
            const list = await ad.listGroups();
            for (const g of list || []) {
              const entry = ensure(ad.channel, g.id);
              if (g.name) entry.groupName = g.name;
            }
          } catch {
            // ignore live catalog errors
          }
        }));

        for (const ov of configStore.getPublicConfig().groupOverrides) {
          const entry = ensure(ov.channel, ov.conversationId);
          entry.configured = true;
          entry.override = ov;
          if (ov.label) entry.label = ov.label;
          if (ov.groupName && !entry.groupName) entry.groupName = ov.groupName;
        }

        const groupMems = store.listMemories({ scopeKind: 'group', limit: 500 });
        for (const m of groupMems) {
          if (m.channel !== 'global') {
            ensure(m.channel as ChannelType, m.scopeId);
          }
        }

        const groups = Array.from(map.values()).sort((a, b) => {
          if (a.channel !== b.channel) return a.channel.localeCompare(b.channel);
          if (a.configured !== b.configured) return a.configured ? -1 : 1;
          return a.groupId.localeCompare(b.groupId);
        });
        sendJson(res, 200, { ok: true, groups });
        return;
      }

      // 2.4 自动群管控规则与黑名单接口（仅外部 IM 群聊生效）
      if (pathname === '/api/moderation/rules') {
        if (method === 'GET') {
          const channel = urlObj.searchParams.get('channel') || undefined;
          const scopeId = urlObj.searchParams.get('scopeId') || undefined;
          sendJson(res, 200, { ok: true, rules: store.listModerationRules({ channel, scopeId, activeOnly: false }) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const keyword = String(body?.keyword || '').trim();
          if (!keyword) {
            sendJson(res, 400, { ok: false, error: '违禁词不能为空' });
            return;
          }
          const rule = store.upsertModerationRule({
            channel: (body?.channel || 'global') as MemoryChannel,
            scopeId: String(body?.scopeId || 'global'),
            keyword,
            score: Number(body?.score ?? 100),
            active: body?.active !== false,
          });
          sendJson(res, 200, { ok: true, rule });
          return;
        }
      }
      const modRuleDel = /^\/api\/moderation\/rules\/(\d+)$/.exec(pathname);
      if (modRuleDel && method === 'DELETE') {
        const ok = store.deleteModerationRule(Number(modRuleDel[1]));
        sendJson(res, ok ? 200 : 404, { ok });
        return;
      }
      if (pathname === '/api/moderation/blacklist') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, blacklist: store.listBlacklist({ activeOnly: false }) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const userId = String(body?.userId || '').trim();
          if (!userId) {
            sendJson(res, 400, { ok: false, error: 'userId 不能为空' });
            return;
          }
          const entry = store.upsertBlacklist({
            channel: (body?.channel || 'global') as MemoryChannel,
            scopeId: String(body?.scopeId || 'global'),
            userId,
            reason: body?.reason ? String(body.reason) : undefined,
          });
          sendJson(res, 200, { ok: true, entry });
          return;
        }
      }
      const modBlDel = /^\/api\/moderation\/blacklist\/(\d+)$/.exec(pathname);
      if (modBlDel && method === 'DELETE') {
        const ok = store.deleteBlacklist(Number(modBlDel[1]));
        sendJson(res, ok ? 200 : 404, { ok });
        return;
      }

      // 2.5 分群独立配置接口
      if (pathname === '/api/groups/overrides') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, overrides: configStore.getPublicConfig().groupOverrides });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const list = Array.isArray(body?.overrides) ? body.overrides : [];
          const updated = configStore.update({ groupOverrides: list });
          coordinator?.setGroupOverrides(configStore.getInternalConfig().groupOverrides);
          logBuffer.info('groups', `分群覆盖规则已更新（共 ${updated.groupOverrides.length} 条）`);
          sendJson(res, 200, { ok: true, overrides: updated.groupOverrides });
          return;
        }
      }

      // 2.6 监控统计与导出
      if (pathname === '/api/monitor/summary' && method === 'GET') {
        const query = parseMonitorQuery(urlObj);
        const summary = store.getMonitorSummary(query);
        sendJson(res, 200, {
          ok: true,
          summary,
          channels: getChannelStatuses(),
          pendingTicketCount: store.listTickets('pending').length,
          pluginCount: pluginHost ? pluginHost.listPlugins().length : 0,
        });
        return;
      }
      if (pathname === '/api/monitor/export' && method === 'GET') {
        const query = parseMonitorQuery(urlObj);
        const summary = store.getMonitorSummary(query);
        const format = (urlObj.searchParams.get('format') || 'json').toLowerCase();
        if (format === 'csv') {
          const header = 'date,totalRuns,completedRuns,failedRuns,tokensIn,tokensOut,cacheTokens,estimatedCostCny';
          const lines = summary.daily.map((d) =>
            `${d.date},${d.totalRuns},${d.completedRuns},${d.failedRuns},${d.tokensIn},${d.tokensOut},${d.cacheTokens},${d.estimatedCostCny}`,
          );
          const csv = [header, ...lines].join('\n');
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="pinobot-monitor.csv"',
          });
          res.end(csv);
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="pinobot-monitor.json"',
        });
        res.end(JSON.stringify(summary, null, 2));
        return;
      }

      // 2.7 实时日志接口
      if (pathname === '/api/logs') {
        if (method === 'GET') {
          const rawLevel = (urlObj.searchParams.get('level') || 'all').toLowerCase();
          const level: LogLevel | 'all' = rawLevel === 'info' || rawLevel === 'warn' || rawLevel === 'error' ? rawLevel : 'all';
          const keyword = urlObj.searchParams.get('q') || '';
          const limit = Number(urlObj.searchParams.get('limit') || 200);
          sendJson(res, 200, {
            ok: true,
            logs: logBuffer.query({ level, keyword, limit }),
            total: logBuffer.size(),
          });
          return;
        }
        if (method === 'DELETE') {
          logBuffer.clear();
          logBuffer.info('logs', '日志缓冲已清空');
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      // 3. 通道状态与热重连
      if (pathname === '/api/channels/status' && method === 'GET') {
        sendJson(res, 200, { ok: true, channels: getChannelStatuses() });
        return;
      }
      if (pathname === '/api/channels/reconnect' && method === 'POST') {
        const statuses = await applyChannelConfig();
        sendJson(res, 200, { ok: true, channels: statuses });
        return;
      }

      // 4. 长期记忆管理（支持平台/作用域/群号筛选、关键词搜索与分页）
      if (pathname === '/api/memories' && method === 'GET') {
        const channel = urlObj.searchParams.get('channel') || undefined;
        const scopeKind = urlObj.searchParams.get('scopeKind') || undefined;
        const scopeId = urlObj.searchParams.get('scopeId') || undefined;
        const query = urlObj.searchParams.get('q') || undefined;
        const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 100)));
        const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));
        const memories = store.listMemories({ channel, scopeKind, scopeId, query, limit, offset });
        const total = store.countMemories({ channel, scopeKind, scopeId, query });
        sendJson(res, 200, { ok: true, memories, total });
        return;
      }
      if (pathname === '/api/memories' && method === 'POST') {
        const body = await readJsonBody(req);
        const content = String(body?.content || '').trim();
        if (!content) {
          sendJson(res, 400, { ok: false, error: '记忆内容不能为空' });
          return;
        }
        const scopeKind: MemoryScopeKind = body?.scopeKind === 'group' || body?.scopeKind === 'user' ? body.scopeKind : 'global';
        const rawCh = String(body?.channel || '').trim();
        const channel: MemoryChannel = scopeKind === 'global'
          ? 'global'
          : (rawCh === 'qq-onebot' || rawCh === 'dingtalk' || rawCh === 'feishu' || rawCh === 'local-webui' || rawCh === 'global'
            ? rawCh
            : 'local-webui');
        const memory = store.upsertMemory({
          channel,
          scopeKind,
          scopeId: scopeKind === 'global' ? 'global' : String(body?.scopeId || 'default'),
          category: String(body?.category || 'fact'),
          content,
        });
        sendJson(res, 200, { ok: true, memory });
        return;
      }
      const memDelMatch = /^\/api\/memories\/(\d+)$/.exec(pathname);
      if (memDelMatch && method === 'DELETE') {
        const removed = store.deleteMemory(Number(memDelMatch[1]));
        sendJson(res, removed ? 200 : 404, { ok: removed });
        return;
      }

      // 5. 授权目录管理
      if (pathname === '/api/grants' && method === 'GET') {
        sendJson(res, 200, { ok: true, grants: store.listGrants() });
        return;
      }
      if (pathname === '/api/grants' && method === 'POST') {
        const body = await readJsonBody(req);
        const dirPath = String(body?.dirPath || '').trim();
        const label = String(body?.label || '').trim();
        const access = body?.access === 'read-only' ? 'read-only' : 'read-write';
        if (!dirPath) {
          sendJson(res, 400, { ok: false, error: 'dirPath 不能为空' });
          return;
        }
        const grant = await sandbox.addGrant({
          label,
          dirPath,
          access,
          allowInOwnerDirect: body?.allowInOwnerDirect !== false,
          allowReadInGroup: body?.allowReadInGroup === true,
        });
        sendJson(res, 200, { ok: true, grant });
        return;
      }
      const grantDelMatch = /^\/api\/grants\/([^/]+)$/.exec(pathname);
      if (grantDelMatch && method === 'DELETE') {
        const id = decodeURIComponent(grantDelMatch[1]);
        const removed = store.removeGrant(id);
        sendJson(res, removed ? 200 : 404, { ok: removed, error: removed ? undefined : '未找到该授权目录' });
        return;
      }

      // 5.8 控制台多会话管理（左侧分栏 + 自动命名）
      if (pathname === '/api/chat/sessions' && method === 'GET') {
        sendJson(res, 200, { ok: true, sessions: store.listChatSessions(80) });
        return;
      }
      if (pathname === '/api/chat/sessions' && method === 'POST') {
        const body = await readJsonBody(req).catch(() => ({}));
        const session = store.createChatSession({
          title: body?.title ? String(body.title).trim().slice(0, 40) : '新对话',
          origin: body?.origin ? String(body.origin) : 'local-webui',
          channel: body?.channel ? String(body.channel) : 'local-webui',
        });
        sendJson(res, 200, { ok: true, session });
        return;
      }
      const sessMsgMatch = /^\/api\/chat\/sessions\/([^/]+)\/messages$/.exec(pathname);
      if (sessMsgMatch && method === 'GET') {
        const sid = decodeURIComponent(sessMsgMatch[1]);
        const session = store.getChatSession(sid);
        if (!session) return sendJson(res, 404, { ok: false, error: '会话不存在' });
        sendJson(res, 200, { ok: true, session, messages: store.listChatMessages(sid, 200) });
        return;
      }
      const sessItemMatch = /^\/api\/chat\/sessions\/([^/]+)$/.exec(pathname);
      if (sessItemMatch) {
        const sid = decodeURIComponent(sessItemMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const title = String(body?.title || '').trim();
          if (!title) return sendJson(res, 400, { ok: false, error: '标题不能为空' });
          const updated = store.updateChatSession(sid, { title, titleAuto: false });
          if (!updated) return sendJson(res, 404, { ok: false, error: '会话不存在' });
          sendJson(res, 200, { ok: true, session: updated });
          return;
        }
        if (method === 'DELETE') {
          const ok = store.deleteChatSession(sid);
          sendJson(res, ok ? 200 : 404, { ok });
          return;
        }
      }

      // 6. 对话执行入口（传入 sessionId 时启用多会话落库与首轮自动简短命名）
      if (pathname === '/api/chat' && method === 'POST') {
        const body = await readJsonBody(req);
        const text = String(body?.text || '').trim();
        if (!text) {
          sendJson(res, 400, { ok: false, error: 'text 不能为空' });
          return;
        }
        const originRaw = String(body?.origin || 'local-webui');
        const origin: ToolOrigin =
          originRaw === 'owner-direct' || originRaw === 'member-direct' || originRaw === 'group'
            ? originRaw
            : 'local-webui';
        const roleRaw = String(body?.role || '');
        const senderRole: 'owner' | 'admin' | 'member' =
          roleRaw === 'owner' || roleRaw === 'admin' || roleRaw === 'member'
            ? roleRaw
            : (origin === 'group' || origin === 'member-direct' ? 'member' : 'owner');
        const rawChannel = String(body?.channel || '');
        const channel: ChannelType =
          rawChannel === 'dingtalk' || rawChannel === 'feishu' || rawChannel === 'qq-onebot' || rawChannel === 'local-webui'
            ? rawChannel
            : (origin === 'local-webui' ? 'local-webui' : 'dingtalk');
        const sessionIdRaw = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
        let session = sessionIdRaw ? store.getChatSession(sessionIdRaw) : null;
        if (sessionIdRaw && !session) {
          session = store.createChatSession({ sessionId: sessionIdRaw, origin, channel });
        }
        let userPrompt = text;
        if (session) {
          const prevMsgs = store.listChatMessages(session.sessionId, 12);
          if (prevMsgs.length > 0) {
            const ctxLines = prevMsgs.slice(-10).map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${m.text.slice(0, 300)}`);
            userPrompt = `【本会话历史上下文】\n${ctxLines.join('\n')}\n\n【本轮用户输入】\n${text}`;
          }
          store.appendChatMessage({ sessionId: session.sessionId, role: 'user', text });
          store.updateChatSession(session.sessionId, { origin, channel });
        }

        const cfg = configStore.getInternalConfig().llm;
        const runtime = makeRuntime();
        const outcome = await runtime.startRun({
          origin,
          channel,
          conversationId: String(body?.conversationId || (session ? `webui_${session.sessionId}` : `webui_${channel}_${origin}`)),
          sender: {
            id: origin === 'group' ? 'group_member' : (origin === 'member-direct' ? 'member_direct' : 'owner_local'),
            displayName: origin === 'group' ? '群友(模拟)' : (origin === 'member-direct' ? '非主人私聊(模拟)' : '主人'),
            role: senderRole,
          },
          system: cfg.systemPrompt,
          user: userPrompt,
          approverId: 'owner_local',
        });

        let sessionTitle: string | undefined;
        if (session) {
          if (outcome.replyText) {
            store.appendChatMessage({
              sessionId: session.sessionId,
              role: 'assistant',
              text: outcome.replyText,
              runId: outcome.runId,
            });
          } else if (outcome.status === 'awaiting_approval') {
            store.appendChatMessage({
              sessionId: session.sessionId,
              role: 'system',
              text: `已挂起等待审批（${(outcome.tickets || []).length} 项）`,
              runId: outcome.runId,
            });
          }
          if (session.title === '新对话' && !session.titleAuto) {
            let derived = text.replace(/\s+/g, ' ').replace(/[，。！？、；：,.!?;:"'`]+$/g, '').trim().slice(0, 14);
            if (cfg.mode === 'live' && cfg.apiKey && !options.llmOverride) {
              try {
                const sumRes = await resolveLlm({
                  system: '你是标题助手。请根据用户的第一句话总结一个简短中文对话标题，不超过12个字，不要标点和引号，直接输出标题本身。',
                  user: `用户：${text.slice(0, 200)}\n助手：${String(outcome.replyText || '').slice(0, 200)}`,
                  maxTokens: 32,
                  temperature: 0.3,
                  disableThinking: true,
                  timeoutMs: 4500,
                });
                const cleaned = String(sumRes?.text || '').replace(/[\r\n"'`《》【】\[\]，。！？!?.]+/g, '').trim();
                if (sumRes?.ok && cleaned && cleaned.length >= 2) {
                  derived = cleaned.slice(0, 14);
                }
              } catch {
                // fall back to truncated prompt
              }
            }
            if (derived) {
              const updatedSess = store.updateChatSession(session.sessionId, { title: derived, titleAuto: true });
              sessionTitle = updatedSess?.title;
            }
          } else {
            sessionTitle = session.title;
          }
        }

        logBuffer.info('chat', `[${channel}/${origin}] run=${outcome.runId} status=${outcome.status}`);
        sendJson(res, 200, {
          ok: true,
          ...outcome,
          sessionId: session?.sessionId,
          sessionTitle,
          steps: store.listSteps(outcome.runId),
        });
        return;
      }

      // 7. 审批单查询与决定（断点恢复）
      if (pathname === '/api/tickets' && method === 'GET') {
        const statusParam = urlObj.searchParams.get('status') || undefined;
        const tickets = store.listTickets(statusParam as any, 100);
        sendJson(res, 200, { ok: true, tickets });
        return;
      }
      const decideMatch = /^\/api\/tickets\/([^/]+)\/decide$/.exec(pathname);
      if (decideMatch && method === 'POST') {
        const ticketId = decodeURIComponent(decideMatch[1]);
        const body = await readJsonBody(req);
        const decision = body?.decision === 'rejected' ? 'rejected' : 'approved';
        const actorId = String(body?.actorId || 'owner_local');
        const runtime = makeRuntime();
        const outcome = await runtime.resumeFromApproval(ticketId, decision, actorId);
        sendJson(res, 200, {
          ok: true,
          ...outcome,
          ticket: store.getTicket(ticketId),
          steps: outcome.runId ? store.listSteps(outcome.runId) : [],
        });
        return;
      }

      // 8. 回收站浏览、冲突安全回滚与彻底清理
      if (pathname === '/api/trash' && method === 'GET') {
        const grantId = urlObj.searchParams.get('grantId') || undefined;
        const includeResolved = urlObj.searchParams.get('includeResolved') === 'true';
        const items = await sandbox.listTrash(grantId, { includeResolved, limit: 100 });
        sendJson(res, 200, { ok: true, items });
        return;
      }
      const restoreMatch = /^\/api\/trash\/([^/]+)\/restore$/.exec(pathname);
      if (restoreMatch && method === 'POST') {
        const trashId = decodeURIComponent(restoreMatch[1]);
        const body = await readJsonBody(req);
        const rawConflict = String(body?.conflict || 'backup_existing');
        const conflict: TrashRestoreConflictStrategy =
          rawConflict === 'rename' || rawConflict === 'abort' ? rawConflict : 'backup_existing';
        const result = await sandbox.restoreFromTrash(trashId, 'local-webui', { conflict });
        sendJson(res, result.ok ? 200 : 409, result);
        return;
      }
      const purgeMatch = /^\/api\/trash\/([^/]+)$/.exec(pathname);
      if (purgeMatch && method === 'DELETE') {
        const trashId = decodeURIComponent(purgeMatch[1]);
        const result = await sandbox.purgeTrash(trashId, 'local-webui');
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      // 9. 文件快照列表与一键撤销
      if (pathname === '/api/snapshots' && method === 'GET') {
        sendJson(res, 200, { ok: true, snapshots: store.listSnapshots(80) });
        return;
      }
      const rollbackMatch = /^\/api\/snapshots\/([^/]+)\/rollback$/.exec(pathname);
      if (rollbackMatch && method === 'POST') {
        const snapId = decodeURIComponent(rollbackMatch[1]);
        const result = await sandbox.rollbackSnapshot(snapId);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      // 10. 插件宿主管理（worker_threads）
      if (pathname === '/api/plugins' && method === 'GET') {
        sendJson(res, 200, { ok: true, plugins: pluginHost ? pluginHost.listPlugins() : [] });
        return;
      }
      if (pathname === '/api/plugins/import-zip' && method === 'POST') {
        if (!marketplace) {
          sendJson(res, 400, { ok: false, error: '当前未挂载插件市场服务' });
          return;
        }
        const body = await readJsonBody(req);
        const base64 = String(body?.base64 || '').trim();
        if (!base64) {
          sendJson(res, 400, { ok: false, error: '缺少 base64 ZIP 内容' });
          return;
        }
        const plugin = await marketplace.installZipBuffer(Buffer.from(base64, 'base64'), 'local-zip');
        sendJson(res, 200, { ok: true, plugin });
        return;
      }
      const plugToggle = /^\/api\/plugins\/([^/]+)\/toggle$/.exec(pathname);
      if (plugToggle && method === 'POST') {
        if (!pluginHost) return sendJson(res, 400, { ok: false, error: '未挂载 PluginHost' });
        const id = decodeURIComponent(plugToggle[1]);
        const body = await readJsonBody(req);
        const plugin = await pluginHost.setPluginEnabled(id, Boolean(body?.enabled));
        sendJson(res, 200, { ok: true, plugin });
        return;
      }
      const plugReload = /^\/api\/plugins\/([^/]+)\/reload$/.exec(pathname);
      if (plugReload && method === 'POST') {
        if (!pluginHost) return sendJson(res, 400, { ok: false, error: '未挂载 PluginHost' });
        const id = decodeURIComponent(plugReload[1]);
        const plugin = await pluginHost.reloadPlugin(id);
        sendJson(res, 200, { ok: true, plugin });
        return;
      }
      const plugSnaps = /^\/api\/plugins\/([^/]+)\/snapshots$/.exec(pathname);
      if (plugSnaps && method === 'GET') {
        if (!pluginHost) return sendJson(res, 200, { ok: true, snapshots: [] });
        const id = decodeURIComponent(plugSnaps[1]);
        sendJson(res, 200, { ok: true, snapshots: pluginHost.listSnapshots(id) });
        return;
      }
      const plugRollback = /^\/api\/plugins\/([^/]+)\/rollback$/.exec(pathname);
      if (plugRollback && method === 'POST') {
        if (!pluginHost) return sendJson(res, 400, { ok: false, error: '未挂载 PluginHost' });
        const id = decodeURIComponent(plugRollback[1]);
        const body = await readJsonBody(req);
        const plugin = await pluginHost.rollbackSnapshot(id, String(body?.snapshotId || ''));
        sendJson(res, 200, { ok: true, plugin });
        return;
      }
      const plugExport = /^\/api\/plugins\/([^/]+)\/export$/.exec(pathname);
      if (plugExport && method === 'GET') {
        if (!marketplace) return sendJson(res, 400, { ok: false, error: '未挂载插件市场服务' });
        const id = decodeURIComponent(plugExport[1]);
        const exported = marketplace.exportPluginZip(id);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${exported.fileName}"`,
          'X-Pinobot-Sha256': exported.sha256,
        });
        res.end(exported.buffer);
        return;
      }

      // 11. 插件工坊对话窗（Builder Chat）
      if (pathname === '/api/builder/chat' && method === 'POST') {
        if (!pluginHost) return sendJson(res, 400, { ok: false, error: '未挂载 PluginHost' });
        const body = await readJsonBody(req);
        const text = String(body?.text || '').trim();
        if (!text) return sendJson(res, 400, { ok: false, error: 'text 不能为空' });
        const builder = new PluginBuilderService({ store, host: pluginHost, llm: resolveBuilderLlm });
        const outcome = await builder.runChat({ userText: text, origin: 'builder' });
        sendJson(res, 200, {
          ok: true,
          ...outcome,
          plugins: pluginHost.listPlugins(),
          steps: store.listSteps(outcome.runId),
        });
        return;
      }

      // 12. 静态插件市场
      if (pathname === '/api/marketplace/catalog' && method === 'GET') {
        if (!marketplace) {
          sendJson(res, 200, { ok: true, catalog: { version: 1, updatedAt: '', plugins: [] } });
          return;
        }
        const catalog = await marketplace.fetchCatalog();
        sendJson(res, 200, { ok: true, catalog });
        return;
      }
      if (pathname === '/api/marketplace/install' && method === 'POST') {
        if (!marketplace) return sendJson(res, 400, { ok: false, error: '未挂载插件市场服务' });
        const body = await readJsonBody(req);
        const pluginId = String(body?.pluginId || '').trim();
        const confirmedPermissions = (Array.isArray(body?.confirmedPermissions) ? body.confirmedPermissions : []) as PluginPermission[];
        const resInstall = await marketplace.installFromRegistry(pluginId, { confirmedPermissions });
        sendJson(res, 200, { ok: true, ...resInstall });
        return;
      }

      // 13. Trace 运行列表与详情回放（支持按平台筛选）
      if (pathname === '/api/runs' && method === 'GET') {
        const channel = urlObj.searchParams.get('channel') || undefined;
        sendJson(res, 200, { ok: true, runs: store.listRuns(60, channel) });
        return;
      }
      const runDetailMatch = /^\/api\/runs\/([^/]+)$/.exec(pathname);
      if (runDetailMatch && method === 'GET') {
        const runId = decodeURIComponent(runDetailMatch[1]);
        const run = store.getRun(runId);
        if (!run) {
          sendJson(res, 404, { ok: false, error: '未找到运行记录' });
          return;
        }
        const steps = store.listSteps(runId);
        const tickets = store.listTickets(undefined, 200).filter((t) => t.runId === runId);
        sendJson(res, 200, { ok: true, run, steps, tickets });
        return;
      }

      sendJson(res, 404, { ok: false, error: `未知接口：${method} ${pathname}` });
    } catch (err: any) {
      const msg = String(err?.message || err || '请求处理失败');
      logBuffer.error('api', `${method} ${pathname} -> ${msg}`);
      sendJson(res, 400, { ok: false, error: msg });
    }
  });
}
