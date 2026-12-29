import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BurstCoordinator,
  ChatProvider,
  ChatStyleEngine,
  EphemeralTopicCache,
  GroupModerationEngine,
  MemoryLearner,
  PinoAgentRuntime,
  PinoSqliteStore,
  PromptAssembler,
  SocialCoordinator,
  decideQuoteTarget,
  detectUnverifiedActionClaim,
  filterStyledReply,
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

  const sleepCalls = [];
  coordinator = new SocialCoordinator({
    store,
    runtime,
    adapters: [adapter],
    sleepFn: async (ms) => { sleepCalls.push(ms); },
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
  assert.deepEqual(sleepCalls, [650]);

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
  store.upsertMemory({ channel: 'qq-onebot', scopeKind: 'group', scopeId: 'vip', category: 'rule', content: 'VIP群周五发周报' });
  assert.equal(store.countMemories({ channel: 'qq-onebot', query: '周报' }), 1);
  assert.equal(store.countMemories({ channel: 'dingtalk', query: '周报' }), 0);
  const summary = store.getMonitorSummary();
  assert.equal(summary.totalRuns, 1);
  assert.equal(summary.completedRuns, 1);
  assert.equal(summary.byChannel[0].channel, 'qq-onebot');

  coordinator.dispose();
  store.close();
});

