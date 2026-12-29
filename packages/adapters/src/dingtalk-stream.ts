/**
 * 钉钉 Stream 模式免公网适配器（首发渠道）。
 *
 * 特性：
 * - 零公网 IP / 域名 / 内网穿透：通过 /v1.0/gateway/connections/open 建立 WebSocket 长连接；
 * - 收到 SYSTEM ping 与 CALLBACK 帧立即回 200 OK ACK，防止钉钉超时重推；
 * - sessionWebhook 过期/失效时自动切换钉钉 OpenAPI 主动发消息接口，并标记 usedFallbackApi: true；
 * - 支持互动审批卡片（有 cardTemplateId 走 createAndDeliver，无模板回退为免模板 actionCard + 快捷指令）。
 */

import type {
  ApprovalCardPayload,
  CanonicalEvent,
  CanonicalMessage,
  CardActionEvent,
  ChannelAdapter,
  ChannelCapabilities,
  ConversationKind,
  ReplyDeliveryRequest,
  ReplyDeliveryResult,
} from '@pinobot/core';
import { defaultFetch, defaultWsFactory, type FetchLike, type WebSocketFactory, type WebSocketLike } from './ws-types';

export interface DingTalkAdapterConfig {
  clientId: string;
  clientSecret: string;
  robotCode?: string;
  ownerUserIds?: string[];
  /** 可选：钉钉开放平台互动卡片模板 ID；不填则自动回退免模板 actionCard */
  cardTemplateId?: string;
  /** 可选自定义 API 基址（用于测试或私有化部署） */
  apiBaseUrl?: string;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  wsFactory?: WebSocketFactory;
  fetchFn?: FetchLike;
  now?: () => number;
}

interface DingTalkSessionCache {
  sessionWebhook?: string;
  sessionWebhookExpiredTime?: number;
  senderStaffId?: string;
  conversationKind: ConversationKind;
}

interface DingTalkCardRecord {
  outTrackId: string;
  conversationId: string;
  payload: ApprovalCardPayload;
}

