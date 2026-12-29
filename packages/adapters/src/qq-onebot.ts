/**
 * QQ OneBot v11 协议桥接适配器（正向 WebSocket，对接 NapCat / Lagrange 等自托管协议端）。
 *
 * 特点：
 * - 零外部运行时依赖（基于 Node 24 原生 globalThis.WebSocket）；
 * - 兼容 OneBot v11 数组消息段与 CQ 码字符串双格式解析；
 * - 支持群白名单、@机器人判定、引用消息提取、表情包标记（isSticker: true）；
 * - QQ 无原生互动审批卡片，高危操作自动降级为文本 /approve <ticketId> 与 /reject <ticketId> 指令。
 */

import * as fs from 'node:fs';
import type {
  ApprovalCardPayload,
  CanonicalAttachment,
  CanonicalEvent,
  CanonicalMessage,
  ChannelAdapter,
  ChannelCapabilities,
  ConversationKind,
  ReplyDeliveryRequest,
  ReplyDeliveryResult,
} from '@pinobot/core';
import { defaultWsFactory, type WebSocketFactory, type WebSocketLike } from './ws-types';

export interface QqOneBotAdapterConfig {
  wsUrl: string;
  accessToken?: string;
  selfId?: string;
  ownerUserIds?: string[];
  groupWhitelist?: string[];
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** 等待 OneBot echo 回执的超时时间（毫秒，默认 2500；设为 0 则发完即返） */
  actionAckTimeoutMs?: number;
  wsFactory?: WebSocketFactory;
  now?: () => number;
}

interface OneBotSegment {
  type: string;
  data?: Record<string, any>;
}

const CQ_TAG_RE = /\[CQ:([a-zA-Z0-9_.-]+)(?:,([^\]]*))?\]/g;

function unescapeCq(value: string): string {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#44;/g, ',');
}

function parseCqStringToSegments(raw: string): OneBotSegment[] {
  const segs: OneBotSegment[] = [];
  let lastIndex = 0;
  CQ_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CQ_TAG_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segs.push({ type: 'text', data: { text: unescapeCq(raw.slice(lastIndex, match.index)) } });
    }
    const segType = match[1];
    const data: Record<string, string> = {};
    if (match[2]) {
      for (const pair of match[2].split(',')) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx > 0) {
          const k = pair.slice(0, eqIdx).trim();
          const v = unescapeCq(pair.slice(eqIdx + 1));
          data[k] = v;
        }
      }
    }
    segs.push({ type: segType, data });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    segs.push({ type: 'text', data: { text: unescapeCq(raw.slice(lastIndex)) } });
  }
  return segs;
}

function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.searchParams.has('access_token')) {
      u.searchParams.set('access_token', '****');
    }
    return u.toString();
  } catch {
    return rawUrl.replace(/access_token=[^&]+/gi, 'access_token=****');
  }
}

export class QqOneBotAdapter implements ChannelAdapter {
  readonly channel = 'qq-onebot' as const;
  readonly capabilities: ChannelCapabilities = {
    supportsQuote: true,
    supportsMention: true,
    supportsReaction: false,
    supportsInteractiveCard: false,
    supportsFileUpload: false,
    supportsStreamingEdit: false,
    supportsModeration: true,
    supportsImageSend: true,
    maxTextLength: 4500,
  };

  private readonly cfg: Required<Pick<QqOneBotAdapterConfig, 'wsUrl' | 'reconnectBaseMs' | 'reconnectMaxMs'>> & QqOneBotAdapterConfig;
  private readonly wsFactory: WebSocketFactory;
  private readonly now: () => number;
  private readonly ownerSet: Set<string>;
  private readonly groupWhitelistSet: Set<string>;
  private readonly actionAckTimeoutMs: number;
  private readonly pendingEchos = new Map<string, { resolve: (payload: any) => void; timer: ReturnType<typeof setTimeout> }>();

  private ws: WebSocketLike | null = null;
  private onEvent: ((event: CanonicalEvent) => void) | null = null;
  private stopped = true;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private echoSeq = 0;
  private selfId: string;
  private status: 'disconnected' | 'connecting' | 'connected' | 'error' = 'disconnected';
  private lastError = '';

