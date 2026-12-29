import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BurstCoordinator,
  EphemeralTopicCache,
  MemoryLearner,
  PinoAgentRuntime,
  PinoSqliteStore,
  PromptAssembler,
  SocialCoordinator,
  decideQuoteTarget,
  detectUnverifiedActionClaim,
  parseReplyTarget,
  selectBurstTarget,
} from '../dist/index.js';

function createFakeClock(start = 1_700_000_000_000) {
  let now = start;
  let seq = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeoutFn: (fn, ms) => {
      const id = seq++;
      timers.set(id, { fn, due: now + ms });
      return id;
    },
    clearTimeoutFn: (id) => { timers.delete(id); },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let nextId = null;
        let nextDue = Infinity;
        for (const [id, item] of timers.entries()) {
          if (item.due <= target && item.due < nextDue) {
            nextDue = item.due;
            nextId = id;
          }
        }
        if (nextId === null) break;
        const item = timers.get(nextId);
        timers.delete(nextId);
        now = item.due;
        item.fn();
      }
      now = target;
    },
  };
}

test('BurstCoordinator: 平滑衰减 CD（5000 -> 3500 -> 2450 -> 2000）与 @bot 抢占取消', () => {
  const clock = createFakeClock();
  const burst = new BurstCoordinator({
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  });

  let flushed = null;
  burst.start({
    conversationKey: 'g1',
    context: { tag: 'init' },
    record: { id: 'm1', userId: 'u1', name: '小明', text: '晚上吃什么', at: clock.now() },
    traceId: 't1',
    lockedUserId: 'u1',
    lockedUserName: '小明',
    topicId: 'misc',
    topicName: '杂聊',
    anchorTexts: ['晚上吃什么'],
  }, {}, (payload) => { flushed = payload; });

  const waits = [];
  for (let i = 0; i < 4; i += 1) {
    clock.advance(500);
    const res = burst.onIncoming('g1', {
      record: { id: `m${i + 2}`, userId: 'u1', name: '小明', text: `补充第${i + 2}句`, at: clock.now() },
      context: { tag: `m${i + 2}` },
      recordTopicId: 'misc',
    });
    assert.equal(res.action, 'extended');
    waits.push(res.currentWaitMs);
  }
  assert.deepEqual(waits, [3500, 2450, 2000, 2000]);
  clock.advance(2500);
  assert.ok(flushed);
  assert.equal(flushed.burstCount, 4);
  assert.equal(flushed.flushReason, 'quiet');

  // @bot 抢占取消
  let flushed2 = null;
  burst.start({
    conversationKey: 'g2',
    context: {},
    record: { id: 'x1', userId: 'u1', name: '小明', text: '第一句', at: clock.now() },
    traceId: 't2',
    lockedUserId: 'u1',
    lockedUserName: '小明',
    topicId: 'misc',
    topicName: '杂聊',
    anchorTexts: ['第一句'],
  }, {}, (p) => { flushed2 = p; });
  const cancelRes = burst.cancel('g2', 'mentioned');
  assert.equal(cancelRes.cancelled, true);
  clock.advance(15_000);
  assert.equal(flushed2, null);
});