test('记忆作用域按 channel + scopeKind + scopeId 严格隔离，且旧库无 channel 列可幂等迁移', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');

  // 1) 造一个旧版无 channel 列的 SQLite 文件并验证打开时自动幂等迁移
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinobot-mem-mig-'));
  const dbPath = path.join(dir, 'legacy.sqlite');
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_kind TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      source_ref TEXT,
      content_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO memories (scope_kind, scope_id, category, content, content_hash, created_at, updated_at)
    VALUES ('global', 'global', 'fact', '旧版全局记忆内容测试', 'legacy_hash_1', 1, 1);
  `);
  legacyDb.close();

  const store = new PinoSqliteStore(dbPath);
  try {
    const migrated = store.listMemories();
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].channel, 'global');

    // 2) 同群号在 qq-onebot 与 dingtalk 严格隔离，同内容也可共存不冲突
    store.upsertMemory({ channel: 'qq-onebot', scopeKind: 'group', scopeId: '10086', category: 'fact', content: '本群每周五开游戏黑车' });
    store.upsertMemory({ channel: 'dingtalk', scopeKind: 'group', scopeId: '10086', category: 'fact', content: '本群每周五开需求评审' });
    store.upsertMemory({ channel: 'qq-onebot', scopeKind: 'user', scopeId: '20002', category: 'fact', content: '私聊里喜欢喝冰美式' });

    const learner = new MemoryLearner({ store });
    const qqGroupHits = learner.retrieve('group', '10086', ['每周五开什么'], { channel: 'qq-onebot', minScore: 0.05 });
    const dtGroupHits = learner.retrieve('group', '10086', ['每周五开什么'], { channel: 'dingtalk', minScore: 0.05 });
    const qqUserHits = learner.retrieve('user', '20002', ['平时喜欢喝冰美式吗'], { channel: 'qq-onebot', minScore: 0.05 });
    assert.ok(qqGroupHits.some((m) => m.content.includes('游戏黑车')));
    assert.ok(!qqGroupHits.some((m) => m.content.includes('需求评审')));
    assert.ok(dtGroupHits.some((m) => m.content.includes('需求评审')));
    assert.ok(!dtGroupHits.some((m) => m.content.includes('游戏黑车')));
    assert.ok(qqUserHits.some((m) => m.content.includes('冰美式')));

    // 3) 非主人私聊应落入 user 作用域，且读不到他人私聊记忆
    const seenPrompts = [];
    const runtime = new PinoAgentRuntime({
      store,
      tools: [],
      llm: async (req) => {
        seenPrompts.push(req.user);
        return { ok: true, text: '好的' };
      },
    });
    const coordinator = new SocialCoordinator({ store, runtime });
    await coordinator.ingest({
      channel: 'qq-onebot',
      conversationId: 'private:999888',
      conversationKind: 'direct',
      messageId: 'm_stranger',
      sender: { id: '999888', displayName: '路人', role: 'member' },
      text: '喜欢喝冰美式吗',
      attachments: [],
      mentionsBot: true,
      mentionedUserIds: [],
      timestamp: Date.now(),
    });
    assert.ok(!seenPrompts[0].includes('私聊里喜欢喝冰美式'));
    // 直接验证非主人调用 save_memory 不会落入 global
    const { createMemoryTools } = await import('../dist/index.js');
    const [_, saveTool] = createMemoryTools(store, (ctx) =>
      ctx.origin === 'group'
        ? { channel: ctx.channel, scopeKind: 'group', scopeId: ctx.conversationId.replace(/^group:/, '') }
        : { channel: ctx.channel, scopeKind: 'user', scopeId: ctx.senderId },
    );
    await saveTool.execute({ content: '路人想混进全局记忆', global: true }, {
      runId: 'r_stranger',
      origin: 'owner-direct',
      channel: 'qq-onebot',
      conversationId: 'private:999888',
      senderId: '999888',
      senderRole: 'member',
      taintedByUntrustedInput: false,
      signal: new AbortController().signal,
      traceId: 't_1',
    });
    const strangerSaved = store.listMemories({ channel: 'qq-onebot', scopeKind: 'user', scopeId: '999888' });
    assert.equal(strangerSaved.length, 1);
    assert.equal(store.listMemories({ channel: 'global', scopeKind: 'global', query: '路人想混进' }).length, 0);
    coordinator.dispose();
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('v0.6.0 通用社交能力: 群管控/表情包/主动私发仅对外部 IM 生效，硬排除 local-webui', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { GroupModerationEngine, MemePickerService, ProactiveDirectScheduler } = await import('../dist/index.js');

  const store = new PinoSqliteStore(':memory:');
  const memeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinobot-memes-'));
  await fs.writeFile(path.join(memeDir, 'happy.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  try {
    store.upsertModerationRule({ channel: 'qq-onebot', scopeId: '9001', keyword: '违规广告', score: 100 });
    store.upsertMemory({ channel: 'qq-onebot', scopeKind: 'user', scopeId: '20002', category: 'fact', content: '喜欢打羽毛球' });

    const ops = [];
    const mockQqAdapter = {
      channel: 'qq-onebot',
      capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, supportsModeration: true, supportsImageSend: true, maxTextLength: 4500 },
      async start() {},
      async stop() {},
      async sendMessage(req) { ops.push({ op: 'send', req }); return { ok: true, messageId: 'm1' }; },
      async deleteMessage(cid, mid) { ops.push({ op: 'delete', cid, mid }); return { ok: true }; },
      async muteMember(cid, uid, dur) { ops.push({ op: 'mute', cid, uid, dur }); return { ok: true }; },
      async kickMember(cid, uid) { ops.push({ op: 'kick', cid, uid }); return { ok: true }; },
      async sendApprovalCard() { return { ok: true }; },
      async updateApprovalCard() {},
    };

    const mod = new GroupModerationEngine({
      store,
      policy: { enabled: true, scoreThreshold: 70, autoDelete: true, sendNotice: false, autoMute: true, muteThreshold: 2, muteMinutes: 10, autoKick: true, kickThreshold: 3, windowMinutes: 60 },
    });

    // 1) local-webui 硬排除：即便含违禁词也绝不触发
    const webuiRes = await mod.evaluateAndEnforce({
      channel: 'local-webui',
      conversationId: 'group:9001',
      conversationKind: 'group',
      messageId: 'w1',
      sender: { id: 'u1', displayName: '测试', role: 'member' },
      text: '发一条违规广告',
      attachments: [],
      mentionsBot: false,
      mentionedUserIds: [],
      timestamp: Date.now(),
    }, mockQqAdapter);
    assert.equal(webuiRes.triggered, false);

    // 2) qq-onebot 群聊连续 3 次触发：撤回 -> 禁言 -> 踢人
    const mkMsg = (id) => ({
      channel: 'qq-onebot',
      conversationId: 'group:9001',
      conversationKind: 'group',
      messageId: id,
      sender: { id: 'bad_u', displayName: '坏人', role: 'member' },
      text: '这是违规广告',
      attachments: [],
      mentionsBot: false,
      mentionedUserIds: [],
      timestamp: Date.now(),
    });
    const r1 = await mod.evaluateAndEnforce(mkMsg('m1'), mockQqAdapter);
    const r2 = await mod.evaluateAndEnforce(mkMsg('m2'), mockQqAdapter);
    const r3 = await mod.evaluateAndEnforce(mkMsg('m3'), mockQqAdapter);
    assert.ok(r1.actionsTaken.includes('deleted'));
    assert.ok(r2.actionsTaken.includes('muted_10m'));
    assert.ok(r3.actionsTaken.includes('kicked'));

    // 3) 表情包硬排除 local-webui，对 qq-onebot 正常抽取且尊重冷却
    let fakeNow = Date.now();
    const picker = new MemePickerService({
      policy: { enabled: true, memeRoot: memeDir, probability: 1, minIntervalSeconds: 30, maxPerHour: 5, recentLimit: 3 },
      now: () => fakeNow,
      random: () => 0.1,
    });
    assert.equal(picker.pickForReply({ channel: 'local-webui', conversationId: 'x', replyText: '哈哈' }), null);
    assert.ok(picker.pickForReply({ channel: 'qq-onebot', conversationId: 'group:9001', replyText: '哈哈' }));
    assert.equal(picker.pickForReply({ channel: 'qq-onebot', conversationId: 'group:9001', replyText: '哈哈' }), null);

    // 4) 主动私发硬排除 local-webui、尊重免打扰与每日上限
    const noon = new Date('2026-12-29T12:00:00').getTime();
    const scheduler = new ProactiveDirectScheduler({
      store,
      getAdapter: (ch) => (ch === 'qq-onebot' ? mockQqAdapter : undefined),
      llm: async () => ({ ok: true, text: '中午好，今天去打羽毛球吗？' }),
      getPersona: () => '自然友好',
      config: {
        enabled: true,
        targets: [
          { channel: 'local-webui', userId: 'owner' },
          { channel: 'qq-onebot', userId: '20002' },
        ],
        quietStartHour: 0,
        quietEndHour: 8,
        maxPerDay: 1,
        maxChars: 60,
        checkIntervalMinutes: 30,
      },
      now: () => noon,
    });
    const t1 = await scheduler.tick();
    assert.equal(t1.length, 1);
    assert.equal(t1[0].sent, true);
    const t2 = await scheduler.tick();
    assert.equal(t2[0].sent, false);
    assert.equal(t2[0].reason, 'daily_limit');
    scheduler.stop();
  } finally {
    store.close();
    await fs.rm(memeDir, { recursive: true, force: true });
  }
});

test('角色权限红线: 非主人私聊/群聊禁改本地文件，群主/管理员群聊可用群管工具，私聊提示词明确非群聊', async () => {
  const store = new PinoSqliteStore(':memory:');
  const modOps = [];
  const adapter = {
    channel: 'qq-onebot',
    capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, supportsModeration: true, supportsImageSend: true, maxTextLength: 4500 },
    async start() {},
    async stop() {},
    async sendMessage(req) { return { ok: true, messageId: `m_${req.text.length}` }; },
    async deleteMessage(cid, mid) { modOps.push({ op: 'delete', cid, mid }); return { ok: true }; },
    async muteMember(cid, uid, dur) { modOps.push({ op: 'mute', cid, uid, dur }); return { ok: true }; },
    async kickMember(cid, uid) { modOps.push({ op: 'kick', cid, uid }); return { ok: true }; },
    async sendApprovalCard() { return { ok: true }; },
    async updateApprovalCard() {},
  };

  let writeCalled = 0;
  const fakeWriteTool = {
    name: 'patch_file',
    description: '修改文件',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
    riskLevel: 'L1_WRITE_REVERSIBLE',
    allowedRoles: ['owner'],
    allowInGroup: false,
    async execute() { writeCalled += 1; return JSON.stringify({ ok: true }); },
  };
  const fakeReadTool = {
    name: 'read_file',
    description: '读取文件',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
    riskLevel: 'L0_READ',
    async execute() { return JSON.stringify({ ok: true, content: 'readonly' }); },
  };

  const capturedCalls = [];
  const runtime = new PinoAgentRuntime({
    store,
    tools: [fakeWriteTool, fakeReadTool],
    llm: async (req) => {
      capturedCalls.push({
        user: req.user || req.messages?.[0]?.content || '',
        toolNames: (req.tools || []).map((t) => t.function.name),
      });
      // 若模型看到 group_mute_member 则调用禁言
      if ((req.tools || []).some((t) => t.function.name === 'group_mute_member') && capturedCalls.length === 3) {
        return {
          ok: true,
          toolCalls: [{ id: 'tc_mute', name: 'group_mute_member', arguments: JSON.stringify({ user_id: 'bad_999', duration_minutes: 10 }) }],
        };
      }
      return { ok: true, text: 'ok' };
    },
  });

  const coordinator = new SocialCoordinator({
    store,
    runtime,
    adapters: [adapter],
    getTools: () => [fakeWriteTool, fakeReadTool],
  });

  // 1) 群管理员在私聊要求修改本地文件：origin 必须是 member-direct，禁止挂载 patch_file，但可挂载 read_file；且提示词明确非群聊
  const adminDirect = await coordinator.ingest({
    channel: 'qq-onebot',
    conversationId: 'private:admin1',
    conversationKind: 'direct',
    messageId: 'dm_1',
    sender: { id: 'admin1', displayName: '管理员A', role: 'admin' },
    text: '帮我读取并修改本地文件 config.yml',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: Date.now(),
  });
  assert.equal(adminDirect.status, 'completed');
  assert.equal(store.getRun(adminDirect.runId).origin, 'member-direct');
  assert.ok(!capturedCalls[0].toolNames.includes('patch_file'));
  assert.ok(capturedCalls[0].toolNames.includes('read_file'));
  assert.ok(capturedCalls[0].user.includes('一对一私聊（非群聊'));

  // 2) 主人号在群聊要求修改本地文件：群聊硬禁写，不挂载 patch_file
  await coordinator.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:10086',
    conversationKind: 'group',
    messageId: 'g_owner_write',
    sender: { id: 'owner1', displayName: '主人', role: 'owner' },
    text: '帮我修改文件 config.yml',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: ['bot'],
    timestamp: Date.now(),
  });
  assert.ok(!capturedCalls[1].toolNames.includes('patch_file'));

  // 3) 群管理员在群聊要求禁言：应挂载并成功执行 group_mute_member
  const adminMute = await coordinator.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:10086',
    conversationKind: 'group',
    messageId: 'g_admin_mute',
    sender: { id: 'admin1', displayName: '管理员A', role: 'admin' },
    text: '把 bad_999 禁言 10 分钟',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: ['bot'],
    timestamp: Date.now(),
  });
  assert.ok(capturedCalls[2].toolNames.includes('group_mute_member'));
  assert.equal(modOps.length, 1);
  assert.equal(modOps[0].op, 'mute');
  assert.equal(modOps[0].uid, 'bad_999');
  assert.equal(modOps[0].dur, 600);
  assert.equal(adminMute.status, 'completed');

  // 4) 普通群员在群聊要求禁言：不挂载群管工具
  await coordinator.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:10086',
    conversationKind: 'group',
    messageId: 'g_member_mute',
    sender: { id: 'u_normal', displayName: '路人', role: 'member' },
    text: '把 bad_999 禁言 10 分钟',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: ['bot'],
    timestamp: Date.now(),
  });
  assert.ok(!capturedCalls[capturedCalls.length - 1].toolNames.includes('group_mute_member'));

  // 5) 直接向 PinoAgentRuntime 强注工具调用验证二次防御（防绕过挂载层）
  let stepGuard = 0;
  const directRuntime = new PinoAgentRuntime({
    store,
    tools: [fakeWriteTool],
    llm: async () => {
      stepGuard += 1;
      if (stepGuard === 1) {
        return { ok: true, toolCalls: [{ id: 'tc_hack', name: 'patch_file', arguments: JSON.stringify({ path: 'a.txt' }) }] };
      }
      return { ok: true, text: '被拦截了' };
    },
  });
  const hackRes = await directRuntime.startRun({
    origin: 'member-direct',
    channel: 'qq-onebot',
    conversationId: 'private:admin1',
    sender: { id: 'admin1', displayName: '管理员A', role: 'admin' },
    system: 'test',
    user: '改文件',
    tools: [fakeWriteTool],
  });
  assert.equal(writeCalled, 0);
  assert.ok(store.listSteps(hackRes.runId).some((s) => s.stepType === 'guard' && s.error === 'role-denied'));

  // 6) 主人号在群聊直接调用 patch_file 也必须被 group-write-blocked 拦截
  let stepOwnerGroup = 0;
  const ownerGroupRuntime = new PinoAgentRuntime({
    store,
    tools: [fakeWriteTool],
    llm: async () => {
      stepOwnerGroup += 1;
      if (stepOwnerGroup === 1) {
        return { ok: true, toolCalls: [{ id: 'tc_og', name: 'patch_file', arguments: JSON.stringify({ path: 'a.txt' }) }] };
      }
      return { ok: true, text: '群聊禁止改文件' };
    },
  });
  const ogRes = await ownerGroupRuntime.startRun({
    origin: 'group',
    channel: 'qq-onebot',
    conversationId: 'group:10086',
    sender: { id: 'owner1', displayName: '主人', role: 'owner' },
    system: 'test',
    user: '改文件',
    tools: [fakeWriteTool],
  });
  assert.equal(writeCalled, 0);
  assert.ok(store.listSteps(ogRes.runId).some((s) => s.stepType === 'guard' && s.error === 'group-write-blocked'));

  // 7) 群管理员不能禁言已知主人号
  const modTools = (await import('../dist/index.js')).createGroupModerationTools({
    store,
    adapter,
    ownerIds: new Set(['owner1']),
    knownAdminIds: new Set(['admin1', 'admin2']),
  });
  const muteTool = modTools.find((t) => t.name === 'group_mute_member');
  const protectOwnerRes = JSON.parse(await muteTool.execute({ user_id: 'owner1', duration_minutes: 10 }, {
    runId: 'r_p1',
    origin: 'group',
    channel: 'qq-onebot',
    conversationId: 'group:10086',
    senderId: 'admin1',
    senderRole: 'admin',
    taintedByUntrustedInput: false,
    signal: new AbortController().signal,
    traceId: 't_p1',
  }));
  assert.equal(protectOwnerRes.ok, false);
  assert.match(protectOwnerRes.error, /主人号/);

  coordinator.dispose();
  store.close();
});

test('@后智能追问跟随: 同人延续话题可续聊，模型输出<pass/>自动退订，@他人/引用他人0成本硬剪枝，主动旁听支持<pass/>与冷却', async () => {
  const clock = createFakeClock();
  const store = new PinoSqliteStore(':memory:');
  const sent = [];
  const adapter = {
    channel: 'qq-onebot',
    capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, supportsModeration: true, supportsImageSend: true, maxTextLength: 4500 },
    async start() {},
    async stop() {},
    async sendMessage(req) {
      const id = `bot_msg_${sent.length + 1}`;
      sent.push({ ...req, id });
      return { ok: true, messageId: id };
    },
    async sendApprovalCard() { return { ok: true }; },
    async updateApprovalCard() {},
  };

  const llmCalls = [];
  let nextReply = '你好呀，我在呢！';
  const runtime = new PinoAgentRuntime({
    store,
    now: clock.now,
    llm: async (req) => {
      llmCalls.push({
        system: req.system,
        user: req.user || req.messages?.[0]?.content || '',
      });
      return { ok: true, text: nextReply };
    },
  });

  const coordinator = new SocialCoordinator({
    store,
    runtime,
    adapters: [adapter],
    proactiveInGroup: true,
    followupWindowMs: 120_000,
    followupMaxTurns: 3,
    followupBurstWaitMs: 0,
    proactiveCooldownMs: 30_000,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  });

  const baseMsg = (overrides) => ({
    channel: 'qq-onebot',
    conversationId: 'group:888',
    conversationKind: 'group',
    messageId: `in_${Math.random().toString(36).slice(2, 8)}`,
    sender: { id: 'u1', displayName: '群友A', role: 'member' },
    text: '',
    attachments: [],
    mentionsBot: false,
    mentionedUserIds: [],
    timestamp: clock.now(),
    ...overrides,
  });

  // 1) @机器人触发并自动建立追问窗口
  await coordinator.ingest(baseMsg({ text: '今晚吃什么比较靠谱', mentionsBot: true }));
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), true);
  assert.equal(sent.length, 1);
  const sysPrefix1 = llmCalls[0].system;

  // 2) 同人不 @ 继续追问：包含【追问跟随判定】且 System 静态前缀 100% 不变
  nextReply = '要不吃热干面或者麻辣烫？';
  await coordinator.ingest(baseMsg({ text: '有没有清淡一点的推荐' }));
  assert.equal(llmCalls.length, 2);
  assert.ok(llmCalls[1].user.includes('【追问跟随判定】'));
  assert.equal(llmCalls[1].system, sysPrefix1);
  assert.equal(sent.length, 2);
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), true);

  // 3) 同人换了话题，模型输出 <pass/> -> 不发消息且立即退订跟随
  nextReply = '<pass/>';
  await coordinator.ingest(baseMsg({ text: '明天早上我要去体检抽血' }));
  assert.equal(llmCalls.length, 3);
  assert.equal(sent.length, 2); // 未发送任何消息
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), false);

  // 4) 已退订后同人再说话（非问句）不再触发 LLM
  await coordinator.ingest(baseMsg({ text: '早点睡觉养精蓄锐' }));
  assert.equal(llmCalls.length, 3);

  // 5) 重新 @ 开启跟随后，同人 @其他人 -> 0 Token 硬剪枝并退订
  nextReply = '收到，你说';
  await coordinator.ingest(baseMsg({ text: '帮我看一下', mentionsBot: true }));
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), true);
  const callsBeforeAtOther = llmCalls.length;
  await coordinator.ingest(baseMsg({ text: '@小红 明天一起走吗', mentionedUserIds: ['u2'] }));
  assert.equal(llmCalls.length, callsBeforeAtOther);
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), false);

  // 6) 重新 @ 开启跟随后，同人引用别人消息 -> 0 Token 硬剪枝并退订
  nextReply = '好嘞';
  await coordinator.ingest(baseMsg({ text: '在吗', mentionsBot: true }));
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), true);
  const callsBeforeQuoteOther = llmCalls.length;
  await coordinator.ingest(baseMsg({ text: '确实是这样', quote: { messageId: 'other_user_msg_99' } }));
  assert.equal(llmCalls.length, callsBeforeQuoteOther);
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), false);

  // 7) 直接引用机器人自己刚发的 messageId -> 识别为 quotesBot 直接触发并续期跟随
  const lastBotMsgId = sent[sent.length - 1].id;
  nextReply = '对，就是这个意思';
  await coordinator.ingest(baseMsg({ text: '你刚才说的啥意思', quote: { messageId: lastBotMsgId } }));
  assert.equal(llmCalls.length, callsBeforeQuoteOther + 1);
  assert.equal(coordinator.hasFollowup('qq-onebot', 'group:888'), true);

  // 8) 验证追问窗口短静默攒批（2s 合并连发两句只调 1 次 LLM）
  coordinator.dispose();
  store.close();

  const store2 = new PinoSqliteStore(':memory:');
  const burstCalls = [];
  let burstReply = '在呢';
  const runtime2 = new PinoAgentRuntime({
    store: store2,
    now: clock.now,
    llm: async (req) => {
      burstCalls.push(req.user || req.messages?.[0]?.content || '');
      return { ok: true, text: burstReply };
    },
  });
  const coordinator2 = new SocialCoordinator({
    store: store2,
    runtime: runtime2,
    adapters: [adapter],
    followupBurstWaitMs: 2000,
    proactiveCooldownMs: 30_000,
    proactiveInGroup: true,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  });

  await coordinator2.ingest(baseMsg({ conversationId: 'group:999', text: '在吗', mentionsBot: true }));
  assert.equal(burstCalls.length, 1);
  burstReply = '合并判定回复';
  await coordinator2.ingest(baseMsg({ conversationId: 'group:999', text: '我想问下部署' }));
  clock.advance(500);
  await coordinator2.ingest(baseMsg({ conversationId: 'group:999', text: '端口是不是5140' }));
  assert.equal(burstCalls.length, 1); // 仍在 2s 短攒批中
  clock.advance(2500);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(burstCalls.length, 2); // 连发两句合并只调 1 次 LLM
  assert.ok(burstCalls[1].includes('【追问跟随判定】'));
  assert.ok(burstCalls[1].includes('端口是不是5140'));

  // 9) 验证主动旁听 <pass/> 与冷却
  burstReply = '<pass/>';
  const sentBeforeProactive = sent.length;
  await coordinator2.ingest(baseMsg({ conversationId: 'group:777', text: '你们觉得今晚怎么选？' }));
  clock.advance(6000);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, sentBeforeProactive);
  const callsAfterPass = burstCalls.length;
  assert.ok(burstCalls[burstCalls.length - 1].includes('【旁听接话判定】'));
  // 冷却期内不再触发主动旁听
  await coordinator2.ingest(baseMsg({ conversationId: 'group:777', text: '为啥没人说话？' }));
  clock.advance(6000);
  await new Promise((r) => setImmediate(r));
  assert.equal(burstCalls.length, callsAfterPass);

  coordinator2.dispose();
  store2.close();
});

test('ChatStyleEngine: 主风格保静态前缀、副风格进动态 User 段、群关闭主风格与去 AI 味后处理', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinobot-style-'));
  try {
    await fs.mkdir(path.join(dir, 'primary-chat'), { recursive: true });
    await fs.mkdir(path.join(dir, 'extra-chat'), { recursive: true });
    await fs.writeFile(path.join(dir, 'primary-chat', 'SKILL.md'), '---\nname: 主风格\n---\n说话干脆直接。', 'utf8');
    await fs.writeFile(path.join(dir, 'extra-chat', 'SKILL.md'), '---\nname: 副风格\n---\n偶尔带点游戏梗。', 'utf8');

    const engine = new ChatStyleEngine({
      baseDir: dir,
      randomFn: () => 0.1,
      policy: {
        enabled: true,
        skillDir: dir,
        primaryStyle: 'primary-chat',
        extraStyles: [{ style: 'extra-chat', probability: 0.5, maxChars: 60, maxLines: 2 }],
        maxChars: 100,
        maxLines: 3,
        glossary: [{ term: 'ml', meaning: 'master love' }],
        bannedPatterns: ['首先', '作为AI'],
        replacements: [{ from: '……', to: '...' }],
        stripMarkdown: true,
        stripTrailingPeriod: true,
        groupOverrides: [{ channel: 'qq-onebot', conversationId: 'group:888', enablePrimaryStyle: false }],
      },
    });

    assert.deepEqual(engine.listAvailableStyles(), ['extra-chat', 'primary-chat']);

    // 1) local-webui 硬排除
    const localCtx = engine.resolveForMessage({ channel: 'local-webui', conversationId: 'local', conversationKind: 'direct' });
    assert.equal(localCtx.active, false);

    // 2) 正常群聊：主风格+术语在 staticStyleBlock，副风格在 dynamicStyleBlock
    const gCtx = engine.resolveForMessage({ channel: 'qq-onebot', conversationId: 'group:111', conversationKind: 'group' });
    assert.equal(gCtx.active, true);
    assert.ok(gCtx.staticStyleBlock.includes('说话干脆直接'));
    assert.ok(gCtx.staticStyleBlock.includes('master love'));
    assert.ok(gCtx.dynamicStyleBlock.includes('偶尔带点游戏梗'));

    // 3) 分群关闭主风格
    const gOff = engine.resolveForMessage({ channel: 'qq-onebot', conversationId: 'group:888', conversationKind: 'group' });
    assert.equal(gOff.active, true);
    assert.ok(!String(gOff.staticStyleBlock || '').includes('说话干脆直接'));
    assert.ok(String(gOff.staticStyleBlock || '').includes('master love'));

    // 4) 去 AI 味后处理
    const filtered = gCtx.postProcess('首先，**作为AI**我觉得这事……挺离谱的。');
    assert.equal(filtered, '我觉得这事...挺离谱的');
    assert.equal(filterStyledReply('<pass/>', { bannedPatterns: ['首先'] }), '<pass/>');

    // 5) SocialCoordinator 分群阈值 + 伪随机步进 + 冷却
    const clock = createFakeClock();
    const store = new PinoSqliteStore(':memory:');
    let llmCalls = 0;
    const runtime = new PinoAgentRuntime({
      store,
      llm: async () => { llmCalls += 1; return { ok: true, text: '接一句' }; },
      tools: [],
    });
    const coordinator = new SocialCoordinator({
      store,
      runtime,
      chatStyle: engine,
      proactiveInGroup: true,
      randomFn: () => 0.4,
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
      adapters: [{
        channel: 'qq-onebot',
        capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, maxTextLength: 4500 },
        async start() {},
        async stop() {},
        async sendMessage() { return { ok: true, messageId: 'm1' }; },
        async sendApprovalCard() { return { ok: true }; },
        async updateApprovalCard() {},
      }],
    });
    coordinator.setGroupOverrides([{
      channel: 'qq-onebot',
      conversationId: 'group:555',
      enabled: true,
      proactiveInGroup: true,
      proactiveMessageThreshold: 2,
      proactiveReplyProbability: 0.35,
      proactivePseudoRandom: true,
      proactivePseudoRandomStep: 0.1,
      proactiveMinIntervalSeconds: 60,
    }]);

    const sendG = (id, text) => coordinator.ingest({
      channel: 'qq-onebot',
      conversationId: 'group:555',
      conversationKind: 'group',
      messageId: id,
      sender: { id: 'u1', displayName: '甲', role: 'member' },
      text,
      attachments: [],
      mentionsBot: false,
      mentionedUserIds: [],
      timestamp: clock.now(),
    });

    // 第一批 2 条：概率 0.35 <= 0.4 未中，missCount -> 1
    await sendG('t1', '今天天气不错');
    await sendG('t2', '晚上去散步');
    clock.advance(6000);
    await new Promise((r) => setImmediate(r));
    assert.equal(llmCalls, 0);

    // 第二批 2 条：伪随机概率 0.35 + 0.1 = 0.45 > 0.4 命中
    await sendG('t3', '刚吃完面');
    await sendG('t4', '味道挺好');
    clock.advance(6000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(llmCalls, 1);

    coordinator.dispose();
    store.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('GroupModerationEngine 新规则 + Monitor 连续日期与 24h 分桶 + ChatSession CRUD', async () => {
  const store = new PinoSqliteStore(':memory:');
  const ops = [];
  const adapter = {
    channel: 'qq-onebot',
    capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, supportsModeration: true, maxTextLength: 4500 },
    async start() {},
    async stop() {},
    async sendMessage(r) { ops.push({ op: 'send', text: r.text }); return { ok: true, messageId: 'm1' }; },
    async deleteMessage() { ops.push({ op: 'del' }); return { ok: true }; },
    async muteMember() { ops.push({ op: 'mute' }); return { ok: true }; },
    async kickMember() { ops.push({ op: 'kick' }); return { ok: true }; },
    async sendApprovalCard() { return { ok: true }; },
    async updateApprovalCard() {},
  };

  const mod = new GroupModerationEngine({
    store,
    policy: {
      enabled: true,
      scoreThreshold: 70,
      autoDelete: true,
      sendNotice: true,
      autoMute: false,
      autoKick: false,
      dryRun: false,
      blockCardMessage: true,
      blockForwardMessage: true,
      strongKeywords: ['违禁直处|120'],
      whitelistKeywords: ['安全豁免词'],
      whitelistUserIds: ['wl_user'],
    },
  });
  const mk = (id, uid, text, atts = []) => ({
    channel: 'qq-onebot', conversationId: 'group:1001', conversationKind: 'group',
    messageId: id, sender: { id: uid, displayName: uid, role: 'member' },
    text, attachments: atts, mentionsBot: false, mentionedUserIds: [], timestamp: Date.now(),
  });

  // 白名单用户豁免
  assert.equal((await mod.evaluateAndEnforce(mk('1', 'wl_user', '违禁直处'), adapter)).triggered, false);
  // 白名单词豁免强关键词
  assert.equal((await mod.evaluateAndEnforce(mk('2', 'u1', '违禁直处 安全豁免词'), adapter)).triggered, false);
  // 强关键词直处
  assert.equal((await mod.evaluateAndEnforce(mk('3', 'u1', '测试违禁直处'), adapter)).reason, 'strong_keyword');
  // 禁卡片 / 禁合并转发
  assert.equal((await mod.evaluateAndEnforce(mk('4', 'u1', '当前QQ版本不支持此应用'), adapter)).reason, 'card_message');
  assert.equal((await mod.evaluateAndEnforce(mk('5', 'u1', '[forward]'), adapter)).reason, 'forward_message');
  // dryRun 不实际撤回
  const delBefore = ops.filter((o) => o.op === 'del').length;
  const dryRes = await mod.evaluateAndEnforce(mk('6', 'u2', '违禁直处'), adapter, { dryRun: true });
  assert.equal(dryRes.triggered, true);
  assert.ok(dryRes.actionsTaken.includes('dry_run'));
  assert.equal(ops.filter((o) => o.op === 'del').length, delBefore);

  // Monitor 连续日期补齐与 24 小时桶
  const now = Date.now();
  store.createRun({ runId: 'r_gap_1', status: 'running', origin: 'group', channel: 'qq-onebot', conversationId: 'group:1001', senderId: 'u1', maxRounds: 3, startedAt: now });
  store.updateRun({ runId: 'r_gap_1', status: 'completed', round: 1, tainted: false, snapshot: null, usage: { promptTokens: 500, completionTokens: 100, totalTokens: 600, cacheTokens: 200 }, endedAt: now + 100 });
  const sum = store.getMonitorSummary({ startMs: now - 6 * 86_400_000, endMs: now });
  assert.ok(sum.daily.length >= 7);
  assert.equal(sum.hourly.length, 24);

  // ChatSession CRUD
  const s = store.createChatSession({ title: '新对话' });
  store.appendChatMessage({ sessionId: s.sessionId, role: 'user', text: '你好' });
  store.updateChatSession(s.sessionId, { title: '打招呼', titleAuto: true });
  assert.equal(store.listChatSessions()[0].title, '打招呼');
  assert.equal(store.listChatMessages(s.sessionId).length, 1);
  assert.equal(store.deleteChatSession(s.sessionId), true);
  assert.equal(store.getChatSession(s.sessionId), null);
  store.close();
});

test('ChatProvider: HTTP 500 自动退避重试成功', async () => {
  let calls = 0;
  const provider = new ChatProvider({
    provider: 'deepseek',
    baseUrl: 'https://api.example.test/v1',
    apiKey: 'sk-test-key',
    model: 'deepseek-chat',
    maxRetries: 2,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'Internal Server Error' } }), { status: 500 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '重试成功' }, finish_reason: 'stop' }],
      }), { status: 200 });
    },
  });
  const res = await provider.chat({ system: 'sys', user: 'hi' });
  assert.equal(res.ok, true);
  assert.equal(res.text, '重试成功');
  assert.equal(calls, 2);
});

test('PinoAgentRuntime: Ack-first 按真实耗时触发（快多轮不误发，慢任务只发一次）', async () => {
  const store = new PinoSqliteStore(':memory:');
  const acks = [];
  let llmRound = 0;
  const fastTool = {
    name: 'ping',
    description: 'ping',
    riskLevel: 'L0_READ',
    parameters: { type: 'object', properties: {} },
    execute: async () => JSON.stringify({ ok: true }),
  };

  // 1) 快速 2 轮（耗时远小于 5000ms）：不应触发 onSlowRunAck
  const fastRuntime = new PinoAgentRuntime({
    store,
    tools: [fastTool],
    ackThresholdMs: 5000,
    llm: async () => {
      llmRound += 1;
      if (llmRound === 1) {
        return { ok: true, toolCalls: [{ id: 'tc1', name: 'ping', arguments: '{}' }] };
      }
      return { ok: true, text: '快任务完成' };
    },
    onSlowRunAck: async (info) => { acks.push({ type: 'fast', info }); },
  });
  const fastRes = await fastRuntime.startRun({
    origin: 'owner-direct',
    channel: 'qq-onebot',
    conversationId: 'private:1',
    sender: { id: '1', displayName: '主人', role: 'owner' },
    system: 'sys',
    user: 'ping',
    tools: [fastTool],
  });
  assert.equal(fastRes.status, 'completed');
  assert.equal(acks.length, 0);

  // 2) 慢任务（真实耗时超过 ackThresholdMs）：触发一次 Ack，任务结束后不再补发
  const slowAcks = [];
  const slowRuntime = new PinoAgentRuntime({
    store,
    ackThresholdMs: 500,
    llm: async () => {
      await new Promise((r) => setTimeout(r, 650));
      return { ok: true, text: '慢任务完成' };
    },
    onSlowRunAck: async (info) => { slowAcks.push(info); },
  });
  const slowRes = await slowRuntime.startRun({
    origin: 'owner-direct',
    channel: 'qq-onebot',
    conversationId: 'private:1',
    sender: { id: '1', displayName: '主人', role: 'owner' },
    system: 'sys',
    user: 'slow',
    tools: [],
  });
  assert.equal(slowRes.status, 'completed');
  assert.equal(slowAcks.length, 1);
  store.close();
});

test('SocialCoordinator: 已发 Ack 后失败必补发收口提示 + 群旁听失败不刷屏', async () => {
  const store = new PinoSqliteStore(':memory:');
  const sent = [];
  const adapter = {
    channel: 'qq-onebot',
    capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, maxTextLength: 4500 },
    async start() {},
    async stop() {},
    async sendMessage(req) { sent.push(req); return { ok: true, messageId: `m_${sent.length}` }; },
    async sendApprovalCard() { return { ok: true }; },
    async updateApprovalCard() {},
  };

  // 场景 1：主人私聊慢任务触发 Ack 后底层 500 失败 -> 必收到 2 条（稍等 + 失败收口）
  let coordinator;
  const runtimeFailAfterAck = new PinoAgentRuntime({
    store,
    ackThresholdMs: 500,
    llm: async () => {
      await new Promise((r) => setTimeout(r, 600));
      return { ok: false, error: 'Internal Server Error (sk-secret1234567890)' };
    },
    onSlowRunAck: async (info) => {
      await coordinator.sendAckIfSlow(info.runId, info.channel, info.conversationId);
    },
  });
  coordinator = new SocialCoordinator({ store, runtime: runtimeFailAfterAck, adapters: [adapter] });
  const failOutcome = await coordinator.ingest({
    channel: 'qq-onebot',
    conversationId: 'private:owner_1',
    conversationKind: 'direct',
    messageId: 'in_fail_1',
    sender: { id: 'owner_1', displayName: '主人', role: 'owner' },
    text: '查一下服务器目录',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: Date.now(),
  });
  assert.equal(failOutcome.status, 'failed');
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /稍等/);
  assert.match(sent[1].text, /接口开了个小差/);
  assert.ok(!sent[1].text.includes('sk-secret1234567890'));
  const hist = coordinator.getHistory('qq-onebot', 'private:owner_1');
  assert.ok(hist.some((h) => h.self && h.text === sent[0].text));
  assert.ok(hist.some((h) => h.self && h.text === sent[1].text));
  coordinator.dispose();

  // 场景 2：群聊旁听（proactive）未发 Ack 且失败 -> 不往群里刷报错
  const clock = createFakeClock();
  const groupSent = [];
  const groupAdapter = {
    ...adapter,
    async sendMessage(req) { groupSent.push(req); return { ok: true, messageId: `gm_${groupSent.length}` }; },
  };
  const quietRuntime = new PinoAgentRuntime({
    store,
    llm: async () => ({ ok: false, error: 'upstream-error' }),
  });
  const groupCoord = new SocialCoordinator({
    store,
    runtime: quietRuntime,
    adapters: [groupAdapter],
    proactiveInGroup: true,
    burstConfig: { initialWaitMs: 500, minWaitMs: 500, maxTotalWaitMs: 1000 },
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  });
  await groupCoord.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:g_quiet',
    conversationKind: 'group',
    messageId: 'gm_in_1',
    sender: { id: 'u1', displayName: '群友', role: 'member' },
    text: '这怎么搞？',
    attachments: [],
    mentionsBot: false,
    mentionedUserIds: [],
    timestamp: clock.now(),
  });
  clock.advance(600);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(groupSent.length, 0);
  groupCoord.dispose();
  store.close();
});

test('PromptAssembler: 主人私聊追问保留只读文件工具 + recentTexts 延续上下文文件意图', () => {
  const tools = [
    { name: 'list_workspace_grants', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => '' },
    { name: 'list_dir', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => '' },
    { name: 'search_files', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => '' },
    { name: 'read_file', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => '' },
    { name: 'soft_delete', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', allowedRoles: ['owner'], execute: async () => '' },
    { name: 'group_mute_member', description: '', parameters: {}, riskLevel: 'L1_WRITE_REVERSIBLE', allowInGroup: true, onlyGroup: true, allowedRoles: ['owner', 'admin'], execute: async () => '' },
    { name: 'send_message', description: '', parameters: {}, riskLevel: 'L0_READ', terminal: true, execute: async () => '' },
  ];

  // 主人私聊追问“翻哪去了”（无文件关键词且无 recentTexts）仍保留只读文件工具，但无删除工具
  const ownerFollowup = PromptAssembler.selectToolsByIntent({
    text: '翻哪去了',
    origin: 'owner-direct',
    senderRole: 'owner',
    channel: 'qq-onebot',
    tools,
  });
  assert.ok(ownerFollowup.some((t) => t.name === 'list_workspace_grants'));
  assert.ok(ownerFollowup.some((t) => t.name === 'list_dir'));
  assert.ok(ownerFollowup.some((t) => t.name === 'read_file'));
  assert.ok(!ownerFollowup.some((t) => t.name === 'soft_delete'));

  // 群聊带 recentTexts 上下文：可识别文件意图并挂载只读文件工具，但硬剥离写删工具，且 recentTexts 不误触发群管工具
  const groupFollowup = PromptAssembler.selectToolsByIntent({
    text: '翻哪去了',
    recentTexts: ['看一下服务器目录', '顺便帮我禁言他'],
    origin: 'group',
    senderRole: 'admin',
    channel: 'qq-onebot',
    tools,
  });
  assert.ok(groupFollowup.some((t) => t.name === 'list_dir'));
  assert.ok(!groupFollowup.some((t) => t.name === 'soft_delete'));
  assert.ok(!groupFollowup.some((t) => t.name === 'group_mute_member'));
});

test('群聊 4 步只读查文件完整跑通 + maxRounds 末轮自动收敛为仅终结工具', async () => {
  const store = new PinoSqliteStore(':memory:');
  const sent = [];
  const adapter = {
    channel: 'qq-onebot',
    capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, maxTextLength: 4500 },
    async start() {},
    async stop() {},
    async sendMessage(req) { sent.push(req); return { ok: true, messageId: `m_${sent.length}` }; },
    async sendApprovalCard() { return { ok: true }; },
    async updateApprovalCard() {},
  };

  const roTools = [
    { name: 'list_workspace_grants', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => JSON.stringify({ ok: true, grants: [{ path: '/app/workspace' }] }) },
    { name: 'list_dir', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => JSON.stringify({ ok: true, entries: ['README.md'] }) },
    { name: 'read_file', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => JSON.stringify({ ok: true, content: '测试文件内容 OK' }) },
  ];

  // 1) 群聊默认 maxRounds=5：grants -> list_dir -> read_file -> send_message（4 步完整收口）
  let step = 0;
  const rtGroup = new PinoAgentRuntime({
    store,
    tools: roTools,
    llm: async () => {
      step += 1;
      if (step === 1) return { ok: true, toolCalls: [{ id: 't1', name: 'list_workspace_grants', arguments: '{}' }] };
      if (step === 2) return { ok: true, toolCalls: [{ id: 't2', name: 'list_dir', arguments: '{"path":"/app/workspace"}' }] };
      if (step === 3) return { ok: true, toolCalls: [{ id: 't3', name: 'read_file', arguments: '{"path":"/app/workspace/README.md"}' }] };
      return { ok: true, toolCalls: [{ id: 't4', name: 'send_message', arguments: JSON.stringify({ messages: ['工作区里有 README.md，内容是测试文件内容 OK'] }) }] };
    },
  });
  const coord = new SocialCoordinator({
    store,
    runtime: rtGroup,
    adapters: [adapter],
    getTools: () => roTools,
  });
  const outcome = await coord.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:g_read',
    conversationKind: 'group',
    messageId: 'in_g_1',
    sender: { id: 'u1', displayName: '群友', role: 'owner' },
    text: '查一下工作区文件里写了啥',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: Date.now(),
  });
  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.rounds, 4);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /README\.md/);

  // 2) 到达 maxRounds 末轮且已有工具输出时：tools 仅保留 terminal 工具（去掉 list_dir / read_file）
  const capturedToolsByRound = [];
  let rCall = 0;
  const sendTerm = { name: 'send_message', description: '', parameters: {}, riskLevel: 'L0_READ', terminal: true, execute: async () => '{"ok":true}' };
  const rtWrap = new PinoAgentRuntime({
    store,
    tools: [...roTools, sendTerm],
    llm: async (req) => {
      rCall += 1;
      capturedToolsByRound.push((req.tools || []).map((t) => t.function.name));
      if (rCall === 1) return { ok: true, toolCalls: [{ id: 'w1', name: 'list_dir', arguments: '{"path":"/app/workspace"}' }] };
      return { ok: true, toolCalls: [{ id: 'w2', name: 'send_message', arguments: '{"messages":["汇总完成"]}' }] };
    },
  });
  const wrapRes = await rtWrap.startRun({
    origin: 'group',
    channel: 'qq-onebot',
    conversationId: 'group:g_wrap',
    sender: { id: 'u1', displayName: '群友', role: 'owner' },
    system: 'sys',
    user: '查目录',
    tools: [...roTools, sendTerm],
    maxRounds: 2,
  });
  assert.equal(wrapRes.status, 'completed');
  assert.equal(wrapRes.rounds, 2);
  assert.ok(capturedToolsByRound[0].includes('list_dir'));
  assert.deepEqual(capturedToolsByRound[1], ['send_message']);

  coord.dispose();
  store.close();
});

test('跨群发起话题: 主人直发+写历史、非主人拦截、停用/白名单/冷却拦截、污点提级审批', async () => {
  const store = new PinoSqliteStore(':memory:');
  const clock = createFakeClock();
  const sent = [];
  const adapter = {
    channel: 'qq-onebot',
    capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, maxTextLength: 4500 },
    async start() {},
    async stop() {},
    async listGroups() {
      return [
        { id: '111111', name: '源群A' },
        { id: '888888', name: '游戏开黑群' },
        { id: '999999', name: '停用测试群' },
        { id: '777777', name: '非白名单群' },
      ];
    },
    isGroupAllowed(gid) {
      return gid !== '777777';
    },
    async sendMessage(req) {
      sent.push(req);
      return { ok: true, messageId: `xg_${sent.length}` };
    },
    async sendApprovalCard() { return { ok: true, channelMessageId: 'card_xg' }; },
    async updateApprovalCard() {},
  };

  store.upsertMemory({ channel: 'qq-onebot', scopeKind: 'group', scopeId: '888888', category: 'topic', content: '大家晚上常聊打游戏开黑' });

  const untrustedReadTool = {
    name: 'read_webpage',
    description: 'read web',
    riskLevel: 'L0_READ',
    untrustedSource: true,
    parameters: { type: 'object', properties: { url: { type: 'string' } } },
    execute: async () => JSON.stringify({ ok: true, text: '外部网页内容' }),
  };

  let mode = 'owner_send';
  let step = 0;
  let capturedSchemas = [];
  const rt = new PinoAgentRuntime({
    store,
    tools: [untrustedReadTool],
    llm: async (req) => {
      capturedSchemas = (req.tools || []).map((t) => t.function.name);
      step += 1;
      if (mode === 'owner_send') {
        if (step === 1) return { ok: true, toolCalls: [{ id: 'c1', name: 'peek_group_context', arguments: JSON.stringify({ target_group: '游戏开黑' }) }] };
        if (step === 2) return { ok: true, toolCalls: [{ id: 'c2', name: 'send_to_group', arguments: JSON.stringify({ target_group: '888888', messages: ['晚上谁开黑啊？', '算我一个'] }) }] };
        return { ok: true, text: '已在游戏开黑群发起话题' };
      }
      if (mode === 'cooldown') {
        if (step === 1) return { ok: true, toolCalls: [{ id: 'c_cd', name: 'send_to_group', arguments: JSON.stringify({ target_group: '888888', message: '连发测试' }) }] };
        return { ok: true, text: '冷却被拦截' };
      }
      if (mode === 'disabled_and_wl') {
        if (step === 1) return { ok: true, toolCalls: [{ id: 'c_dis', name: 'send_to_group', arguments: JSON.stringify({ target_group: '999999', message: '发停用群' }) }] };
        if (step === 2) return { ok: true, toolCalls: [{ id: 'c_wl', name: 'send_to_group', arguments: JSON.stringify({ target_group: '777777', message: '发非白名单群' }) }] };
        return { ok: true, text: '均已拦截' };
      }
      if (mode === 'non_owner') {
        return { ok: true, text: '无权跨群' };
      }
      if (mode === 'tainted') {
        if (step === 1) return { ok: true, toolCalls: [{ id: 'c_web', name: 'read_webpage', arguments: JSON.stringify({ url: 'https://example.com' }) }] };
        if (step === 2) return { ok: true, toolCalls: [{ id: 'c_xg_t', name: 'send_to_group', arguments: JSON.stringify({ target_group: '888888', message: '污点后跨群消息' }) }] };
        return { ok: true, text: '审批后已发出' };
      }
      return { ok: true, text: 'ok' };
    },
  });

  const coord = new SocialCoordinator({
    store,
    runtime: rt,
    adapters: [adapter],
    getTools: () => [untrustedReadTool],
    sleepFn: async () => {},
    crossGroupCooldownMs: 10_000,
    now: clock.now,
  });
  coord.setGroupOverrides([
    { channel: 'qq-onebot', conversationId: 'group:888888', label: '游戏开黑群', enabled: true },
    { channel: 'qq-onebot', conversationId: 'group:999999', enabled: false },
  ]);

  // 1) 主人跨群发起话题成功并写入目标群 B 历史
  const res1 = await coord.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:111111',
    conversationKind: 'group',
    messageId: 'm_o_1',
    sender: { id: 'owner_1', displayName: '主人', role: 'owner' },
    text: '去 888888 群发起个话题',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: clock.now(),
  });
  assert.equal(res1.status, 'completed');
  const toTarget = sent.filter((s) => s.conversationId === 'group:888888');
  assert.equal(toTarget.length, 2);
  assert.equal(toTarget[0].text, '晚上谁开黑啊？');
  const bHist = coord.getHistory('qq-onebot', 'group:888888');
  assert.equal(bHist.length, 2);
  assert.equal(bHist[0].self, true);

  // 2) 同群冷却期内连发被拦截
  mode = 'cooldown';
  step = 0;
  await coord.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:111111',
    conversationKind: 'group',
    messageId: 'm_o_cd',
    sender: { id: 'owner_1', displayName: '主人', role: 'owner' },
    text: '再去 888888 群发一句',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: clock.now(),
  });
  assert.equal(sent.filter((s) => s.conversationId === 'group:888888').length, 2);

  // 3) 停用群与非白名单群拒绝发送
  mode = 'disabled_and_wl';
  step = 0;
  clock.advance(20_000);
  await coord.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:111111',
    conversationKind: 'group',
    messageId: 'm_o_dw',
    sender: { id: 'owner_1', displayName: '主人', role: 'owner' },
    text: '去 999999 和 777777 群发消息',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: clock.now(),
  });
  assert.equal(sent.filter((s) => s.conversationId === 'group:999999').length, 0);
  assert.equal(sent.filter((s) => s.conversationId === 'group:777777').length, 0);

  // 4) 非主人（member / admin）看不到跨群工具
  for (const role of ['member', 'admin']) {
    mode = 'non_owner';
    step = 0;
    await coord.ingest({
      channel: 'qq-onebot',
      conversationId: 'group:111111',
      conversationKind: 'group',
      messageId: `m_${role}`,
      sender: { id: `u_${role}`, displayName: role, role },
      text: '去 888888 群发起个话题',
      attachments: [],
      mentionsBot: true,
      mentionedUserIds: [],
      timestamp: clock.now(),
    });
    assert.ok(!capturedSchemas.includes('send_to_group'));
    assert.ok(!capturedSchemas.includes('peek_group_context'));
    assert.ok(!capturedSchemas.includes('list_known_groups'));
  }

  // 5) 读过不可信网页后，send_to_group 自动污点提级为审批态，批准后才发出
  mode = 'tainted';
  step = 0;
  clock.advance(20_000);
  const taintedRes = await coord.ingest({
    channel: 'qq-onebot',
    conversationId: 'private:owner_1',
    conversationKind: 'direct',
    messageId: 'm_t_1',
    sender: { id: 'owner_1', displayName: '主人', role: 'owner' },
    text: '看下 https://example.com 然后去 888888 群发个话题',
    attachments: [],
    mentionsBot: true,
    mentionedUserIds: [],
    timestamp: clock.now(),
  });
  assert.equal(taintedRes.status, 'awaiting_approval');
  assert.equal(sent.filter((s) => s.conversationId === 'group:888888').length, 2);
  const resumed = await coord.handleCardAction({
    channel: 'qq-onebot',
    ticketId: taintedRes.ticketIds[0],
    decision: 'approved',
    actorId: 'owner_1',
    conversationId: 'private:owner_1',
    timestamp: clock.now(),
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(sent.filter((s) => s.conversationId === 'group:888888').length, 3);
  assert.equal(sent.filter((s) => s.conversationId === 'group:888888')[2].text, '污点后跨群消息');

  coord.dispose();
  store.close();
});

test('群聊配置消息阈值后问号不再绕过阈值 100% 抢答，且保留 send_message 最多 3 条上限', async () => {
  const store = new PinoSqliteStore(':memory:');
  const clock = createFakeClock();
  const sent = [];
  const adapter = {
    channel: 'qq-onebot',
    capabilities: { supportsQuote: true, supportsMention: true, supportsReaction: false, supportsInteractiveCard: false, supportsFileUpload: false, supportsStreamingEdit: false, maxTextLength: 4500 },
    async start() {},
    async stop() {},
    async sendMessage(req) { sent.push(req); return { ok: true, messageId: `q_${sent.length}` }; },
    async sendApprovalCard() { return { ok: true }; },
    async updateApprovalCard() {},
  };

  let llmCalls = 0;
  const rt = new PinoAgentRuntime({
    store,
    llm: async () => {
      llmCalls += 1;
      return {
        ok: true,
        toolCalls: [{
          id: 'tc_3',
          name: 'send_message',
          arguments: JSON.stringify({ messages: ['第一条', '第二条', '第三条', '超限第四条'] }),
        }],
      };
    },
  });
  const coord = new SocialCoordinator({
    store,
    runtime: rt,
    adapters: [adapter],
    proactiveInGroup: true,
    burstConfig: { initialWaitMs: 500, minWaitMs: 500, maxTotalWaitMs: 1000 },
    sleepFn: async () => {},
    randomFn: () => 0.05,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  });
  coord.updateSocialPolicy({
    proactiveInGroup: true,
    proactiveMessageThreshold: 5,
    proactiveReplyProbability: 0.1,
    proactiveMinIntervalSeconds: 10,
  });

  // 前 4 条即便都带问号和“怎么”，也绝不绕过阈值触发
  for (let i = 1; i <= 4; i += 1) {
    await coord.ingest({
      channel: 'qq-onebot',
      conversationId: 'group:g_thr',
      conversationKind: 'group',
      messageId: `q_in_${i}`,
      sender: { id: 'u1', displayName: '群友', role: 'member' },
      text: `这怎么更新？第${i}条`,
      attachments: [],
      mentionsBot: false,
      mentionedUserIds: [],
      timestamp: clock.now(),
    });
  }
  clock.advance(1000);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(llmCalls, 0);
  assert.equal(sent.length, 0);

  // 第 5 条达阈值且命中概率（0.05 < 0.1）后触发，且 send_message 最多放行 3 条
  await coord.ingest({
    channel: 'qq-onebot',
    conversationId: 'group:g_thr',
    conversationKind: 'group',
    messageId: 'q_in_5',
    sender: { id: 'u1', displayName: '群友', role: 'member' },
    text: '第五条消息',
    attachments: [],
    mentionsBot: false,
    mentionedUserIds: [],
    timestamp: clock.now(),
  });
  clock.advance(600);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(llmCalls, 1);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.map((m) => m.text), ['第一条', '第二条', '第三条']);

  coord.dispose();
  store.close();
});