const STREAM_SUBSCRIPTIONS = [
  { type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' },
  { type: 'CALLBACK', topic: '/v1.0/card/instances/callback' },
];

export class DingTalkStreamAdapter implements ChannelAdapter {
  readonly channel = 'dingtalk' as const;
  readonly capabilities: ChannelCapabilities = {
    supportsQuote: false,
    supportsMention: true,
    supportsReaction: false,
    supportsInteractiveCard: true,
    supportsFileUpload: false,
    supportsStreamingEdit: true,
    maxTextLength: 4000,
  };

  private readonly cfg: Required<Pick<DingTalkAdapterConfig, 'clientId' | 'clientSecret' | 'apiBaseUrl' | 'reconnectBaseMs' | 'reconnectMaxMs'>> & DingTalkAdapterConfig;
  private readonly wsFactory: WebSocketFactory;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly ownerSet: Set<string>;

  private ws: WebSocketLike | null = null;
  private onEvent: ((event: CanonicalEvent) => void) | null = null;
  private stopped = true;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private accessToken = '';
  private accessTokenExpiresAt = 0;
  private status: 'disconnected' | 'connecting' | 'connected' | 'error' = 'disconnected';
  private lastError = '';

  private readonly sessionCache = new Map<string, DingTalkSessionCache>();
  private readonly cardRecords = new Map<string, DingTalkCardRecord>();

  constructor(config: DingTalkAdapterConfig) {
    this.cfg = {
      ...config,
      apiBaseUrl: (config.apiBaseUrl || 'https://api.dingtalk.com').replace(/\/+$/, ''),
      reconnectBaseMs: Math.max(200, config.reconnectBaseMs ?? 2000),
      reconnectMaxMs: Math.max(1000, config.reconnectMaxMs ?? 30_000),
    };
    this.wsFactory = config.wsFactory || defaultWsFactory;
    this.fetchFn = config.fetchFn || defaultFetch;
    this.now = config.now || (() => Date.now());
    this.ownerSet = new Set((config.ownerUserIds || []).map((s) => String(s).trim()).filter(Boolean));
  }

  getStatus(): { status: string; lastError: string; cachedSessions: number } {
    return {
      status: this.status,
      lastError: this.lastError,
      cachedSessions: this.sessionCache.size,
    };
  }

  /** 允许外部（如测试或恢复后重启）预置或查询会话上下文 */
  setSessionContext(conversationId: string, ctx: DingTalkSessionCache): void {
    this.sessionCache.set(conversationId, ctx);
  }

  async start(onEvent: (event: CanonicalEvent) => void): Promise<void> {
    if (!this.cfg.clientId || !this.cfg.clientSecret) {
      throw new Error('钉钉 Stream 启动失败：缺少 clientId 或 clientSecret');
    }
    this.onEvent = onEvent;
    this.stopped = false;
    this.reconnectAttempt = 0;
    await this.connectOnce();
  }

  private async connectOnce(): Promise<void> {
    if (this.stopped) return;
    this.status = 'connecting';
    const openUrl = `${this.cfg.apiBaseUrl}/v1.0/gateway/connections/open`;
    const res = await this.fetchFn(openUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: this.cfg.clientId,
        clientSecret: this.cfg.clientSecret,
        subscriptions: STREAM_SUBSCRIPTIONS,
        ua: 'pinobot-stream/0.2.0',
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      this.status = 'error';
      this.lastError = `gateway open 失败: HTTP ${res.status} ${txt.slice(0, 120)}`;
      this.onEvent?.({ type: 'lifecycle', channel: 'dingtalk', status: 'error', detail: this.lastError });
      throw new Error(this.lastError);
    }
    const data = await res.json();
    const endpoint = String(data?.endpoint || '');
    const ticket = String(data?.ticket || '');
    if (!endpoint || !ticket) {
      throw new Error('钉钉 gateway 响应缺少 endpoint 或 ticket');
    }
    const sep = endpoint.includes('?') ? '&' : '?';
    const wsUrl = `${endpoint}${sep}ticket=${encodeURIComponent(ticket)}`;
    const ws = this.wsFactory(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.status = 'connected';
      this.lastError = '';
      this.reconnectAttempt = 0;
      this.onEvent?.({ type: 'lifecycle', channel: 'dingtalk', status: 'connected' });
    });

    ws.addEventListener('message', (event: any) => {
      const raw = typeof event?.data === 'string' ? event.data : String(event?.data ?? '');
      this.handleFrame(raw);
    });

    ws.addEventListener('error', (err: any) => {
      this.lastError = String(err?.message || 'websocket-error');
      this.status = 'error';
      this.onEvent?.({ type: 'lifecycle', channel: 'dingtalk', status: 'error', detail: this.lastError });
    });

    ws.addEventListener('close', () => {
      this.ws = null;
      this.status = 'disconnected';
      this.onEvent?.({ type: 'lifecycle', channel: 'dingtalk', status: 'disconnected' });
      if (!this.stopped) this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(this.cfg.reconnectMaxMs, this.cfg.reconnectBaseMs * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) return;
      void this.connectOnce().catch(() => {
        if (!this.stopped) this.scheduleReconnect();
      });
    }, delay);
    if (this.reconnectTimer.unref) this.reconnectTimer.unref();
  }

  private sendAck(messageId: string | undefined, data: Record<string, unknown> = { response: null }): void {
    if (!this.ws || !messageId) return;
    this.ws.send(JSON.stringify({
      code: 200,
      headers: {
        contentType: 'application/json',
        messageId,
      },
      message: 'OK',
      data: JSON.stringify(data),
    }));
  }

  private handleFrame(raw: string): void {
    let frame: any;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    const type = String(frame?.type || '');
    const headers = frame?.headers || {};
    const topic = String(headers.topic || '');
    const messageId = headers.messageId ? String(headers.messageId) : undefined;

    if (type === 'SYSTEM') {
      if (topic === 'ping') {
        this.sendAck(messageId, typeof frame?.data === 'string' ? JSON.parse(frame.data || '{}') : (frame?.data || {}));
      } else if (topic === 'disconnect') {
        this.ws?.close(1000, 'server-requested-disconnect');
      }
      return;
    }

    if (type !== 'CALLBACK') return;

    // 立即 ACK 防止钉钉服务器重推
    this.sendAck(messageId);

    let payload: any = {};
    try {
      payload = typeof frame?.data === 'string' ? JSON.parse(frame.data) : (frame?.data || {});
    } catch {
      return;
    }

    if (topic === '/v1.0/im/bot/messages/get') {
      const msg = this.parseIncomingMessage(payload);
      if (msg) this.onEvent?.({ type: 'message', message: msg });
      return;
    }

    if (topic === '/v1.0/card/instances/callback') {
      const action = this.parseCardAction(payload);
      if (action) this.onEvent?.({ type: 'card_action', action });
    }
  }

  private parseIncomingMessage(payload: any): CanonicalMessage | null {
    const conversationId = String(payload?.conversationId || '').trim();
    const msgId = String(payload?.msgId || payload?.id || '').trim();
    const senderId = String(payload?.senderStaffId || payload?.senderId || '').trim();
    if (!conversationId || !msgId || !senderId) return null;

    const conversationKind: ConversationKind = String(payload?.conversationType) === '2' ? 'group' : 'direct';
    const text = String(payload?.text?.content ?? payload?.content ?? '').trim();
    const mentionedUserIds = Array.isArray(payload?.atUsers)
      ? payload.atUsers.map((u: any) => String(u?.staffId || u?.dingtalkId || '')).filter(Boolean)
      : [];

    this.sessionCache.set(conversationId, {
      sessionWebhook: payload?.sessionWebhook ? String(payload.sessionWebhook) : undefined,
      sessionWebhookExpiredTime: Number(payload?.sessionWebhookExpiredTime || 0) || undefined,
      senderStaffId: payload?.senderStaffId ? String(payload.senderStaffId) : senderId,
      conversationKind,
    });

    const isOwner = this.ownerSet.has(senderId)
      || (payload?.senderId && this.ownerSet.has(String(payload.senderId)));

    return {
      channel: 'dingtalk',
      conversationId,
      conversationKind,
      messageId: msgId,
      sender: {
        id: senderId,
        displayName: String(payload?.senderNick || senderId),
        role: isOwner ? 'owner' : 'member',
        isBot: false,
      },
      text,
      attachments: [],
      mentionsBot: Boolean(payload?.isInAtList || conversationKind === 'direct'),
      mentionedUserIds,
      timestamp: Number(payload?.createAt || this.now()),
      raw: payload,
    };
  }

  private parseCardAction(payload: any): CardActionEvent | null {
    let actionData: any = {};
    try {
      const content = typeof payload?.content === 'string' ? JSON.parse(payload.content) : (payload?.content || payload);
      actionData = content?.cardPrivateData?.params || content?.params || content || {};
    } catch {
      actionData = payload || {};
    }
    const ticketId = String(actionData?.ticketId || '').trim();
    const decision = actionData?.decision === 'rejected' ? 'rejected' : (actionData?.decision === 'approved' ? 'approved' : '');
    const actorId = String(payload?.userId || payload?.operatorId || actionData?.actorId || '').trim();
    if (!ticketId || !decision || !actorId) return null;
    const outTrackId = String(payload?.outTrackId || '').trim();
    const recorded = outTrackId ? this.cardRecords.get(outTrackId) : undefined;
    return {
      channel: 'dingtalk',
      ticketId,
      decision,
      actorId,
      conversationId: String(payload?.conversationId || recorded?.conversationId || ''),
      channelMessageId: outTrackId || undefined,
      timestamp: this.now(),
    };
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && this.now() < this.accessTokenExpiresAt - 60_000) {
      return this.accessToken;
    }
    const res = await this.fetchFn(`${this.cfg.apiBaseUrl}/v1.0/oauth2/accessToken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appKey: this.cfg.clientId,
        appSecret: this.cfg.clientSecret,
      }),
    });
    if (!res.ok) {
      throw new Error(`获取钉钉 accessToken 失败: HTTP ${res.status}`);
    }
    const data = await res.json();
    const token = String(data?.accessToken || '');
    if (!token) throw new Error('钉钉 accessToken 响应为空');
    const expireInSec = Math.max(60, Number(data?.expireIn || 7200));
    this.accessToken = token;
    this.accessTokenExpiresAt = this.now() + expireInSec * 1000;
    return token;
  }

  private async sendViaOpenApi(
    conversationId: string,
    msgKey: string,
    msgParam: Record<string, unknown>,
  ): Promise<ReplyDeliveryResult> {
    const cached = this.sessionCache.get(conversationId);
    const token = await this.getAccessToken();
    const robotCode = this.cfg.robotCode || this.cfg.clientId;
    const isGroup = cached ? cached.conversationKind === 'group' : conversationId.startsWith('group:');
    const endpoint = isGroup
      ? `${this.cfg.apiBaseUrl}/v1.0/robot/groupMessages/send`
      : `${this.cfg.apiBaseUrl}/v1.0/robot/oToMessages/batchSend`;
    const body = isGroup
      ? {
          robotCode,
          openConversationId: conversationId,
          msgKey,
          msgParam: JSON.stringify(msgParam),
        }
      : {
          robotCode,
          userIds: [cached?.senderStaffId || conversationId],
          msgKey,
          msgParam: JSON.stringify(msgParam),
        };

    const res = await this.fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-acs-dingtalk-access-token': token,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, usedFallbackApi: true, error: `OpenAPI 发送失败 HTTP ${res.status}: ${txt.slice(0, 120)}` };
    }
    const data = await res.json().catch(() => ({}));
    return {
      ok: true,
      messageId: String(data?.processQueryKey || `dt_api_${this.now()}`),
      usedFallbackApi: true,
    };
  }

  async sendMessage(req: ReplyDeliveryRequest): Promise<ReplyDeliveryResult> {
    const text = String(req.text || '').slice(0, this.capabilities.maxTextLength);
    const cached = this.sessionCache.get(req.conversationId);
    const hasValidWebhook = Boolean(
      cached?.sessionWebhook
      && (!cached.sessionWebhookExpiredTime || this.now() < cached.sessionWebhookExpiredTime - 10_000),
    );

    if (hasValidWebhook && cached?.sessionWebhook) {
      try {
        const res = await this.fetchFn(cached.sessionWebhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'text',
            text: { content: text },
            ...(req.mentionUserIds?.length ? { at: { atUserIds: req.mentionUserIds } } : {}),
          }),
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (!data?.errcode || data.errcode === 0) {
            return { ok: true, messageId: `dt_wh_${this.now()}`, usedFallbackApi: false };
          }
          // Webhook 返回业务过期错误码时自动回退 OpenAPI
        }
      } catch {
        // 网络抖动或 Webhook 失效，回退至 OpenAPI
      }
    }

    return this.sendViaOpenApi(req.conversationId, 'sampleText', { content: text });
  }

  async sendApprovalCard(
    conversationId: string,
    payload: ApprovalCardPayload,
  ): Promise<{ ok: boolean; channelMessageId?: string; error?: string }> {
    const outTrackId = `card_${payload.ticketId}`;
    this.cardRecords.set(outTrackId, { outTrackId, conversationId, payload });

    const bodyLines = [
      `风险等级：${payload.riskLevel}`,
      payload.summary,
      ...(payload.diffPreview ? ['```diff', payload.diffPreview.slice(0, 600), '```'] : []),
      `快捷审批指令：/approve ${payload.ticketId} 或 /reject ${payload.ticketId}`,
    ].join('\n');

    if (this.cfg.cardTemplateId) {
      try {
        const token = await this.getAccessToken();
        const cached = this.sessionCache.get(conversationId);
        const isGroup = cached ? cached.conversationKind === 'group' : conversationId.startsWith('group:');
        const res = await this.fetchFn(`${this.cfg.apiBaseUrl}/v1.0/card/instances/createAndDeliver`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-acs-dingtalk-access-token': token,
          },
          body: JSON.stringify({
            cardTemplateId: this.cfg.cardTemplateId,
            outTrackId,
            openSpaceId: isGroup
              ? `dtv1.card//IM_GROUP.${conversationId}`
              : `dtv1.card//IM_ROBOT.${cached?.senderStaffId || conversationId}`,
            cardData: {
              cardParamMap: {
                title: payload.title,
                summary: bodyLines,
                ticketId: payload.ticketId,
                status: 'pending',
              },
            },
            callbackType: 'STREAM',
          }),
        });
        if (res.ok) {
          return { ok: true, channelMessageId: outTrackId };
        }
      } catch {
        // 降级为免模板 actionCard
      }
    }

    // 免模板 ActionCard 回退：个人测试团队零门槛开箱即用
    const sent = await this.sendViaOpenApi(conversationId, 'sampleActionCard2', {
      title: `审批请求：${payload.title}`,
      text: bodyLines,
      actionTitle1: '批准执行',
      actionURL1: `dingtalk://pinobot/approve?ticketId=${encodeURIComponent(payload.ticketId)}`,
      actionTitle2: '拒绝',
      actionURL2: `dingtalk://pinobot/reject?ticketId=${encodeURIComponent(payload.ticketId)}`,
    });
    return {
      ok: sent.ok,
      channelMessageId: sent.ok ? outTrackId : undefined,
      error: sent.error,
    };
  }

  async updateApprovalCard(
    channelMessageId: string,
    state: 'approved' | 'rejected' | 'expired' | 'conflict',
    note?: string,
  ): Promise<void> {
    const rec = this.cardRecords.get(channelMessageId);
    if (!rec || !this.cfg.cardTemplateId) return;
    try {
      const token = await this.getAccessToken();
      await this.fetchFn(`${this.cfg.apiBaseUrl}/v1.0/card/instances`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-acs-dingtalk-access-token': token,
        },
        body: JSON.stringify({
          outTrackId: channelMessageId,
          cardData: {
            cardParamMap: {
              title: rec.payload.title,
              status: state,
              note: String(note || '').slice(0, 300),
            },
          },
        }),
      });
    } catch {
      // 更新卡片失败不影响主流程状态
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, 'shutdown');
      this.ws = null;
    }
    this.status = 'disconnected';
  }
}