test('BurstCoordinator: 硬 TTL 10s 到期释锁与静默 6s 平滑改锁', () => {
  const clock = createFakeClock();
  const burst = new BurstCoordinator({
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  });

  let flushed = null;
  burst.start({
    conversationKey: 'g_lock',
    context: {},
    record: { id: 'm1', userId: 'u1', name: '小明', text: '说说重构方案', at: clock.now() },
    traceId: 't_lock',
    lockedUserId: 'u1',
    lockedUserName: '小明',
    topicId: 't1',
    topicName: '重构方案',
    anchorTexts: ['说说重构方案'],
  }, { maxTotalWaitMs: 12_000, lockIdleTimeoutMs: 6_000, lockMaxDurationMs: 10_000 }, (p) => {
    flushed = p;
  });

  clock.advance(6_200);
  // wait 前先进了 flush；先用更长初始等待测试 relock
  assert.ok(flushed);

  let flushedRelock = null;
  burst.start({
    conversationKey: 'g_relock',
    context: {},
    record: { id: 'r1', userId: 'u1', name: '小明', text: '聊聊数据库选型', at: clock.now() },
    traceId: 't_r',
    lockedUserId: 'u1',
    lockedUserName: '小明',
    topicId: 'db',
    topicName: '数据库选型',
    anchorTexts: ['聊聊数据库选型'],
  }, { initialWaitMs: 8_000, maxTotalWaitMs: 15_000, lockIdleTimeoutMs: 6_000, lockMaxDurationMs: 10_000 }, (p) => {
    flushedRelock = p;
  });
  clock.advance(6_100);
  const relockRes = burst.onIncoming('g_relock', {
    record: { id: 'r2', userId: 'u2', name: '小红', text: '我也想聊聊数据库选型', at: clock.now() },
    context: {},
    recordTopicId: 'db',
    relock: () => ({ lockedUserId: 'u2', lockedUserName: '小红', topicId: 'db', topicName: '数据库选型' }),
  });
  assert.equal(relockRes.lockEvent, 'relocked');
  assert.equal(relockRes.lockedUserId, 'u2');
  clock.advance(10_000);
  assert.ok(flushedRelock);
});

test('selectBurstTarget: 15s 断层截断旧轮刷屏，锁定最新连续活跃段主发言人', () => {
  const now = 1_700_000_100_000;
  const records = [
    // 30s 前旧轮刷屏
    { id: 'o1', userId: 'old', name: '旧人', text: '之前聊晚餐去吃火锅', at: now - 35_000 },
    { id: 'o2', userId: 'old', name: '旧人', text: '火锅底料选哪个', at: now - 34_000 },
    { id: 'o3', userId: 'old', name: '旧人', text: '番茄还是牛油火锅', at: now - 33_000 },
    // 断层 > 15s 后新活跃段
    { id: 'n1', userId: 'newu', name: '新人', text: '谁知道部署端口怎么配置', at: now - 4_000 },
    { id: 'n2', userId: 'newu', name: '新人', text: '默认端口好像是 3210', at: now - 1_500 },
  ];
  const target = selectBurstTarget({
    records,
    triggerRecord: records[records.length - 1],
    topicId: 'deploy',
    topicName: '部署端口',
    now,
  });
  assert.equal(target.lockedUserId, 'newu');
  assert.equal(target.segmentCount, 2);
});

test('EphemeralTopicCache: K=4 LRU 淘汰 + 长期记忆单向隔离 + 只读 exportReadyClusters', () => {
  const cache = new EphemeralTopicCache({ maxSlots: 4 });
  const t0 = 1_700_000_000_000;

  // 命中长期记忆不入池
  const memIgnored = cache.ingest('g1', { id: 'm0', userId: 'u1', name: 'A', text: '上次约定周末爬山准备装备', at: t0 }, t0, { matchedMemory: true });
  assert.equal(memIgnored.slotId, null);

  // 写入 5 个完全不同话题触发 LRU 淘汰最早的第 1 个
  cache.ingest('g1', { id: 'a1', userId: 'u1', name: 'A', text: '苹果手机电池续航评测分享', at: t0 + 1000 }, t0 + 1000);
  cache.ingest('g1', { id: 'b1', userId: 'u1', name: 'A', text: '北京故宫预约门票攻略说明', at: t0 + 2000 }, t0 + 2000);
  cache.ingest('g1', { id: 'c1', userId: 'u1', name: 'A', text: '显卡驱动更新黑屏报错排查', at: t0 + 3000 }, t0 + 3000);
  cache.ingest('g1', { id: 'd1', userId: 'u1', name: 'A', text: '机械键盘轴体手感对比讨论', at: t0 + 4000 }, t0 + 4000);
  cache.ingest('g1', { id: 'e1', userId: 'u1', name: 'A', text: '猫咪绝育手术术后护理要点', at: t0 + 5000 }, t0 + 5000);

  const slots = cache.listSlots('g1', t0 + 5000);
  assert.equal(slots.length, 4);
  assert.ok(!slots.some((s) => s.name.includes('苹果手机')));

  // 同话题凑满 3 条后只读导出，不删改槽内记录
  cache.ingest('g1', { id: 'e2', userId: 'u2', name: 'B', text: '猫咪绝育后伊丽莎白圈戴多久', at: t0 + 6000 }, t0 + 6000);
  cache.ingest('g1', { id: 'e3', userId: 'u1', name: 'A', text: '猫咪绝育手术伤口每天消毒', at: t0 + 7000 }, t0 + 7000);
  const ready = cache.exportReadyClusters('g1', t0 + 7000, { minMessages: 3 });
  assert.equal(ready.length, 1);
  assert.equal(ready[0].records.length, 3);
  assert.equal(cache.exportReadyClusters('g1', t0 + 7000, { minMessages: 3 }).length, 0);
  assert.equal(cache.listSlots('g1', t0 + 7000).find((s) => s.id === ready[0].slotId)?.count, 3);
});