  constructor(config: QqOneBotAdapterConfig) {
    this.cfg = {
      ...config,
      wsUrl: String(config.wsUrl || '').trim(),
      reconnectBaseMs: Math.max(200, config.reconnectBaseMs ?? 2000),
      reconnectMaxMs: Math.max(1000, config.reconnectMaxMs ?? 30_000),
    };
    this.wsFactory = config.wsFactory || defaultWsFactory;
    this.now = config.now || (() => Date.now());
    this.ownerSet = new Set((config.ownerUserIds || []).map((s) => String(s).trim()).filter(Boolean));
    this.groupWhitelistSet = new Set((config.groupWhitelist || []).map((s) => String(s).trim()).filter(Boolean));
    this.actionAckTimeoutMs = Math.max(0, config.actionAckTimeoutMs ?? 2500);
    this.selfId = String(config.selfId || '').trim();
  }

  getStatus(): { status: string; lastError: string } {
    return { status: this.status, lastError: this.lastError };
  }

  private buildConnectUrl(): string {
    const raw = this.cfg.wsUrl;
    const token = String(this.cfg.accessToken || '').trim();
    if (!token) return raw;
    try {
      const u = new URL(raw);
      u.searchParams.set('access_token', token);
      return u.toString();
    } catch {
      const sep = raw.includes('?') ? '&' : '?';
      return `${raw}${sep}access_token=${encodeURIComponent(token)}`;
    }
  }

  async start(onEvent: (event: CanonicalEvent) => void): Promise<void> {
    if (!this.cfg.wsUrl) {
      throw new Error('QQ OneBot 启动失败：缺少 wsUrl（如 ws://127.0.0.1:3001）');
    }
    this.onEvent = onEvent;
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.connectOnce();
  }

