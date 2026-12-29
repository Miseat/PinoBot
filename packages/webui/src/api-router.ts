/**
 * PinoBot WebUI 后端 HTTP API 路由（基于原生 node:http，零第三方 Web 框架）。
 */

import * as http from 'node:http';
import * as crypto from 'node:crypto';
import {
  ChatProvider,
  PinoAgentRuntime,
  type LlmCaller,
  type PinoSqliteStore,
  type ToolOrigin,
  type TrashRestoreConflictStrategy,
} from '@pinobot/core';
import {
  createFileSandboxTools,
  createReadWebpageTool,
  createWebSearchTool,
  type LocalFileSandbox,
} from '@pinobot/tools';
import type { PinoConfigStore } from './config-store';
import { createDemoLlmCaller } from './demo-llm';
import { renderWebUiHtml } from './ui-page';

const MAX_BODY_BYTES = 1024 * 1024; // 1MB

export interface WebUiServerOptions {
  store: PinoSqliteStore;
  sandbox: LocalFileSandbox;
  configStore: PinoConfigStore;
  version?: string;
  /** 可选注入自定义 LLM 调用器（供集成测试使用） */
  llmOverride?: LlmCaller;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('请求体超过 1MB 上限'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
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
  const { store, sandbox, configStore } = options;
  const version = options.version || '0.1.0';
  const demoLlm = createDemoLlmCaller(() => store.listGrants()[0]?.realPath ?? null);

  const buildTools = () => [
    ...createFileSandboxTools(sandbox),
    createWebSearchTool(),
    createReadWebpageTool(),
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
      return provider.chat(req);
    }
    return demoLlm(req);
  };

  const makeRuntime = () => new PinoAgentRuntime({
    store,
    llm: resolveLlm,
    tools: buildTools(),
    computeFileHash: (p) => sandbox.computeSha256(p),
    dailyTokenLimit: configStore.getInternalConfig().llm.dailyTokenLimit,
  });

  return http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    // 静态单页控制台（不回传任何密钥）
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

    // 仅 /api/auth/check 豁免 Token 校验，其余 /api/* 在配置了 adminToken 时强制鉴权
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
        });
        return;
      }

      // 2. 配置读取（脱敏）与更新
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
          });
          sendJson(res, 200, { ok: true, config: updated });
          return;
        }
      }

      // 3. 授权目录管理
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

      // 4. 对话执行入口
      if (pathname === '/api/chat' && method === 'POST') {
        const body = await readJsonBody(req);
        const text = String(body?.text || '').trim();
        if (!text) {
          sendJson(res, 400, { ok: false, error: 'text 不能为空' });
          return;
        }
        const originRaw = String(body?.origin || 'local-webui');
        const origin: ToolOrigin = originRaw === 'owner-direct' || originRaw === 'group' ? originRaw : 'local-webui';
        const cfg = configStore.getInternalConfig().llm;
        const runtime = makeRuntime();
        const outcome = await runtime.startRun({
          origin,
          channel: origin === 'local-webui' ? 'local-webui' : 'dingtalk',
          conversationId: String(body?.conversationId || `webui_${origin}`),
          sender: {
            id: origin === 'group' ? 'group_member' : 'owner_local',
            displayName: origin === 'group' ? '群友(模拟)' : '主人',
            role: origin === 'group' ? 'member' : 'owner',
          },
          system: cfg.systemPrompt,
          user: text,
          approverId: 'owner_local',
        });
        sendJson(res, 200, {
          ok: true,
          ...outcome,
          steps: store.listSteps(outcome.runId),
        });
        return;
      }

      // 5. 审批单查询与决定（断点恢复）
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

      // 6. 回收站浏览、冲突安全回滚与彻底清理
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

      // 7. 文件快照列表与一键撤销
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

      // 8. Trace 运行列表与详情回放
      if (pathname === '/api/runs' && method === 'GET') {
        sendJson(res, 200, { ok: true, runs: store.listRuns(60) });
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
      sendJson(res, 400, { ok: false, error: String(err?.message || err || '请求处理失败') });
    }
  });
}