test('decideQuoteTarget: 拦截纯表情包误引并回溯同人实质句', () => {
  const t0 = 1_700_000_000_000;
  const substantive = { id: 'msg_101', userId: 'u1', name: '阿明', text: '周末去爬香山看红叶吗', at: t0 };
  const sticker = { id: 'msg_102', userId: 'u1', name: '阿明', text: '[表情]', at: t0 + 2000, images: [{ sticker: true }] };
  const decision = decideQuoteTarget({
    mode: 'smart',
    replyText: '这周末天气挺好，去香山看红叶正合适！',
    records: [substantive, sticker],
    current: sticker,
    explicitRecord: sticker,
  });
  assert.equal(decision.shouldQuote, true);
  assert.equal(decision.quoteId, 'msg_101');
  assert.equal(decision.reason, 'smart-explicit-rerouted');

  const parsed = parseReplyTarget('<reply to="#2">好的马上看</reply>');
  assert.equal(parsed.explicit, true);
  assert.equal(parsed.index, 2);
  assert.equal(parsed.text, '好的马上看');
});

test('PromptAssembler: KV Cache 第 0 字节静态前缀 100% 一致 + 群聊硬剥离写工具', () => {
  const sys1 = PromptAssembler.buildStaticSystemPrompt('幽默简短');
  const sys2 = PromptAssembler.buildStaticSystemPrompt('幽默简短');
  assert.equal(sys1, sys2);
  assert.ok(!sys1.includes('2026-'));

  const tools = [
    { name: 'list_dir', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => '' },
    { name: 'create_file', description: '', parameters: {}, riskLevel: 'L1_WRITE_REVERSIBLE', execute: async () => '' },
    { name: 'soft_delete', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', execute: async () => '' },
    { name: 'send_message', description: '', parameters: {}, riskLevel: 'L0_READ', terminal: true, execute: async () => '' },
  ];
  const groupTools = PromptAssembler.selectToolsByIntent({ text: '帮我删除文件 config.yml', origin: 'group', tools });
  assert.ok(groupTools.every((t) => t.riskLevel === 'L0_READ'));
  assert.ok(!groupTools.some((t) => t.name === 'soft_delete'));
  assert.ok(!groupTools.some((t) => t.name === 'create_file'));

  const ownerTools = PromptAssembler.selectToolsByIntent({ text: '帮我删除文件 config.yml', origin: 'owner-direct', tools });
  assert.ok(ownerTools.some((t) => t.name === 'soft_delete'));
});

test('SocialCoordinator: 终结型 send_message 拆句单轮收口 + Ack-first 回执 + 插件幻觉护栏', async () => {
  const store = new PinoSqliteStore(':memory:');
  const sentMessages = [];
  const adapter = {
    channel: 'dingtalk',
    capabilities: { supportsQuote: false, supportsMention: true, supportsReaction: false, supportsInteractiveCard: true, supportsFileUpload: false, supportsStreamingEdit: false, maxTextLength: 4000 },
    async start() {},
    async stop() {},
    async sendMessage(req) { sentMessages.push(req); return { ok: true, messageId: `s_${sentMessages.length}` }; },
    async sendApprovalCard() { return { ok: true, channelMessageId: 'card_1' }; },
    async updateApprovalCard() {},
  };

  let llmCalls = 0;
  let coordinator;
  const runtime = new PinoAgentRuntime({
    store,
    llm: async () => {
      llmCalls += 1;
      return {
        ok: true,
        toolCalls: [{
          id: 'tc_send',
          name: 'send_message',
          arguments: JSON.stringify({ messages: ['收到啦', '这就帮你看下'] }),
        }],
      };
    },
    onSlowRunAck: async (info) => {
      await coordinator.sendAckIfSlow(info.runId, info.channel, info.conversationId);
    },
  });

  coordinator = new SocialCoordinator({
    store,
    runtime,
    adapters: [adapter],
  });

  const outcome = await coordinator.ingest({
    channel: 'dingtalk',
    conversationId: 'conv_1',
    conversationKind: 'direct',
    messageId: 'in_1',
    sender: { id: 'owner1', displayName: '主人', role: 'owner' },
    text: '你好呀',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: Date.now(),
  });

  assert.equal(outcome.status, 'completed');
  assert.equal(llmCalls, 1); // 终结型工具单轮快速收口
  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[0].text, '收到啦');
  assert.equal(sentMessages[1].text, '这就帮你看下');

  // 验证 MemoryLearner 检索
  const learner = new MemoryLearner({ store });
  store.upsertMemory({ scopeKind: 'user', scopeId: 'conv_1', category: 'preference', content: '主人喜欢简洁的中文技术总结' });
  const hits = learner.retrieve('user', 'conv_1', ['帮我写一份中文技术总结']);
  assert.equal(hits.length, 1);

  // 验证新增 plugin_write 幻觉拦截
  const claim = detectUnverifiedActionClaim('我已经帮你写好并启用了骰子插件！', []);
  assert.equal(claim.claimed, true);
  assert.equal(claim.actionKind, 'plugin_write');

  coordinator.dispose();
  store.close();
});

