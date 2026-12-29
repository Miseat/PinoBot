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
