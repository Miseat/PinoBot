/**
 * 飞书 WebSocket 长连接免公网适配器（次发渠道）。
 *
 * 与钉钉共享同一份 ChannelAdapter 契约，零修改核心内核即可接入。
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

export interface FeishuAdapterConfig {
  appId: string;
  appSecret: string;
  ownerOpenIds?: string[];
  apiBaseUrl?: string;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  wsFactory?: WebSocketFactory;
  fetchFn?: FetchLike;
  now?: () => number;
}

export class FeishuWsAdapter implements ChannelAdapter {
  readonly channel = 'feishu' as const;
  readonly capabilities: ChannelCapabilities = {
    supportsQuote: true,
    supportsMention: true,
    supportsReaction: true,
    supportsInteractiveCard: true,
    supportsFileUpload: false,
    supportsStreamingEdit: true,
    maxTextLength: 4000,
  };

  private readonly cfg: Required<Pick<FeishuAdapterConfig, 'appId' | 'appSecret' | 'apiBaseUrl' | 'reconnectBaseMs' | 'reconnectMaxMs'>> & FeishuAdapterConfig;
  private readonly wsFactory: WebSocketFactory;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly ownerSet: Set<string>;

  private ws: WebSocketLike | null = null;
  private onEvent: ((event: CanonicalEvent) => void) | null = null;
  private stopped = true;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private tenantToken = '';
  private tenantTokenExpiresAt = 0;
  private status: 'disconnected' | 'connecting' | 'connected' | 'error' = 'disconnected';
  private lastError = '';

  constructor(config: FeishuAdapterConfig) {
    this.cfg = {
      ...config,
      apiBaseUrl: (config.apiBaseUrl || 'https://open.feishu.cn').replace(/\/+$/, ''),
      reconnectBaseMs: Math.max(200, config.reconnectBaseMs ?? 2000),
      reconnectMaxMs: Math.max(1000, config.reconnectMaxMs ?? 30_000),
    };
    this.wsFactory = config.wsFactory || defaultWsFactory;
    this.fetchFn = config.fetchFn || defaultFetch;
    this.now = config.now || (() => Date.now());
    this.ownerSet = new Set((config.ownerOpenIds || []).map((s) => String(s).trim()).filter(Boolean));
  }

  getStatus(): { status: string; lastError: string } {
    return { status: this.status, lastError: this.lastError };
  }

  async start(onEvent: (event: CanonicalEvent) => void): Promise<void> {
    if (!this.cfg.appId || !this.cfg.appSecret) {
      throw new Error('飞书 WS 启动失败：缺少 appId 或 appSecret');
    }
    this.onEvent = onEvent;
    this.stopped = false;
    this.reconnectAttempt = 0;
    await this.connectOnce();
  }

  private async connectOnce(): Promise<void> {
    if (this.stopped) return;
    this.status = 'connecting';
    const res = await this.fetchFn(`${this.cfg.apiBaseUrl}/callback/ws/endpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ AppID: this.cfg.appId, AppSecret: this.cfg.appSecret }),
    });
    if (!res.ok) {
      this.status = 'error';
      this.lastError = `获取飞书 WS endpoint 失败: HTTP ${res.status}`;
      this.onEvent?.({ type: 'lifecycle', channel: 'feishu', status: 'error', detail: this.lastError });
      throw new Error(this.lastError);
    }
    const body = await res.json();
    const wsUrl = String(body?.data?.URL || body?.data?.url || '');
    if (!wsUrl) throw new Error('飞书 WS endpoint 响应缺少 URL');

    const ws = this.wsFactory(wsUrl);
    this.ws = ws;
    ws.addEventListener('open', () => {
      this.status = 'connected';
      this.lastError = '';
      this.reconnectAttempt = 0;
      this.onEvent?.({ type: 'lifecycle', channel: 'feishu', status: 'connected' });
    });
    ws.addEventListener('message', (event: any) => {
      const raw = typeof event?.data === 'string' ? event.data : String(event?.data ?? '');
      this.handleEventPayload(raw);
    });
    ws.addEventListener('error', (err: any) => {
      this.lastError = String(err?.message || 'websocket-error');
      this.status = 'error';
      this.onEvent?.({ type: 'lifecycle', channel: 'feishu', status: 'error', detail: this.lastError });
    });
    ws.addEventListener('close', () => {
      this.ws = null;
      this.status = 'disconnected';
      this.onEvent?.({ type: 'lifecycle', channel: 'feishu', status: 'disconnected' });
      if (!this.stopped) this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(this.cfg.reconnectMaxMs, this.cfg.reconnectBaseMs * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        void this.connectOnce().catch(() => {
          if (!this.stopped) this.scheduleReconnect();
        });
      }
    }, delay);
    if (this.reconnectTimer.unref) this.reconnectTimer.unref();
  }

  private handleEventPayload(raw: string): void {
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    const eventType = String(data?.header?.event_type || data?.event_type || '');
    const event = data?.event || data;

    if (eventType === 'im.message.receive_v1') {
      const msg = this.parseMessageEvent(event);
      if (msg) this.onEvent?.({ type: 'message', message: msg });
      return;
    }

    if (eventType === 'card.action.trigger') {
      const action = this.parseCardActionEvent(event);
      if (action) this.onEvent?.({ type: 'card_action', action });
    }
  }

  private parseMessageEvent(event: any): CanonicalMessage | null {
    const message = event?.message;
    const sender = event?.sender;
    const chatId = String(message?.chat_id || '').trim();
    const messageId = String(message?.message_id || '').trim();
    const openId = String(sender?.sender_id?.open_id || sender?.open_id || '').trim();
    if (!chatId || !messageId || !openId) return null;

    let text = '';
    try {
      const content = typeof message?.content === 'string' ? JSON.parse(message.content) : message?.content;
      text = String(content?.text || '').trim();
    } catch {
      text = String(message?.content || '').trim();
    }
    // 清理飞书 @_user_1 占位符
    text = text.replace(/@_user_\d+\s*/g, '').trim();

    const conversationKind: ConversationKind = message?.chat_type === 'group' ? 'group' : 'direct';
    const mentions = Array.isArray(message?.mentions) ? message.mentions : [];
    const mentionedUserIds = mentions.map((m: any) => String(m?.id?.open_id || m?.key || '')).filter(Boolean);

    return {
      channel: 'feishu',
      conversationId: chatId,
      conversationKind,
      messageId,
      sender: {
        id: openId,
        displayName: String(sender?.name || openId),
        role: this.ownerSet.has(openId) ? 'owner' : 'member',
        isBot: sender?.sender_type === 'app',
      },
      text,
      attachments: [],
      mentionsBot: conversationKind === 'direct' || mentions.length > 0,
      mentionedUserIds,
      timestamp: Number(message?.create_time || this.now()),
      raw: event,
    };
  }

  private parseCardActionEvent(event: any): CardActionEvent | null {
    const value = event?.action?.value || {};
    const ticketId = String(value?.ticketId || '').trim();
    const decision = value?.decision === 'rejected' ? 'rejected' : (value?.decision === 'approved' ? 'approved' : '');
    const actorId = String(event?.operator?.open_id || event?.open_id || '').trim();
    if (!ticketId || !decision || !actorId) return null;
    return {
      channel: 'feishu',
      ticketId,
      decision,
      actorId,
      conversationId: String(event?.context?.open_chat_id || event?.open_chat_id || ''),
      channelMessageId: event?.context?.open_message_id ? String(event.context.open_message_id) : undefined,
      timestamp: this.now(),
    };
  }

  private async getTenantToken(): Promise<string> {
    if (this.tenantToken && this.now() < this.tenantTokenExpiresAt - 60_000) {
      return this.tenantToken;
    }
    const res = await this.fetchFn(`${this.cfg.apiBaseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: this.cfg.appId, app_secret: this.cfg.appSecret }),
    });
    if (!res.ok) throw new Error(`获取飞书 tenant_access_token 失败: HTTP ${res.status}`);
    const data = await res.json();
    const token = String(data?.tenant_access_token || '');
    if (!token) throw new Error('飞书 tenant_access_token 为空');
    const expireSec = Math.max(60, Number(data?.expire || 7200));
    this.tenantToken = token;
    this.tenantTokenExpiresAt = this.now() + expireSec * 1000;
    return token;
  }

  async sendMessage(req: ReplyDeliveryRequest): Promise<ReplyDeliveryResult> {
    const token = await this.getTenantToken();
    const content = JSON.stringify({ text: String(req.text || '').slice(0, this.capabilities.maxTextLength) });
    const isReply = Boolean(req.quoteMessageId && !req.noQuote);
    const url = isReply
      ? `${this.cfg.apiBaseUrl}/open-apis/im/v1/messages/${encodeURIComponent(req.quoteMessageId!)}/reply`
      : `${this.cfg.apiBaseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`;
    const body = isReply
      ? { msg_type: 'text', content }
      : { receive_id: req.conversationId, msg_type: 'text', content };

    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      return { ok: false, error: `飞书发送消息失败: HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: true, messageId: String(data?.data?.message_id || `fs_${this.now()}`) };
  }

  async sendApprovalCard(
    conversationId: string,
    payload: ApprovalCardPayload,
  ): Promise<{ ok: boolean; channelMessageId?: string; error?: string }> {
    const token = await this.getTenantToken();
    const card = {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: `审批请求：${payload.title}` },
        template: 'orange',
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: `**风险等级**：${payload.riskLevel}\n${payload.summary}${payload.diffPreview ? `\n\`\`\`\n${payload.diffPreview.slice(0, 600)}\n\`\`\`` : ''}`,
          },
        },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '批准执行' },
              type: 'primary',
              value: { ticketId: payload.ticketId, decision: 'approved' },
            },
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '拒绝' },
              type: 'danger',
              value: { ticketId: payload.ticketId, decision: 'rejected' },
            },
          ],
        },
      ],
    };

    const res = await this.fetchFn(`${this.cfg.apiBaseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        receive_id: conversationId,
        msg_type: 'interactive',
        content: JSON.stringify(card),
      }),
    });
    if (!res.ok) return { ok: false, error: `飞书审批卡片发送失败: HTTP ${res.status}` };
    const data = await res.json().catch(() => ({}));
    return { ok: true, channelMessageId: String(data?.data?.message_id || '') || undefined };
  }

  async updateApprovalCard(
    channelMessageId: string,
    state: 'approved' | 'rejected' | 'expired' | 'conflict',
    note?: string,
  ): Promise<void> {
    if (!channelMessageId) return;
    try {
      const token = await this.getTenantToken();
      const labelMap: Record<typeof state, string> = {
        approved: '已批准执行',
        rejected: '已拒绝',
        expired: '已过期',
        conflict: '文件冲突已中止',
      };
      const updated = {
        header: {
          title: { tag: 'plain_text', content: `审批结果：${labelMap[state]}` },
          template: state === 'approved' ? 'green' : (state === 'conflict' ? 'red' : 'grey'),
        },
        elements: [{ tag: 'div', text: { tag: 'lark_md', content: String(note || labelMap[state]).slice(0, 400) } }],
      };
      await this.fetchFn(`${this.cfg.apiBaseUrl}/open-apis/im/v1/messages/${encodeURIComponent(channelMessageId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ content: JSON.stringify(updated) }),
      });
    } catch {
      // 更新卡片失败不影响主状态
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