  private connectOnce(): void {
    if (this.stopped) return;
    this.status = 'connecting';
    const targetUrl = this.buildConnectUrl();
    let ws: WebSocketLike;
    try {
      ws = this.wsFactory(targetUrl);
    } catch (err: any) {
      this.status = 'error';
      this.lastError = `连接失败 (${sanitizeUrlForLog(targetUrl)}): ${String(err?.message || err)}`;
      this.onEvent?.({ type: 'lifecycle', channel: 'qq-onebot', status: 'error', detail: this.lastError });
      this.scheduleReconnect();
      return;
    }

    this.ws = ws;
    ws.addEventListener('open', () => {
      this.status = 'connected';
      this.lastError = '';
      this.reconnectAttempt = 0;
      this.onEvent?.({ type: 'lifecycle', channel: 'qq-onebot', status: 'connected' });
    });
    ws.addEventListener('message', (event: any) => {
      const raw = typeof event?.data === 'string' ? event.data : String(event?.data ?? '');
      this.handleRawPayload(raw);
    });
    ws.addEventListener('error', (err: any) => {
      const msg = String(err?.message || 'websocket-error').replace(/access_token=[^&\s]+/gi, 'access_token=****');
      this.lastError = msg;
      this.status = 'error';
      this.onEvent?.({ type: 'lifecycle', channel: 'qq-onebot', status: 'error', detail: this.lastError });
    });
    ws.addEventListener('close', () => {
      if (this.ws === ws) this.ws = null;
      this.clearPendingEchos('ws-closed');
      if (this.stopped) {
        this.status = 'disconnected';
        this.onEvent?.({ type: 'lifecycle', channel: 'qq-onebot', status: 'disconnected' });
        return;
      }
      this.status = 'disconnected';
      this.onEvent?.({ type: 'lifecycle', channel: 'qq-onebot', status: 'disconnected', detail: 'reconnecting' });
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(this.cfg.reconnectMaxMs, this.cfg.reconnectBaseMs * Math.pow(1.6, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectOnce();
    }, Math.round(delay));
  }

  private handleRawPayload(raw: string): void {
    let payload: any;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    if (!payload || typeof payload !== 'object') return;
    // 忽略心跳与生命周期 meta_event，以及分发 action echo 响应
    if (payload.post_type === 'meta_event') {
      if (payload.self_id && !this.selfId) this.selfId = String(payload.self_id);
      return;
    }
    if (payload.echo && !payload.post_type) {
      if (payload.self_id && !this.selfId) this.selfId = String(payload.self_id);
      const echoKey = String(payload.echo);
      const pending = this.pendingEchos.get(echoKey);
      if (pending) {
        this.pendingEchos.delete(echoKey);
        clearTimeout(pending.timer);
        pending.resolve(payload);
      }
      return;
    }
    if (payload.post_type !== 'message') return;

    const eventSelfId = payload.self_id != null ? String(payload.self_id) : '';
    if (eventSelfId && !this.selfId) this.selfId = eventSelfId;
    const activeSelfId = this.selfId || eventSelfId;

    const senderId = String(payload.user_id ?? payload.sender?.user_id ?? '').trim();
    if (!senderId) return;
    if (activeSelfId && senderId === activeSelfId) return;

    const msgType = String(payload.message_type || '').trim().toLowerCase();
    const subType = String(payload.sub_type || '').trim().toLowerCase();
    const isPrivate = msgType === 'private'
      || subType === 'friend'
      || payload.temp_source != null
      || (msgType !== 'group' && subType === 'group');
    const isGroup = !isPrivate && msgType === 'group';
    const groupId = payload.group_id != null ? String(payload.group_id).trim() : '';
    if (isGroup) {
      if (!groupId) return;
      if (this.groupWhitelistSet.size > 0 && !this.groupWhitelistSet.has(groupId)) return;
    }

    const conversationKind: ConversationKind = isGroup ? 'group' : 'direct';
    const conversationId = isGroup ? `group:${groupId}` : `private:${senderId}`;

    const segments: OneBotSegment[] = Array.isArray(payload.message)
      ? payload.message
      : typeof payload.message === 'string'
        ? parseCqStringToSegments(payload.message)
        : typeof payload.raw_message === 'string'
          ? parseCqStringToSegments(payload.raw_message)
          : [];

    const textParts: string[] = [];
    const attachments: CanonicalAttachment[] = [];
    const mentionedUserIds: string[] = [];
    let mentionsBot = false;
    let quoteMessageId: string | undefined;

    for (const seg of segments) {
      const segType = String(seg?.type || '');
      const data = seg?.data || {};
      if (segType === 'text') {
        const t = String(data.text ?? '');
        if (t) textParts.push(t);
      } else if (segType === 'at') {
        const qq = String(data.qq ?? '').trim();
        if (qq && qq !== 'all') {
          mentionedUserIds.push(qq);
          if (activeSelfId && qq === activeSelfId) mentionsBot = true;
        }
      } else if (segType === 'reply') {
        const rid = String(data.id ?? '').trim();
        if (rid && !quoteMessageId) quoteMessageId = rid;
      } else if (segType === 'image') {
        const subType = String(data.sub_type ?? data.subType ?? '');
        const summary = String(data.summary ?? '');
        const isSticker = subType === '1' || summary.includes('动画表情') || summary.includes('表情');
        attachments.push({
          kind: isSticker ? 'sticker' : 'image',
          url: data.url ? String(data.url) : undefined,
          name: data.file ? String(data.file) : undefined,
          isSticker,
        });
      } else if (segType === 'face' || segType === 'mface' || segType === 'marketface') {
        attachments.push({
          kind: 'sticker',
          id: data.id != null ? String(data.id) : (data.emoji_id != null ? String(data.emoji_id) : undefined),
          name: data.summary ? String(data.summary) : undefined,
          isSticker: true,
        });
      } else if (segType === 'record') {
        attachments.push({ kind: 'audio', url: data.url ? String(data.url) : undefined });
      } else if (segType === 'video') {
        attachments.push({ kind: 'video', url: data.url ? String(data.url) : undefined });
      } else if (segType === 'file') {
        attachments.push({ kind: 'file', name: data.file ? String(data.file) : undefined, url: data.url ? String(data.url) : undefined });
      }
    }

    const displayName = String(payload.sender?.card || payload.sender?.nickname || senderId).trim();
    const senderRoleRaw = String(payload.sender?.role || 'member');
    const isOwner = this.ownerSet.has(senderId);
    const role: CanonicalMessage['sender']['role'] = isOwner
      ? 'owner'
      : (senderRoleRaw === 'owner' || senderRoleRaw === 'admin' ? 'admin' : 'member');

    const timestampMs = payload.time != null
      ? (Number(payload.time) < 1e12 ? Number(payload.time) * 1000 : Number(payload.time))
      : this.now();

    const msg: CanonicalMessage = {
      channel: 'qq-onebot',
      conversationId,
      conversationKind,
      messageId: String(payload.message_id ?? `qq_${timestampMs}`),
      sender: {
        id: senderId,
        displayName,
        role,
        isBot: false,
      },
      text: textParts.join('').trim(),
      attachments,
      mentionsBot: isGroup ? mentionsBot : true,
      mentionedUserIds,
      quote: quoteMessageId ? { messageId: quoteMessageId } : undefined,
      timestamp: timestampMs,
      raw: payload,
    };

    this.onEvent?.({ type: 'message', message: msg });
  }

  async sendMessage(req: ReplyDeliveryRequest): Promise<ReplyDeliveryResult> {
    if (!this.ws || this.status !== 'connected') {
      return { ok: false, error: 'QQ OneBot WebSocket 未连接' };
    }
    const conv = String(req.conversationId || '');
    const isGroup = conv.startsWith('group:');
    const targetIdStr = conv.replace(/^(group|private):/, '').trim();
    if (!targetIdStr) {
      return { ok: false, error: `无效的 QQ 会话 ID: ${conv}` };
    }
    const numericId = /^\d+$/.test(targetIdStr) ? Number(targetIdStr) : targetIdStr;

    const segments: OneBotSegment[] = [];
    if (req.quoteMessageId && !req.noQuote) {
      segments.push({ type: 'reply', data: { id: String(req.quoteMessageId) } });
    }
    for (const uid of req.mentionUserIds || []) {
      if (uid) segments.push({ type: 'at', data: { qq: String(uid) } });
    }
    const bodyText = String(req.text || '').slice(0, this.capabilities.maxTextLength);
    if (bodyText) {
      segments.push({ type: 'text', data: { text: segments.length > 0 ? ` ${bodyText}` : bodyText } });
    }
    for (const img of req.images || []) {
      let b64 = img.base64 ? String(img.base64).replace(/^base64:\/\//, '') : '';
      if (!b64 && img.localPath) {
        try {
          b64 = fs.readFileSync(img.localPath).toString('base64');
        } catch {
          continue;
        }
      }
      if (b64) {
        segments.push({ type: 'image', data: { file: `base64://${b64}` } });
      }
    }
    if (segments.length === 0) {
      return { ok: false, error: '消息内容与图片均为空' };
    }

    this.echoSeq += 1;
    const echo = `pino_ob_${this.now()}_${this.echoSeq}`;
    const action = isGroup ? 'send_group_msg' : 'send_private_msg';
    const params = isGroup
      ? { group_id: numericId, message: segments }
      : { user_id: numericId, message: segments };

    try {
      this.ws.send(JSON.stringify({ action, params, echo }));
      if (this.actionAckTimeoutMs > 0) {
        const ack = await this.waitForEcho(echo, this.actionAckTimeoutMs);
        if (ack) {
          if (ack.status === 'failed' || (typeof ack.retcode === 'number' && ack.retcode !== 0)) {
            return {
              ok: false,
              error: String(ack.message || ack.wording || 'onebot-send-failed'),
            };
          }
          const realId = ack.data?.message_id != null ? String(ack.data.message_id) : echo;
          return { ok: true, messageId: realId };
        }
      }
      return { ok: true, messageId: echo };
    } catch (err: any) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  private waitForEcho(echo: string, timeoutMs: number): Promise<any | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingEchos.delete(echo)) {
          resolve(null);
        }
      }, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      this.pendingEchos.set(echo, { resolve, timer });
    });
  }

  private clearPendingEchos(_reason?: string): void {
    for (const [key, entry] of this.pendingEchos.entries()) {
      this.pendingEchos.delete(key);
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
  }

  private sendAction(action: string, params: Record<string, unknown>): { ok: boolean; error?: string } {
    if (!this.ws || this.status !== 'connected') {
      return { ok: false, error: 'QQ OneBot WebSocket 未连接' };
    }
    this.echoSeq += 1;
    const echo = `pino_ob_${this.now()}_${this.echoSeq}`;
    try {
      this.ws.send(JSON.stringify({ action, params, echo }));
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  async deleteMessage(_conversationId: string, messageId: string): Promise<{ ok: boolean; error?: string }> {
    const mid = /^\d+$/.test(String(messageId)) ? Number(messageId) : messageId;
    return this.sendAction('delete_msg', { message_id: mid });
  }

  async muteMember(conversationId: string, userId: string, durationSec: number): Promise<{ ok: boolean; error?: string }> {
    const gidStr = String(conversationId || '').replace(/^group:/, '').trim();
    const gid = /^\d+$/.test(gidStr) ? Number(gidStr) : gidStr;
    const uid = /^\d+$/.test(String(userId)) ? Number(userId) : userId;
    return this.sendAction('set_group_ban', { group_id: gid, user_id: uid, duration: Math.max(0, Math.floor(durationSec)) });
  }

  async kickMember(conversationId: string, userId: string): Promise<{ ok: boolean; error?: string }> {
    const gidStr = String(conversationId || '').replace(/^group:/, '').trim();
    const gid = /^\d+$/.test(gidStr) ? Number(gidStr) : gidStr;
    const uid = /^\d+$/.test(String(userId)) ? Number(userId) : userId;
    return this.sendAction('set_group_kick', { group_id: gid, user_id: uid, reject_add_request: false });
  }

  isGroupAllowed(groupId: string): boolean {
    const gid = String(groupId || '').replace(/^group:/, '').trim();
    if (!gid) return false;
    return this.groupWhitelistSet.size === 0 || this.groupWhitelistSet.has(gid);
  }

  async listGroups(timeoutMs = 2000): Promise<Array<{ id: string; name: string }>> {
    if (!this.ws || this.status !== 'connected') {
      return [];
    }
    this.echoSeq += 1;
    const echo = `pino_ob_${this.now()}_${this.echoSeq}`;
    try {
      const ackPromise = this.waitForEcho(echo, timeoutMs);
      this.ws.send(JSON.stringify({ action: 'get_group_list', params: {}, echo }));
      const ack = await ackPromise;
      const list = Array.isArray(ack?.data) ? ack.data : [];
      return list
        .map((item: any) => ({
          id: String(item?.group_id ?? item?.id ?? '').trim(),
          name: String(item?.group_name ?? item?.name ?? '').trim(),
        }))
        .filter((g: { id: string; name: string }) => Boolean(g.id));
    } catch {
      return [];
    }
  }

  async sendApprovalCard(
    conversationId: string,
    payload: ApprovalCardPayload,
  ): Promise<{ ok: boolean; channelMessageId?: string; error?: string }> {
    const lines = [
      `[审批请求 · ${payload.riskLevel}] ${payload.title}`,
      `摘要：${payload.summary}`,
    ];
    if (payload.diffPreview) {
      lines.push(`预览：\n${payload.diffPreview.slice(0, 400)}`);
    }
    lines.push(`请回复以下命令确认：`);
    lines.push(`批准：/approve ${payload.ticketId}`);
    lines.push(`拒绝：/reject ${payload.ticketId}`);
    const res = await this.sendMessage({
      channel: 'qq-onebot',
      conversationId,
      text: lines.join('\n'),
      noQuote: true,
    });
    return {
      ok: res.ok,
      channelMessageId: res.messageId ? `qq_text_${payload.ticketId}` : undefined,
      error: res.error,
    };
  }

  async updateApprovalCard(
    _channelMessageId: string,
    _state: 'approved' | 'rejected' | 'expired' | 'conflict',
    _note?: string,
  ): Promise<void> {
    // QQ OneBot 无原生卡片更新接口，结果由 SocialCoordinator 统一回复文本消息
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearPendingEchos('stopped');
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { ws.close(); } catch { /* ignore */ }
    }
    this.status = 'disconnected';
  }
}