test('SocialCoordinator 分群覆盖与 PinoSqliteStore 监控聚合', async () => {
  const store = new PinoSqliteStore(':memory:');
  const capturedSystems = [];
  const runtime = new PinoAgentRuntime({
    store,
    tools: [],
    llm: async (req) => {
      capturedSystems.push(req.system);
      return { ok: true, text: 'ok' };
    },
  });
  const coordinator = new SocialCoordinator({
    store,
    runtime,
    personaPrompt: '全局默认人设',
    proactiveInGroup: false,
  });
  coordinator.setGroupOverrides([
    { channel: 'qq-onebot', conversationId: 'group:muted', enabled: false },
    { channel: 'qq-onebot', conversationId: 'group:vip', enabled: true, personaOverride: 'VIP群专属简洁语气' },
  ]);

  // 静音群直接忽略
  const mutedRes = await coordinator.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:muted',
    conversationKind: 'group',
    messageId: 'm_muted',
    sender: { id: 'u1', displayName: 'A', role: 'member' },
    text: '在吗',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: ['bot'],
    timestamp: Date.now(),
  });
  assert.equal(mutedRes, null);

  // VIP 群使用专属人设覆盖
  const vipRes = await coordinator.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:vip',
    conversationKind: 'group',
    messageId: 'm_vip',
    sender: { id: 'u1', displayName: 'A', role: 'member' },
    text: '汇报一下',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: ['bot'],
    timestamp: Date.now(),
  });
  assert.equal(vipRes.status, 'completed');
  assert.ok(capturedSystems[0].includes('VIP群专属简洁语气'));

  // 监控聚合 + 记忆搜索
  store.upsertMemory({ scopeKind: 'group', scopeId: 'group:vip', category: 'rule', content: 'VIP群周五发周报' });
  assert.equal(store.countMemories({ query: '周报' }), 1);
  const summary = store.getMonitorSummary();
  assert.equal(summary.totalRuns, 1);
  assert.equal(summary.completedRuns, 1);
  assert.equal(summary.byChannel[0].channel, 'qq-onebot');

  coordinator.dispose();
  store.close();
});
