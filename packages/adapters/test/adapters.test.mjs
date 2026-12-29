import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PinoAgentRuntime,
  PinoSqliteStore,
  SocialCoordinator,
} from '@pinobot/core';
import { ChannelManager, DingTalkStreamAdapter, FeishuWsAdapter, QqOneBotAdapter } from '../dist/index.js';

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

test('QqOneBotAdapter: 段数组/CQ码双解析、表情标记、群白名单、发送消息与审批文本降级 + ChannelManager 三通道状态', async () => {
  const store = new PinoSqliteStore(':memory:');
  let wsInstance = null;
  let connectedUrl = '';
  let nextMsgId = 9001;
  const adapter = new QqOneBotAdapter({
    wsUrl: 'ws://127.0.0.1:3001',
    accessToken: 'qq_tok_secret_123',
    selfId: '10001',
    ownerUserIds: ['20002'],
    groupWhitelist: ['90001'],
    wsFactory: (url) => {
      connectedUrl = url;
      wsInstance = createMockWebSocket();
      const origSend = wsInstance.send.bind(wsInstance);
      wsInstance.send = (data) => {
        origSend(data);
        const parsed = JSON.parse(data);
        if (parsed.echo && (parsed.action === 'send_group_msg' || parsed.action === 'send_private_msg')) {
          const mid = nextMsgId++;
          queueMicrotask(() => {
            wsInstance.emitMessage({
              status: 'ok',
              retcode: 0,
              data: { message_id: mid },
              echo: parsed.echo,
            });
          });
        }
        if (parsed.echo && parsed.action === 'get_group_list') {
          queueMicrotask(() => {
            wsInstance.emitMessage({
              status: 'ok',
              retcode: 0,
              data: [{ group_id: 90001, group_name: '测试交流群' }],
              echo: parsed.echo,
            });
          });
        }
      };
      return wsInstance;
    },
  });

  const events = [];
  await adapter.start((ev) => events.push(ev));
  assert.ok(connectedUrl.includes('access_token=qq_tok_secret_123'));
  wsInstance.emitOpen();

  // 1) meta_event 心跳忽略
  wsInstance.emitMessage({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 10001 });
  assert.equal(events.filter((e) => e.type === 'message').length, 0);

  // 2) 非白名单群过滤
  wsInstance.emitMessage({
    post_type: 'message',
    message_type: 'group',
    group_id: 99999,
    user_id: 20002,
    message: [{ type: 'text', data: { text: '你好' } }],
  });
  assert.equal(events.filter((e) => e.type === 'message').length, 0);

  // 2.5) get_group_list 拉取群名
  const groups = await adapter.listGroups(500);
  assert.deepEqual(groups, [{ id: '90001', name: '测试交流群' }]);

  // 3) 段数组解析：@bot + reply + sticker + text
  wsInstance.emitMessage({
    post_type: 'message',
    message_type: 'group',
    group_id: 90001,
    user_id: 20002,
    message_id: 501,
    time: 1700000000,
    sender: { nickname: '主人', role: 'member' },
    message: [
      { type: 'reply', data: { id: '500' } },
      { type: 'at', data: { qq: '10001' } },
      { type: 'text', data: { text: ' 看下这个' } },
      { type: 'face', data: { id: '178' } },
    ],
  });

  // 4) CQ 码字符串解析
  wsInstance.emitMessage({
    post_type: 'message',
    message_type: 'private',
    user_id: 20002,
    message_id: 502,
    raw_message: '[CQ:reply,id=501]帮我查一下&amp;对比',
  });

  // 4b) 群临时私聊（带 group_id / sub_type=group / temp_source）绝不能误判为群聊
  wsInstance.emitMessage({
    post_type: 'message',
    message_type: 'private',
    sub_type: 'group',
    temp_source: 0,
    group_id: 90001,
    user_id: 20002,
    message_id: 503,
    message: [{ type: 'text', data: { text: '临时私聊测试' } }],
  });

  const msgs = events.filter((e) => e.type === 'message').map((e) => e.message);
  assert.equal(msgs.length, 3);
  assert.equal(msgs[0].channel, 'qq-onebot');
  assert.equal(msgs[0].conversationId, 'group:90001');
  assert.equal(msgs[0].mentionsBot, true);
  assert.equal(msgs[0].sender.role, 'owner');
  assert.equal(msgs[0].quote?.messageId, '500');
  assert.equal(msgs[0].attachments[0]?.isSticker, true);
  assert.equal(msgs[0].text, '看下这个');

  assert.equal(msgs[1].conversationKind, 'direct');
  assert.equal(msgs[1].conversationId, 'private:20002');
  assert.equal(msgs[1].text, '帮我查一下&对比');

  assert.equal(msgs[2].conversationKind, 'direct');
  assert.equal(msgs[2].conversationId, 'private:20002');
  assert.equal(msgs[2].text, '临时私聊测试');

  // 5) 发送群消息 + 审批文本降级
  const sendRes = await adapter.sendMessage({
    channel: 'qq-onebot',
    conversationId: 'group:90001',
    text: '收到啦',
    quoteMessageId: '501',
    mentionUserIds: ['20002'],
  });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.messageId, '9001');
  const lastSent = wsInstance.sent[wsInstance.sent.length - 1];
  assert.equal(lastSent.action, 'send_group_msg');
  assert.equal(lastSent.params.group_id, 90001);
  assert.equal(lastSent.params.message[0].type, 'reply');
  assert.equal(lastSent.params.message[1].type, 'at');

  const cardRes = await adapter.sendApprovalCard('private:20002', {
    ticketId: 'tkt_qq_1',
    title: '软删除',
    summary: 'old.log',
    riskLevel: 'L2_WRITE_APPROVAL',
    expiresAt: Date.now() + 60_000,
  });
  assert.equal(cardRes.ok, true);
  const cardPacket = wsInstance.sent[wsInstance.sent.length - 1];
  assert.equal(cardPacket.action, 'send_private_msg');
  assert.match(cardPacket.params.message[0].data.text, /\/approve tkt_qq_1/);

  // 6) v0.6.0 图片 base64 发送 + 撤回/禁言/踢人 OneBot 动作
  const imgRes = await adapter.sendMessage({
    channel: 'qq-onebot',
    conversationId: 'group:90001',
    text: '',
    images: [{ base64: 'AQID', mimeType: 'image/png' }],
  });
  assert.equal(imgRes.ok, true);
  const imgPacket = wsInstance.sent[wsInstance.sent.length - 1];
  assert.equal(imgPacket.params.message[0].type, 'image');
  assert.equal(imgPacket.params.message[0].data.file, 'base64://AQID');

  assert.equal((await adapter.deleteMessage('group:90001', '501')).ok, true);
  assert.equal(wsInstance.sent[wsInstance.sent.length - 1].action, 'delete_msg');
  assert.equal((await adapter.muteMember('group:90001', '20002', 600)).ok, true);
  assert.equal(wsInstance.sent[wsInstance.sent.length - 1].action, 'set_group_ban');
  assert.equal((await adapter.kickMember('group:90001', '20002')).ok, true);
  assert.equal(wsInstance.sent[wsInstance.sent.length - 1].action, 'set_group_kick');

  // 7) ChannelManager 返回 3 个通道快照
  const runtime = new PinoAgentRuntime({ store, tools: [], llm: async () => ({ ok: true, text: 'ok' }) });
  const coordinator = new SocialCoordinator({ store, runtime });
  const mgr = new ChannelManager(coordinator);
  const statuses = mgr.getStatuses();
  assert.equal(statuses.length, 3);
  assert.deepEqual(statuses.map((s) => s.channel), ['dingtalk', 'feishu', 'qq-onebot']);

  await adapter.stop();
  coordinator.dispose();
  store.close();
});
