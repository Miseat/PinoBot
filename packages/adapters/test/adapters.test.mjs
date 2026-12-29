import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PinoAgentRuntime,
  PinoSqliteStore,
  SocialCoordinator,
} from '@pinobot/core';
import { DingTalkStreamAdapter, FeishuWsAdapter } from '../dist/index.js';

function createMockWebSocket() {
  const listeners = new Map();
  const sent = [];
  const ws = {
    sent,
    send(data) { sent.push(JSON.parse(data)); },
    close() {
      for (const fn of listeners.get('close') || []) fn({});
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emitOpen() { for (const fn of listeners.get('open') || []) fn({}); },
    emitMessage(payload) {
      const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
      for (const fn of listeners.get('message') || []) fn({ data });
    },
  };
  return ws;
}

test('DingTalkStreamAdapter: 建连/ping ACK/审批卡片回调 CAS 幂等/sessionWebhook 过期自动回退 OpenAPI', async () => {
  const store = new PinoSqliteStore(':memory:');
  const httpCalls = [];
  let wsInstance = null;
  let nowMs = 1_700_000_000_000;
  let deleteExecCount = 0;

  const deleteTool = {
    name: 'soft_delete',
    description: '软删测试',
    riskLevel: 'L2_WRITE_APPROVAL',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    describeAction: (args) => ({ title: '软删除文件', summary: `准备软删 ${args.path}` }),
    async execute(args) {
      deleteExecCount += 1;
      return JSON.stringify({ ok: true, deleted: args.path });
    },
  };

  let llmStep = 0;
  const runtime = new PinoAgentRuntime({
    store,
    tools: [deleteTool],
    llm: async () => {
      llmStep += 1;
      if (llmStep === 1) {
        return {
          ok: true,
          toolCalls: [{ id: 'tc_del', name: 'soft_delete', arguments: JSON.stringify({ path: 'old.log' }) }],
        };
      }
      return { ok: true, text: '已按批准将 old.log 移入回收站。' };
    },
    now: () => nowMs,
  });

  const adapter = new DingTalkStreamAdapter({
    clientId: 'dt_cid',
    clientSecret: 'dt_secret',
    ownerUserIds: ['owner_staff_1'],
    cardTemplateId: 'tpl_123',
    now: () => nowMs,
    wsFactory: () => {
      wsInstance = createMockWebSocket();
      return wsInstance;
    },
    fetchFn: async (url, init) => {
      httpCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/v1.0/gateway/connections/open')) {
        return { ok: true, status: 200, json: async () => ({ endpoint: 'wss://mock.dingtalk/ws', ticket: 'tk_1' }), text: async () => '' };
      }
      if (url.endsWith('/v1.0/oauth2/accessToken')) {
        return { ok: true, status: 200, json: async () => ({ accessToken: 'tok_mock', expireIn: 7200 }), text: async () => '' };
      }
      if (url.includes('webhook.mock/expired')) {
        return { ok: true, status: 200, json: async () => ({ errcode: 310000, errmsg: 'expired' }), text: async () => '' };
      }
      return { ok: true, status: 200, json: async () => ({ processQueryKey: 'pq_1', errcode: 0 }), text: async () => '' };
    },
  });

  const coordinator = new SocialCoordinator({
    store,
    runtime,
    adapters: [adapter],
    getTools: () => [deleteTool],
    now: () => nowMs,
  });

  const events = [];
  await adapter.start((ev) => { events.push(ev); });
  wsInstance.emitOpen();

  // 1) ping 帧 ACK
  wsInstance.emitMessage({ type: 'SYSTEM', headers: { topic: 'ping', messageId: 'p1' }, data: '{"opaque":"x"}' });
  assert.equal(wsInstance.sent[0].code, 200);
  assert.equal(wsInstance.sent[0].headers.messageId, 'p1');

  // 2) 入站主人私聊消息触发软删除 -> 挂起并发送互动卡片
  wsInstance.emitMessage({
    type: 'CALLBACK',
    headers: { topic: '/v1.0/im/bot/messages/get', messageId: 'm1' },
    data: JSON.stringify({
      msgId: 'dt_msg_1',
      conversationId: 'conv_dt_1',
      conversationType: '1',
      senderStaffId: 'owner_staff_1',
      senderNick: '主人',
      text: { content: '帮我删除 old.log' },
      sessionWebhook: 'https://webhook.mock/valid',
      sessionWebhookExpiredTime: nowMs + 60_000,
    }),
  });
  const msgEv = events.find((e) => e.type === 'message');
  assert.ok(msgEv);
  const runOutcome = await coordinator.ingest(msgEv.message);
  assert.equal(runOutcome.status, 'awaiting_approval');
  const ticketId = runOutcome.ticketIds[0];
  assert.ok(httpCalls.some((c) => c.url.endsWith('/v1.0/card/instances/createAndDeliver')));

  // 3) 模拟网络重推连点两次批准按钮：CAS 原子抢占确保仅执行 1 次
  const cardAction = {
    channel: 'dingtalk',
    ticketId,
    decision: 'approved',
    actorId: 'owner_staff_1',
    conversationId: 'conv_dt_1',
    channelMessageId: `card_${ticketId}`,
    timestamp: nowMs,
  };
  await Promise.all([
    coordinator.handleCardAction(cardAction),
    coordinator.handleCardAction(cardAction),
  ]);
  assert.equal(deleteExecCount, 1);

  // 4) sessionWebhook 过期自动切换 OpenAPI 主动发送（usedFallbackApi === true）
  nowMs += 120_000;
  const fallbackRes = await adapter.sendMessage({
    channel: 'dingtalk',
    conversationId: 'conv_dt_1',
    text: '审批结果已补发',
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.usedFallbackApi, true);
  assert.ok(httpCalls.some((c) => c.url.endsWith('/v1.0/robot/oToMessages/batchSend')));

  await adapter.stop();
  coordinator.dispose();
  store.close();
});

test('FeishuWsAdapter: 零改核心接入消息归一化、互动卡片发送与按钮审批恢复', async () => {
  const store = new PinoSqliteStore(':memory:');
  const calls = [];
  let wsInstance = null;
  let execCount = 0;

  const tool = {
    name: 'soft_delete',
    description: '软删',
    riskLevel: 'L2_WRITE_APPROVAL',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    describeAction: (args) => ({ title: '删除确认', summary: args.path }),
    async execute(args) { execCount += 1; return JSON.stringify({ ok: true, path: args.path }); },
  };

  let step = 0;
  const runtime = new PinoAgentRuntime({
    store,
    tools: [tool],
    llm: async () => {
      step += 1;
      if (step === 1) {
        return { ok: true, toolCalls: [{ id: 'tc_fs', name: 'soft_delete', arguments: JSON.stringify({ path: 'temp.txt' }) }] };
      }
      return { ok: true, text: '飞书端已删除 temp.txt' };
    },
  });

  const adapter = new FeishuWsAdapter({
    appId: 'cli_mock',
    appSecret: 'sec_mock',
    ownerOpenIds: ['ou_owner'],
    wsFactory: () => { wsInstance = createMockWebSocket(); return wsInstance; },
    fetchFn: async (url, init) => {
      calls.push({ url, method: init?.method || 'GET' });
      if (url.endsWith('/callback/ws/endpoint')) {
        return { ok: true, status: 200, json: async () => ({ data: { URL: 'wss://mock.feishu/ws' } }), text: async () => '' };
      }
      if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
        return { ok: true, status: 200, json: async () => ({ tenant_access_token: 'fs_tok', expire: 7200 }), text: async () => '' };
      }
      return { ok: true, status: 200, json: async () => ({ data: { message_id: 'om_123' } }), text: async () => '' };
    },
  });

  const coordinator = new SocialCoordinator({
    store,
    runtime,
    adapters: [adapter],
    getTools: () => [tool],
  });

  const events = [];
  await adapter.start((ev) => events.push(ev));
  wsInstance.emitOpen();
  wsInstance.emitMessage({
    header: { event_type: 'im.message.receive_v1' },
    event: {
      sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
      message: {
        message_id: 'om_in_1',
        chat_id: 'oc_1',
        chat_type: 'p2p',
        content: JSON.stringify({ text: '删除 temp.txt' }),
      },
    },
  });

  const msgEv = events.find((e) => e.type === 'message');
  assert.ok(msgEv);
  const res1 = await coordinator.ingest(msgEv.message);
  assert.equal(res1.status, 'awaiting_approval');
  const ticketId = res1.ticketIds[0];

  wsInstance.emitMessage({
    header: { event_type: 'card.action.trigger' },
    event: {
      operator: { open_id: 'ou_owner' },
      action: { value: { ticketId, decision: 'approved' } },
      context: { open_chat_id: 'oc_1', open_message_id: 'om_123' },
    },
  });
  const cardEv = events.find((e) => e.type === 'card_action');
  assert.ok(cardEv);
  const res2 = await coordinator.handleCardAction(cardEv.action);
  assert.equal(res2.status, 'completed');
  assert.equal(execCount, 1);
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.url.includes('om_123')));

  await adapter.stop();
  coordinator.dispose();
  store.close();
});
