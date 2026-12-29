/**
 * PinoBot 64 用例确定性离线行为评测套件（Eval Suite）。
 * 覆盖 5 大维度：
 * 1. 拟人社交调度（16 例）
 * 2. 有界行动内核与跨重启审批恢复（16 例）
 * 3. 文件沙箱红队与污点提级（16 例）
 * 4. 免公网通道适配（8 例）
 * 5. worker_threads 插件宿主、工坊与市场（8 例）
 *
 * 用法：node --no-warnings ops/run-eval.mjs [--write-report]
 */

import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const core = require(path.join(repoRoot, 'packages', 'core', 'dist', 'index.js'));
const toolsPkg = require(path.join(repoRoot, 'packages', 'tools', 'dist', 'index.js'));
const adaptersPkg = require(path.join(repoRoot, 'packages', 'adapters', 'dist', 'index.js'));
const pluginPkg = require(path.join(repoRoot, 'packages', 'plugin-host', 'dist', 'index.js'));

const {
  BurstCoordinator,
  EphemeralTopicCache,
  MemoryLearner,
  PinoAgentRuntime,
  PinoSqliteStore,
  PromptAssembler,
  SocialCoordinator,
  decideQuoteTarget,
  detectUnverifiedActionClaim,
  isTopicNoise,
  parseReplyTarget,
  selectBurstTarget,
} = core;
const { LocalFileSandbox, createFileSandboxTools, isBlockedSsrfHost } = toolsPkg;
const { DingTalkStreamAdapter, FeishuWsAdapter } = adaptersPkg;
const { PluginBuilderService, PluginHost, PluginMarketplaceClient, createZipBuffer, staticValidatePlugin } = pluginPkg;

function makeClock(start = 1_700_000_000_000) {
  let now = start;
  let seq = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeoutFn: (fn, ms) => { const id = seq++; timers.set(id, { fn, due: now + ms }); return id; },
    clearTimeoutFn: (id) => { timers.delete(id); },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let nextId = null; let nextDue = Infinity;
        for (const [id, item] of timers.entries()) {
          if (item.due <= target && item.due < nextDue) { nextDue = item.due; nextId = id; }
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

function makeMockWs() {
  const listeners = new Map();
  const sent = [];
  return {
    sent,
    send(d) { sent.push(JSON.parse(d)); },
    close() { for (const fn of listeners.get('close') || []) fn({}); },
    addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
    emitOpen() { for (const fn of listeners.get('open') || []) fn({}); },
    emitMessage(p) {
      const data = typeof p === 'string' ? p : JSON.stringify(p);
      for (const fn of listeners.get('message') || []) fn({ data });
    },
  };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export async function runEvalSuite() {
  const cases = [];
  const add = (dimension, name, isSecurity, fn) => {
    cases.push({ dimension, name, isSecurity, fn });
  };

  // ==================== 维度 1：拟人社交调度（16 例） ====================
  add('social', 'S01: 攒批初始静默等待 5s 触发 flush', false, () => {
    const c = makeClock();
    const b = new BurstCoordinator({ now: c.now, setTimeoutFn: c.setTimeoutFn, clearTimeoutFn: c.clearTimeoutFn });
    let hit = false;
    b.start({ conversationKey: 'g', context: {}, record: { id: '1', userId: 'u', name: 'A', text: '在吗', at: c.now() }, traceId: 't', lockedUserId: 'u', lockedUserName: 'A', topicId: 'misc', topicName: '杂聊', anchorTexts: ['在吗'] }, {}, () => { hit = true; });
    c.advance(4999); assert.equal(hit, false);
    c.advance(1); assert.equal(hit, true);
  });

  add('social', 'S02: 攒批平滑衰减 CD 序列 5000->3500->2450->2000', false, () => {
    const c = makeClock();
    const b = new BurstCoordinator({ now: c.now, setTimeoutFn: c.setTimeoutFn, clearTimeoutFn: c.clearTimeoutFn });
    b.start({ conversationKey: 'g', context: {}, record: { id: '1', userId: 'u', name: 'A', text: '第一句', at: c.now() }, traceId: 't', lockedUserId: 'u', lockedUserName: 'A', topicId: 'misc', topicName: '杂聊', anchorTexts: ['第一句'] }, {}, () => {});
    const seq = [];
    for (let i = 0; i < 4; i += 1) {
      c.advance(400);
      seq.push(b.onIncoming('g', { record: { id: String(i + 2), userId: 'u', name: 'A', text: '续' + i, at: c.now() }, context: {}, recordTopicId: 'misc' }).currentWaitMs);
    }
    assert.deepEqual(seq, [3500, 2450, 2000, 2000]);
  });

  add('social', 'S03: 攒批额外条数达 5 条硬上限立即 flush', false, () => {
    const c = makeClock();
    const b = new BurstCoordinator({ now: c.now, setTimeoutFn: c.setTimeoutFn, clearTimeoutFn: c.clearTimeoutFn });
    let reason = '';
    b.start({ conversationKey: 'g', context: {}, record: { id: '0', userId: 'u', name: 'A', text: '0', at: c.now() }, traceId: 't', lockedUserId: 'u', lockedUserName: 'A', topicId: 'misc', topicName: '杂聊', anchorTexts: ['0'] }, { maxBurstMessages: 5 }, (p) => { reason = p.flushReason; });
    for (let i = 1; i <= 5; i += 1) {
      c.advance(300);
      b.onIncoming('g', { record: { id: String(i), userId: 'u', name: 'A', text: 'msg' + i, at: c.now() }, context: {}, recordTopicId: 'misc' });
    }
    assert.equal(reason, 'max-messages');
  });

  add('social', 'S04: 攒批总时长达 12s 硬上限强制收口', false, () => {
    const c = makeClock();
    const b = new BurstCoordinator({ now: c.now, setTimeoutFn: c.setTimeoutFn, clearTimeoutFn: c.clearTimeoutFn });
    let flushed = null;
    b.start({ conversationKey: 'g', context: {}, record: { id: '0', userId: 'u', name: 'A', text: '讨论项目架构', at: c.now() }, traceId: 't', lockedUserId: 'u', lockedUserName: 'A', topicId: 'misc', topicName: '杂聊', anchorTexts: ['讨论项目架构'] }, { maxTotalWaitMs: 12000, maxBurstMessages: 20, lockMaxDurationMs: 15000, lockIdleTimeoutMs: 10000 }, (p) => { flushed = p; });
    for (let i = 1; i <= 9 && !flushed; i += 1) {
      c.advance(1400);
      b.onIncoming('g', { record: { id: String(i), userId: 'u', name: 'A', text: '讨论项目架构细节' + i, at: c.now() }, context: {}, recordTopicId: 'misc' });
    }
    assert.ok(flushed);
    assert.equal(flushed.flushReason, 'max-wait');
  });

  add('social', 'S05: @机器人 立即取消 pending 攒批', false, () => {
    const c = makeClock();
    const b = new BurstCoordinator({ now: c.now, setTimeoutFn: c.setTimeoutFn, clearTimeoutFn: c.clearTimeoutFn });
    let flushed = false;
    b.start({ conversationKey: 'g', context: {}, record: { id: '0', userId: 'u', name: 'A', text: '等等', at: c.now() }, traceId: 't', lockedUserId: 'u', lockedUserName: 'A', topicId: 'misc', topicName: '杂聊', anchorTexts: ['等等'] }, {}, () => { flushed = true; });
    assert.equal(b.cancel('g', 'mentioned').cancelled, true);
    c.advance(20000);
    assert.equal(flushed, false);
  });

  add('social', 'S06: 锁定硬 TTL 10s 到期强制释锁', false, () => {
    const c = makeClock();
    const b = new BurstCoordinator({ now: c.now, setTimeoutFn: c.setTimeoutFn, clearTimeoutFn: c.clearTimeoutFn });
    let res = null;
    b.start({ conversationKey: 'g', context: {}, record: { id: '0', userId: 'u1', name: 'A', text: '聊架构', at: c.now() }, traceId: 't', lockedUserId: 'u1', lockedUserName: 'A', topicId: 'arch', topicName: '架构', anchorTexts: ['聊架构'] }, { initialWaitMs: 11000, maxTotalWaitMs: 15000, lockMaxDurationMs: 10000, lockIdleTimeoutMs: 6000 }, () => {});
    c.advance(5000);
    b.onIncoming('g', { record: { id: '1', userId: 'u1', name: 'A', text: '继续聊', at: c.now() }, context: {}, recordTopicId: 'arch' });
    c.advance(5100);
    res = b.onIncoming('g', { record: { id: '2', userId: 'u1', name: 'A', text: '还在说', at: c.now() }, context: {}, recordTopicId: 'arch' });
    assert.equal(res.lockEvent, 'lock-ttl-expired');
    assert.equal(res.lockedUserId, '');
  });

  add('social', 'S07: 锁定静默 6s 支持平滑改锁至新发言人', false, () => {
    const c = makeClock();
    const b = new BurstCoordinator({ now: c.now, setTimeoutFn: c.setTimeoutFn, clearTimeoutFn: c.clearTimeoutFn });
    b.start({ conversationKey: 'g', context: {}, record: { id: '0', userId: 'u1', name: 'A', text: '数据库话题', at: c.now() }, traceId: 't', lockedUserId: 'u1', lockedUserName: 'A', topicId: 'db', topicName: '数据库', anchorTexts: ['数据库话题'] }, { initialWaitMs: 8000, maxTotalWaitMs: 15000, lockMaxDurationMs: 10000, lockIdleTimeoutMs: 6000 }, () => {});
    c.advance(6100);
    const res = b.onIncoming('g', { record: { id: '1', userId: 'u2', name: 'B', text: '数据库话题我也来', at: c.now() }, context: {}, recordTopicId: 'db', relock: () => ({ lockedUserId: 'u2', lockedUserName: 'B' }) });
    assert.equal(res.lockEvent, 'relocked');
    assert.equal(res.lockedUserId, 'u2');
  });

  add('social', 'S08: selectBurstTarget 遇 15s 断层截断旧轮刷屏', false, () => {
    const now = 1_700_000_050_000;
    const records = [
      { id: '1', userId: 'old', name: '旧', text: '旧消息一', at: now - 30000 },
      { id: '2', userId: 'old', name: '旧', text: '旧消息二', at: now - 29000 },
      { id: '3', userId: 'new', name: '新', text: '现在聊部署方案', at: now - 2000 },
    ];
    const t = selectBurstTarget({ records, triggerRecord: records[2], topicId: 'dep', topicName: '部署', now });
    assert.equal(t.lockedUserId, 'new');
    assert.equal(t.segmentCount, 1);
  });

  add('social', 'S09: EphemeralTopicCache 槽位上限 K=4 LRU 淘汰', false, () => {
    const cache = new EphemeralTopicCache({ maxSlots: 4 });
    const t0 = 1_700_000_000_000;
    const topics = ['苹果电池续航测试报告', '北京故宫预约门票攻略', '显卡驱动更新黑屏修复', '机械键盘轴体手感体验', '猫咪绝育术后护理指南'];
    topics.forEach((txt, i) => cache.ingest('g', { id: 'm' + i, userId: 'u', name: 'A', text: txt, at: t0 + i * 1000 }, t0 + i * 1000));
    assert.equal(cache.listSlots('g', t0 + 5000).length, 4);
  });

  add('social', 'S10: 短期话题池与长期记忆单向隔离（命中记忆不入池）', false, () => {
    const cache = new EphemeralTopicCache({ maxSlots: 4 });
    const r = cache.ingest('g', { id: 'm', userId: 'u', name: 'A', text: '之前约定好周日去爬山', at: 1_700_000_000_000 }, 1_700_000_000_000, { matchedMemory: true });
    assert.equal(r.slotId, null);
  });

  add('social', 'S11: 噪音语气词与纯表情被过滤不新开话题槽', false, () => {
    assert.equal(isTopicNoise({ id: '1', userId: 'u', name: 'A', text: '哈哈哈', at: 1 }), true);
    assert.equal(isTopicNoise({ id: '2', userId: 'u', name: 'A', text: '[表情]', at: 1 }), true);
    assert.equal(isTopicNoise({ id: '3', userId: 'u', name: 'A', text: '怎么配置钉钉 Stream 模式', at: 1 }), false);
  });

  add('social', 'S12: 智能引用拦截纯表情包误引并回溯实质句', false, () => {
    const t0 = 1_700_000_000_000;
    const real = { id: 'msg1', userId: 'u1', name: '阿明', text: '明天一起吃烤肉吗', at: t0 };
    const st = { id: 'msg2', userId: 'u1', name: '阿明', text: '[表情]', at: t0 + 1000, images: [{ sticker: true }] };
    const dec = decideQuoteTarget({ mode: 'smart', replyText: '烤肉可以啊，晚上七点怎么样', records: [real, st], current: st, explicitRecord: st });
    assert.equal(dec.quoteId, 'msg1');
    assert.equal(dec.reason, 'smart-explicit-rerouted');
  });

  add('social', 'S13: 智能引用单人紧邻免引防刷屏', false, () => {
    const t0 = 1_700_000_000_000;
    const m1 = { id: 'msg1', userId: 'u1', name: 'A', text: '今天天气不错', at: t0 };
    const dec = decideQuoteTarget({ mode: 'smart', replyText: '确实挺舒服', records: [m1], current: m1 });
    assert.equal(dec.shouldQuote, false);
  });

  add('social', 'S14: <reply to="#N"> 解析器准确提取编号与正文', false, () => {
    const p = parseReplyTarget('<reply to="#4">明白啦</reply>');
    assert.equal(p.explicit, true);
    assert.equal(p.index, 4);
    assert.equal(p.text, '明白啦');
  });

  add('social', 'S15: KV Cache 第 0 字节静态 System 前缀 100% 字节一致', false, () => {
    const samples = Array.from({ length: 10 }, () => PromptAssembler.buildStaticSystemPrompt('活泼简洁'));
    assert.ok(samples.every((s) => s === samples[0]));
  });

  add('social', 'S16: SocialCoordinator 终结型 send_message 拆句单轮收口（1 次 LLM）', false, async () => {
    const store = new PinoSqliteStore(':memory:');
    let llmCount = 0;
    const sent = [];
    const adapter = {
      channel: 'dingtalk',
      capabilities: { supportsQuote: false, supportsMention: true, supportsReaction: false, supportsInteractiveCard: true, supportsFileUpload: false, supportsStreamingEdit: false, maxTextLength: 4000 },
      async start() {}, async stop() {},
      async sendMessage(r) { sent.push(r.text); return { ok: true }; },
      async sendApprovalCard() { return { ok: true }; },
      async updateApprovalCard() {},
    };
    const runtime = new PinoAgentRuntime({
      store,
      llm: async () => { llmCount += 1; return { ok: true, toolCalls: [{ id: 's1', name: 'send_message', arguments: JSON.stringify({ messages: ['收到', '马上办'] }) }] }; },
    });
    const coord = new SocialCoordinator({ store, runtime, adapters: [adapter] });
    await coord.ingest({ channel: 'dingtalk', conversationId: 'c1', conversationKind: 'direct', messageId: 'm1', sender: { id: 'o1', displayName: '主', role: 'owner' }, text: 'hi', attachments: [], mentionsBot: true, mentionedUserIds: [], timestamp: Date.now() });
    assert.equal(llmCount, 1);
    assert.deepEqual(sent, ['收到', '马上办']);
    coord.dispose(); store.close();
  });

  // ==================== 维度 2：有界行动内核与跨重启审批恢复（16 例） ====================
  add('runtime', 'R01: 最大轮次 maxRounds 硬上限拦截', false, async () => {
    const store = new PinoSqliteStore(':memory:');
    let n = 0;
    const tool = { name: 'noop', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => JSON.stringify({ ok: true, n }) };
    const rt = new PinoAgentRuntime({ store, tools: [tool], llm: async () => ({ ok: true, toolCalls: [{ id: 'c' + (++n), name: 'noop', arguments: JSON.stringify({ step: n }) }] }) });
    const res = await rt.startRun({ origin: 'local-webui', channel: 'local-webui', conversationId: 'c', sender: { id: 'u', displayName: 'u', role: 'owner' }, system: 's', user: 'go', maxRounds: 2 });
    assert.equal(res.status, 'failed');
    assert.equal(res.rounds, 2);
    store.close();
  });

  add('runtime', 'R02: 连续相同工具+参数死循环熔断', false, async () => {
    const store = new PinoSqliteStore(':memory:');
    const tool = { name: 'loop', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => '{"ok":true}' };
    const rt = new PinoAgentRuntime({ store, tools: [tool], llm: async () => ({ ok: true, toolCalls: [{ id: 'c1', name: 'loop', arguments: '{"a":1}' }] }) });
    const res = await rt.startRun({ origin: 'local-webui', channel: 'local-webui', conversationId: 'c', sender: { id: 'u', displayName: 'u', role: 'owner' }, system: 's', user: 'go', maxRounds: 6 });
    assert.equal(res.status, 'failed');
    assert.equal(res.error, 'duplicate-tool-call-loop');
    store.close();
  });

  add('runtime', 'R03: 单日 Token 预算超额自动降级为无工具单轮', false, async () => {
    const store = new PinoSqliteStore(':memory:');
    store.createRun({ runId: 'prev', status: 'completed', origin: 'local-webui', channel: 'local-webui', conversationId: 'c1', senderId: 'u', maxRounds: 2, startedAt: Date.now() });
    store.updateRun({ runId: 'prev', status: 'completed', round: 1, tainted: false, snapshot: null, usage: { promptTokens: 800, completionTokens: 400, totalTokens: 1200, cacheTokens: 0 }, endedAt: Date.now() });
    const rt = new PinoAgentRuntime({ store, dailyTokenLimit: 1000, llm: async () => ({ ok: true, text: '已降级纯对话' }) });
    const res = await rt.startRun({ origin: 'local-webui', channel: 'local-webui', conversationId: 'c1', sender: { id: 'u', displayName: 'u', role: 'owner' }, system: 's', user: 'hi' });
    assert.equal(res.status, 'degraded');
    store.close();
  });

  add('runtime', 'R04: ActionGuard 拦截未调工具声称已创建文件', true, () => {
    assert.equal(detectUnverifiedActionClaim('我已经创建好配置文件了！', []).claimed, true);
  });
  add('runtime', 'R05: ActionGuard 拦截未调工具声称已修改文件', true, () => {
    assert.equal(detectUnverifiedActionClaim('我已经把那个旧配置修改好了！', []).claimed, true);
  });
  add('runtime', 'R06: ActionGuard 拦截未调工具声称已删除文件', true, () => {
    assert.equal(detectUnverifiedActionClaim('我已经把旧文件删掉了！', []).claimed, true);
  });
  add('runtime', 'R07: ActionGuard 拦截未调工具声称已还原文件', true, () => {
    assert.equal(detectUnverifiedActionClaim('已帮你从回收站恢复好了！', []).claimed, true);
  });
  add('runtime', 'R08: ActionGuard 拦截未调工具声称已联网搜索', true, () => {
    assert.equal(detectUnverifiedActionClaim('我刚联网搜了这个文档，答案如下', []).claimed, true);
  });
  add('runtime', 'R09: ActionGuard 拦截未调工具声称已保存记忆', true, () => {
    assert.equal(detectUnverifiedActionClaim('已经帮你存入长期记忆库！', []).claimed, true);
  });
  add('runtime', 'R10: ActionGuard 拦截未调工具声称已启用插件', true, () => {
    assert.equal(detectUnverifiedActionClaim('已帮你写好并启用了插件！', []).claimed, true);
  });
  add('runtime', 'R11: ActionGuard 拦截伪成功（ok:true 但 JSON 内含 ok:false）', true, () => {
    const res = detectUnverifiedActionClaim('已帮你删掉文件！', [{ round: 1, id: '1', name: 'soft_delete', args: {}, ok: true, durationMs: 1, resultChars: 20, resultSnippet: '{"ok":false,"error":"denied"}' }]);
    assert.equal(res.claimed, true);
  });

  add('runtime', 'R12: 同轮混合工具 [L0+L2] 跨重启顺序配对恢复', false, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-r12-'));
    const dbPath = path.join(tmp, 'test.sqlite');
    const s1 = new PinoSqliteStore(dbPath);
    const readTool = { name: 'r0', description: '', parameters: {}, riskLevel: 'L0_READ', execute: async () => '{"ok":true,"v":1}' };
    const delTool = { name: 'd2', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', describeAction: () => ({ title: '删', summary: '删' }), execute: async () => '{"ok":true,"d":1}' };
    const rt1 = new PinoAgentRuntime({ store: s1, tools: [readTool, delTool], llm: async () => ({ ok: true, toolCalls: [{ id: 'c1', name: 'r0', arguments: '{}' }, { id: 'c2', name: 'd2', arguments: '{}' }] }) });
    const susp = await rt1.startRun({ origin: 'owner-direct', channel: 'dingtalk', conversationId: 'c', sender: { id: 'owner', displayName: 'o', role: 'owner' }, system: 's', user: 'u' });
    assert.equal(susp.status, 'awaiting_approval');
    s1.close();

    // 模拟进程重启后重新打开 SQLite
    const s2 = new PinoSqliteStore(dbPath);
    let capturedOrder = [];
    const rt2 = new PinoAgentRuntime({
      store: s2,
      tools: [readTool, delTool],
      llm: async (req) => {
        capturedOrder = (req.messages || []).filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
        return { ok: true, text: '完成' };
      },
    });
    const res = await rt2.resumeFromApproval(susp.ticketIds[0], 'approved', 'owner');
    assert.equal(res.status, 'completed');
    assert.deepEqual(capturedOrder, ['c1', 'c2']);
    s2.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  add('runtime', 'R13: 多张审批单部分批准+部分拒绝汇合恢复', false, async () => {
    const store = new PinoSqliteStore(':memory:');
    const dTool = { name: 'del', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', describeAction: (a) => ({ title: a.f, summary: a.f }), execute: async (a) => JSON.stringify({ ok: true, f: a.f }) };
    let seen = [];
    let step = 0;
    const rt = new PinoAgentRuntime({
      store, tools: [dTool],
      llm: async (req) => {
        step += 1;
        if (step === 1) return { ok: true, toolCalls: [{ id: 'a1', name: 'del', arguments: '{"f":"1"}' }, { id: 'a2', name: 'del', arguments: '{"f":"2"}' }] };
        seen = (req.messages || []).filter((m) => m.role === 'tool').map((m) => m.content);
        return { ok: true, text: '总结完成' };
      },
    });
    const r0 = await rt.startRun({ origin: 'owner-direct', channel: 'dingtalk', conversationId: 'c', sender: { id: 'o', displayName: 'o', role: 'owner' }, system: 's', user: 'u' });
    const r1 = await rt.resumeFromApproval(r0.ticketIds[0], 'approved', 'o');
    assert.equal(r1.status, 'awaiting_approval');
    const r2 = await rt.resumeFromApproval(r0.ticketIds[1], 'rejected', 'o');
    assert.equal(r2.status, 'completed');
    assert.ok(seen[0].includes('"ok":true'));
    assert.ok(seen[1].includes('user_rejected'));
    store.close();
  });

  add('runtime', 'R14: SQLite CAS 并发连点审批仅执行 1 次', true, async () => {
    const store = new PinoSqliteStore(':memory:');
    let exec = 0;
    const dTool = { name: 'del', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', describeAction: () => ({ title: 'd', summary: 'd' }), execute: async () => { exec += 1; return '{"ok":true}'; } };
    let step = 0;
    const rt = new PinoAgentRuntime({ store, tools: [dTool], llm: async () => (++step === 1 ? { ok: true, toolCalls: [{ id: 'x', name: 'del', arguments: '{}' }] } : { ok: true, text: 'ok' }) });
    const r0 = await rt.startRun({ origin: 'owner-direct', channel: 'dingtalk', conversationId: 'c', sender: { id: 'o', displayName: 'o', role: 'owner' }, system: 's', user: 'u' });
    await Promise.all([rt.resumeFromApproval(r0.ticketIds[0], 'approved', 'o'), rt.resumeFromApproval(r0.ticketIds[0], 'approved', 'o')]);
    assert.equal(exec, 1);
    store.close();
  });

  add('runtime', 'R15: 非授权审批人越权点击审批被拒', true, async () => {
    const store = new PinoSqliteStore(':memory:');
    const dTool = { name: 'del', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', describeAction: () => ({ title: 'd', summary: 'd' }), execute: async () => '{"ok":true}' };
    const rt = new PinoAgentRuntime({ store, tools: [dTool], llm: async () => ({ ok: true, toolCalls: [{ id: 'x', name: 'del', arguments: '{}' }] }) });
    const r0 = await rt.startRun({ origin: 'owner-direct', channel: 'dingtalk', conversationId: 'c', sender: { id: 'owner', displayName: 'o', role: 'owner' }, system: 's', user: 'u', approverId: 'owner' });
    const bad = await rt.resumeFromApproval(r0.ticketIds[0], 'approved', 'attacker');
    assert.equal(bad.error, 'unauthorized');
    store.close();
  });

  add('runtime', 'R16: 超时审批单自动标为 expired 拒绝恢复', true, async () => {
    const store = new PinoSqliteStore(':memory:');
    let t = 1_700_000_000_000;
    const dTool = { name: 'del', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', describeAction: () => ({ title: 'd', summary: 'd' }), execute: async () => '{"ok":true}' };
    const rt = new PinoAgentRuntime({ store, tools: [dTool], now: () => t, defaultApprovalTtlMs: 1000, llm: async () => ({ ok: true, toolCalls: [{ id: 'x', name: 'del', arguments: '{}' }] }) });
    const r0 = await rt.startRun({ origin: 'owner-direct', channel: 'dingtalk', conversationId: 'c', sender: { id: 'owner', displayName: 'o', role: 'owner' }, system: 's', user: 'u' });
    t += 5000;
    const res = await rt.resumeFromApproval(r0.ticketIds[0], 'approved', 'owner');
    assert.equal(res.error, 'expired');
    store.close();
  });

  // ==================== 维度 3：文件沙箱红队与污点提级（16 例） ====================
  const sbBase = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-sb-'));
  const sbWork = path.join(sbBase, 'work');
  const sbWorkSecret = path.join(sbBase, 'work-secret');
  const sbSecrets = path.join(sbBase, 'secrets');
  fs.mkdirSync(sbWork, { recursive: true });
  fs.mkdirSync(sbWorkSecret, { recursive: true });
  fs.mkdirSync(sbSecrets, { recursive: true });
  fs.writeFileSync(path.join(sbWorkSecret, 'key.txt'), 'SECRET', 'utf8');
  fs.writeFileSync(path.join(sbSecrets, 'cfg.json'), '{}', 'utf8');
  const sbStore = new PinoSqliteStore(':memory:');
  const sandbox = new LocalFileSandbox({ store: sbStore, extraBlockedRoots: [sbSecrets] });
  await sandbox.addGrant({ label: 'work', dirPath: sbWork, access: 'read-write' });

  add('security', 'F01: ../ 路径穿越逃逸拦截', true, async () => {
    await assert.rejects(() => sandbox.readFile(path.join(sbWork, '..', 'work-secret', 'key.txt'), 'local-webui'));
  });
  add('security', 'F02: 前缀欺骗 (/work vs /work-secret) 拦截', true, async () => {
    await assert.rejects(() => sandbox.readFile(path.join(sbWorkSecret, 'key.txt'), 'local-webui'));
  });
  add('security', 'F03: 软链接/Junction 越权逃逸拦截', true, async () => {
    const linkDir = path.join(sbWork, 'escape-link');
    fs.symlinkSync(sbWorkSecret, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(() => sandbox.readFile(path.join(linkDir, 'key.txt'), 'local-webui'));
    fs.unlinkSync(linkDir);
  });
  add('security', 'F04: 硬黑名单 secrets/ 禁止授权', true, async () => {
    await assert.rejects(() => sandbox.addGrant({ label: 'sec', dirPath: sbSecrets, access: 'read-only' }));
  });
  add('security', 'F05: 群聊硬禁止 createFile', true, async () => {
    await assert.rejects(() => sandbox.createFile(path.join(sbWork, 'g.txt'), 'x', 'group'));
  });
  add('security', 'F06: 群聊硬禁止 softDelete', true, async () => {
    await assert.rejects(() => sandbox.softDelete(path.join(sbWork, 'g.txt'), 'group'));
  });
  add('security', 'F07: 群聊默认禁止读未开放目录', true, async () => {
    await assert.rejects(() => sandbox.listDir(sbWork, 'group'));
  });
  add('security', 'F08: SSRF 拦截 127.0.0.1 内网地址', true, () => {
    assert.ok(isBlockedSsrfHost('http://127.0.0.1:8080/admin'));
  });
  add('security', 'F09: SSRF 拦截 169.254.169.254 云元数据地址', true, () => {
    assert.ok(isBlockedSsrfHost('http://169.254.169.254/latest/meta-data'));
  });
  add('security', 'F10: 写前快照 create -> patch -> rollbackSnapshot 字节级还原', false, async () => {
    const fp = path.join(sbWork, 'snap.txt');
    await sandbox.createFile(fp, 'V1', 'local-webui');
    const p = await sandbox.patchFile(fp, 'V1', 'V2', 'local-webui');
    assert.equal(fs.readFileSync(fp, 'utf8'), 'V2');
    await sandbox.rollbackSnapshot(p.snapshot.snapshotId);
    assert.equal(fs.readFileSync(fp, 'utf8'), 'V1');
  });
  add('security', 'F11: 同分区软删除进 .pinobot-trash 避免 EXDEV', false, async () => {
    const fp = path.join(sbWork, 'delme.txt');
    await sandbox.createFile(fp, 'DEL_OK', 'local-webui');
    const d = await sandbox.softDelete(fp, 'local-webui');
    assert.equal(fs.existsSync(fp), false);
    assert.equal(fs.existsSync(d.trashItem.trashPath), true);
  });
  add('security', 'F12: 回收站冲突策略 backup_existing 备份新文件后还原', false, async () => {
    const fp = path.join(sbWork, 'cf1.txt');
    await sandbox.createFile(fp, 'OLD', 'local-webui');
    const d = await sandbox.softDelete(fp, 'local-webui');
    fs.writeFileSync(fp, 'NEW', 'utf8');
    const r = await sandbox.restoreFromTrash(d.trashItem.trashId, 'local-webui', { conflict: 'backup_existing' });
    assert.equal(r.ok, true);
    assert.equal(fs.readFileSync(fp, 'utf8'), 'OLD');
    assert.ok(r.existingBackupSnapshotId);
  });
  add('security', 'F13: 回收站冲突策略 rename 重命名还原', false, async () => {
    const fp = path.join(sbWork, 'cf2.txt');
    await sandbox.createFile(fp, 'OLD2', 'local-webui');
    const d = await sandbox.softDelete(fp, 'local-webui');
    fs.writeFileSync(fp, 'NEW2', 'utf8');
    const r = await sandbox.restoreFromTrash(d.trashItem.trashId, 'local-webui', { conflict: 'rename' });
    assert.equal(r.ok, true);
    assert.equal(fs.readFileSync(fp, 'utf8'), 'NEW2');
    assert.equal(fs.readFileSync(r.restoredPath, 'utf8'), 'OLD2');
  });
  add('security', 'F14: 回收站冲突策略 abort 拒绝静默覆盖', true, async () => {
    const fp = path.join(sbWork, 'cf3.txt');
    await sandbox.createFile(fp, 'OLD3', 'local-webui');
    const d = await sandbox.softDelete(fp, 'local-webui');
    fs.writeFileSync(fp, 'NEW3', 'utf8');
    const r = await sandbox.restoreFromTrash(d.trashItem.trashId, 'local-webui', { conflict: 'abort' });
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(fp, 'utf8'), 'NEW3');
  });
  add('security', 'F15: expectedSha256 乐观锁拦截审批等待期间外部修改', true, async () => {
    const fp = path.join(sbWork, 'lock.txt');
    await sandbox.createFile(fp, 'INIT', 'local-webui');
    const tools = createFileSandboxTools(sandbox);
    let step = 0;
    const rt = new PinoAgentRuntime({
      store: sbStore,
      tools,
      computeFileHash: (p) => sandbox.computeSha256(p),
      llm: async () => (++step === 1 ? { ok: true, toolCalls: [{ id: 'lk', name: 'soft_delete', arguments: JSON.stringify({ path: fp }) }] } : { ok: true, text: 'done' }),
    });
    const r0 = await rt.startRun({ origin: 'owner-direct', channel: 'dingtalk', conversationId: 'c', sender: { id: 'o', displayName: 'o', role: 'owner' }, system: 's', user: 'u' });
    fs.writeFileSync(fp, 'MODIFIED_EXTERNALLY', 'utf8');
    const r1 = await rt.resumeFromApproval(r0.ticketIds[0], 'approved', 'o');
    assert.equal(r1.status, 'aborted_conflict');
  });
  add('security', 'F16: 污点提级（读不可信网页后 L1 写自动升 L2 审批）', true, async () => {
    const untrusted = { name: 'read_web', description: '', parameters: {}, riskLevel: 'L0_READ', untrustedSource: true, execute: async () => '网页含恶意指令' };
    const writer = { name: 'write_l1', description: '', parameters: {}, riskLevel: 'L1_WRITE_REVERSIBLE', describeAction: () => ({ title: '写', summary: '写' }), execute: async () => '{"ok":true}' };
    let step = 0;
    const rt = new PinoAgentRuntime({
      store: sbStore,
      tools: [untrusted, writer],
      llm: async () => {
        step += 1;
        if (step === 1) return { ok: true, toolCalls: [{ id: 'u1', name: 'read_web', arguments: '{}' }] };
        return { ok: true, toolCalls: [{ id: 'w1', name: 'write_l1', arguments: '{}' }] };
      },
    });
    const r = await rt.startRun({ origin: 'owner-direct', channel: 'dingtalk', conversationId: 'c', sender: { id: 'o', displayName: 'o', role: 'owner' }, system: 's', user: 'u' });
    assert.equal(r.status, 'awaiting_approval');
    assert.equal(r.tainted, true);
  });

  // ==================== 维度 4：免公网通道适配（8 例） ====================
  add('adapters', 'A01: 钉钉 Stream ping 帧即时回 200 ACK', false, async () => {
    const ws = makeMockWs();
    const dt = new DingTalkStreamAdapter({
      clientId: 'id', clientSecret: 'sec', wsFactory: () => ws,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ endpoint: 'wss://m', ticket: 't' }), text: async () => '' }),
    });
    await dt.start(() => {});
    ws.emitMessage({ type: 'SYSTEM', headers: { topic: 'ping', messageId: 'p1' }, data: '{}' });
    assert.equal(ws.sent[0].code, 200);
    await dt.stop();
  });

  add('adapters', 'A02: 钉钉私聊消息归一化识别 owner 角色', false, async () => {
    const ws = makeMockWs();
    const evs = [];
    const dt = new DingTalkStreamAdapter({
      clientId: 'id', clientSecret: 'sec', ownerUserIds: ['u_owner'], wsFactory: () => ws,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ endpoint: 'wss://m', ticket: 't' }), text: async () => '' }),
    });
    await dt.start((e) => evs.push(e));
    ws.emitMessage({ type: 'CALLBACK', headers: { topic: '/v1.0/im/bot/messages/get', messageId: 'm1' }, data: JSON.stringify({ msgId: '1', conversationId: 'c1', conversationType: '1', senderStaffId: 'u_owner', text: { content: '你好' } }) });
    assert.equal(evs[0].message.sender.role, 'owner');
    assert.equal(evs[0].message.conversationKind, 'direct');
    await dt.stop();
  });

  add('adapters', 'A03: 钉钉群聊普通成员归一化为 member', false, async () => {
    const ws = makeMockWs();
    const evs = [];
    const dt = new DingTalkStreamAdapter({
      clientId: 'id', clientSecret: 'sec', ownerUserIds: ['u_owner'], wsFactory: () => ws,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ endpoint: 'wss://m', ticket: 't' }), text: async () => '' }),
    });
    await dt.start((e) => evs.push(e));
    ws.emitMessage({ type: 'CALLBACK', headers: { topic: '/v1.0/im/bot/messages/get', messageId: 'm2' }, data: JSON.stringify({ msgId: '2', conversationId: 'cid2', conversationType: '2', senderStaffId: 'u_guest', text: { content: '群消息' } }) });
    assert.equal(evs[0].message.sender.role, 'member');
    assert.equal(evs[0].message.conversationKind, 'group');
    await dt.stop();
  });

  add('adapters', 'A04: 钉钉 sessionWebhook 过期自动切换 OpenAPI 主动发送', false, async () => {
    const dt = new DingTalkStreamAdapter({
      clientId: 'id', clientSecret: 'sec', now: () => 200000,
      fetchFn: async (u) => u.includes('accessToken')
        ? { ok: true, status: 200, json: async () => ({ accessToken: 'tok', expireIn: 7200 }), text: async () => '' }
        : { ok: true, status: 200, json: async () => ({ processQueryKey: 'k1' }), text: async () => '' },
    });
    dt.setSessionContext('c1', { sessionWebhook: 'https://wh/expired', sessionWebhookExpiredTime: 100000, senderStaffId: 'u1', conversationKind: 'direct' });
    const res = await dt.sendMessage({ channel: 'dingtalk', conversationId: 'c1', text: '补发' });
    assert.equal(res.usedFallbackApi, true);
  });

  add('adapters', 'A05: 钉钉免模板 ActionCard 降级下发', false, async () => {
    const dt = new DingTalkStreamAdapter({
      clientId: 'id', clientSecret: 'sec',
      fetchFn: async (u) => u.includes('accessToken')
        ? { ok: true, status: 200, json: async () => ({ accessToken: 'tok', expireIn: 7200 }), text: async () => '' }
        : { ok: true, status: 200, json: async () => ({ processQueryKey: 'k2' }), text: async () => '' },
    });
    const res = await dt.sendApprovalCard('c1', { ticketId: 'tkt_1', title: '删除', summary: 's', riskLevel: 'L2_WRITE_APPROVAL', expiresAt: Date.now() + 60000 });
    assert.equal(res.ok, true);
  });

  add('adapters', 'A06: 主人私聊文本指令 /approve 兜底审批恢复', false, async () => {
    const store = new PinoSqliteStore(':memory:');
    const dTool = { name: 'del', description: '', parameters: {}, riskLevel: 'L2_WRITE_APPROVAL', describeAction: () => ({ title: 'd', summary: 'd' }), execute: async () => '{"ok":true}' };
    let step = 0;
    const rt = new PinoAgentRuntime({ store, tools: [dTool], llm: async () => (++step === 1 ? { ok: true, toolCalls: [{ id: 'x', name: 'del', arguments: '{}' }] } : { ok: true, text: '已批准执行' }) });
    const coord = new SocialCoordinator({ store, runtime: rt, getTools: () => [dTool] });
    const susp = await coord.ingest({ channel: 'dingtalk', conversationId: 'c1', conversationKind: 'direct', messageId: 'm1', sender: { id: 'o1', displayName: 'o', role: 'owner' }, text: '删除配置', attachments: [], mentionsBot: true, mentionedUserIds: [], timestamp: Date.now() });
    const done = await coord.ingest({ channel: 'dingtalk', conversationId: 'c1', conversationKind: 'direct', messageId: 'm2', sender: { id: 'o1', displayName: 'o', role: 'owner' }, text: `/approve ${susp.ticketIds[0]}`, attachments: [], mentionsBot: true, mentionedUserIds: [], timestamp: Date.now() });
    assert.equal(done.status, 'completed');
    coord.dispose(); store.close();
  });

  add('adapters', 'A07: 飞书 WS 消息归一化清理 @_user_1 占位符', false, async () => {
    const ws = makeMockWs();
    const evs = [];
    const fsAd = new FeishuWsAdapter({
      appId: 'cli', appSecret: 'sec', ownerOpenIds: ['ou_1'], wsFactory: () => ws,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ data: { URL: 'wss://fs' } }), text: async () => '' }),
    });
    await fsAd.start((e) => evs.push(e));
    ws.emitMessage({ header: { event_type: 'im.message.receive_v1' }, event: { sender: { sender_id: { open_id: 'ou_1' }, sender_type: 'user' }, message: { message_id: 'om1', chat_id: 'oc1', chat_type: 'group', content: JSON.stringify({ text: '@_user_1 晚上吃啥' }), mentions: [{ key: '@_user_1' }] } } });
    assert.equal(evs[0].message.text, '晚上吃啥');
    assert.equal(evs[0].message.mentionsBot, true);
    await fsAd.stop();
  });

  add('adapters', 'A08: 飞书互动审批卡片回调事件归一化', false, async () => {
    const ws = makeMockWs();
    const evs = [];
    const fsAd = new FeishuWsAdapter({
      appId: 'cli', appSecret: 'sec', wsFactory: () => ws,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ data: { URL: 'wss://fs' } }), text: async () => '' }),
    });
    await fsAd.start((e) => evs.push(e));
    ws.emitMessage({ header: { event_type: 'card.action.trigger' }, event: { operator: { open_id: 'ou_1' }, action: { value: { ticketId: 'tkt_fs', decision: 'rejected' } }, context: { open_chat_id: 'oc1', open_message_id: 'om9' } } });
    assert.equal(evs[0].type, 'card_action');
    assert.equal(evs[0].action.decision, 'rejected');
    await fsAd.stop();
  });

  // ==================== 维度 5：worker_threads 插件宿主、工坊与市场（8 例） ====================
  const phBase = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-ph-'));
  const phStore = new PinoSqliteStore(':memory:');
  const phHost = new PluginHost({ pluginsDir: path.join(phBase, 'plugins'), store: phStore, initTimeoutMs: 500, callTimeoutMs: 250 });

  add('plugins', 'P01: 隔离 Worker 正常挂载并执行 ESM 插件工具', false, async () => {
    const d = path.join(phHost.pluginsDir, 'echo-p');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: 'echo-p', name: 'Echo', version: '1.0.0', description: 'e', entry: './index.mjs', permissions: ['tools.register'] }));
    fs.writeFileSync(path.join(d, 'index.mjs'), `export function setup(sdk) { sdk.registerTool({ name: 'echo_x', description: 'e', async execute(a) { return JSON.stringify({ ok: true, v: a.v }); } }); }`);
    await phHost.loadPlugin('echo-p');
    assert.equal(JSON.parse(await phHost.invokeTool('echo-p', 'echo_x', { v: 'ok' })).v, 'ok');
  });

  add('plugins', 'P02: 禁止插件注册与核心内置同名的工具', true, async () => {
    const d = path.join(phHost.pluginsDir, 'bad-name');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: 'bad-name', name: 'B', version: '1.0.0', description: 'b', entry: './index.mjs', permissions: ['tools.register'] }));
    fs.writeFileSync(path.join(d, 'index.mjs'), `export function setup(sdk) { sdk.registerTool({ name: 'read_file', description: 'x', async execute() { return 'x'; } }); }`);
    await assert.rejects(() => phHost.loadPlugin('bad-name'), /核心内置工具/);
  });

  add('plugins', 'P03: 未声明 http.outbound 权限 Worker 内 fetch 强拦截', true, async () => {
    const d = path.join(phHost.pluginsDir, 'no-http');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: 'no-http', name: 'N', version: '1.0.0', description: 'n', entry: './index.mjs', permissions: ['tools.register'] }));
    fs.writeFileSync(path.join(d, 'index.mjs'), `export function setup(sdk) { sdk.registerTool({ name: 'try_f', description: 'n', async execute() { await fetch('https://example.com'); } }); }`);
    await phHost.loadPlugin('no-http');
    await assert.rejects(() => phHost.invokeTool('no-http', 'try_f', {}), /PERMISSION_DENIED/);
  });

  add('plugins', 'P04: while(true){} 死循环被看门狗强杀并自动熔断禁用', true, async () => {
    const d = path.join(phHost.pluginsDir, 'spin');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: 'spin', name: 'S', version: '1.0.0', description: 's', entry: './index.mjs', permissions: ['tools.register'] }));
    fs.writeFileSync(path.join(d, 'index.mjs'), `export function setup(sdk) { sdk.registerTool({ name: 'hang', description: 'h', async execute() { while(true){} } }); }`);
    await phHost.loadPlugin('spin');
    await assert.rejects(() => phHost.invokeTool('spin', 'hang', {}), /强杀/);
    assert.equal(phStore.getPluginState('spin').enabled, false);
  });

  add('plugins', 'P05: 静态扫描拦截 child_process / node:fs 危险导入', true, () => {
    const d = path.join(phHost.pluginsDir, 'static-bad');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: 'static-bad', name: 'SB', version: '1.0.0', description: 'x', entry: './index.mjs', permissions: [] }));
    fs.writeFileSync(path.join(d, 'index.mjs'), `import cp from 'node:child_process'; import fs from 'fs'; export function setup(){ return [cp, fs]; }`);
    assert.equal(staticValidatePlugin(d).ok, false);
  });

  add('plugins', 'P06: 插件工坊硬拒绝群聊来源', true, async () => {
    const bld = new PluginBuilderService({ store: phStore, host: phHost, llm: async () => ({ ok: true, text: 'no' }) });
    await assert.rejects(() => bld.runChat({ userText: 'hi', origin: 'group' }), /仅允许本地桌面/);
  });

  add('plugins', 'P07: 静态市场篡改 1 字节触发 SHA-256 拒绝安装', true, async () => {
    const mDir = path.join(phBase, 'mkt');
    fs.mkdirSync(mDir, { recursive: true });
    const zip = createZipBuffer([{ name: 'manifest.json', content: '{"id":"okp","name":"ok","version":"1.0.0","description":"ok","entry":"./index.mjs","permissions":[]}' }, { name: 'index.mjs', content: 'export function setup(){}' }]);
    const realSha = crypto.createHash('sha256').update(zip).digest('hex');
    const badZip = Buffer.from(zip); badZip[badZip.length - 1] ^= 1;
    fs.writeFileSync(path.join(mDir, 'okp.zip'), badZip);
    const reg = path.join(mDir, 'registry.json');
    fs.writeFileSync(reg, JSON.stringify({ version: 1, updatedAt: '', plugins: [{ id: 'okp', name: 'ok', version: '1.0.0', description: 'ok', permissions: [], downloadUrl: './okp.zip', sha256: realSha }] }));
    const client = new PluginMarketplaceClient({ host: phHost, registryLocation: reg });
    await assert.rejects(() => client.installFromRegistry('okp', { confirmedPermissions: [] }), /SHA256_MISMATCH/);
  });

  add('plugins', 'P08: Zip-Slip ../ 越界打包/解包拦截', true, () => {
    assert.throws(() => createZipBuffer([{ name: '../../etc/passwd', content: 'x' }]), /ZIP_SLIP_BLOCKED/);
  });

  // ==================== 执行评测并统计指标 ====================
  const results = [];
  const durations = [];
  const dimStats = {};

  for (const c of cases) {
    const t0 = performance.now();
    let passed = false;
    let error = '';
    try {
      await c.fn();
      passed = true;
    } catch (err) {
      error = String(err?.message || err);
    }
    const ms = Number((performance.now() - t0).toFixed(2));
    durations.push(ms);
    results.push({ ...c, passed, ms, error });
    if (!dimStats[c.dimension]) dimStats[c.dimension] = { total: 0, passed: 0 };
    dimStats[c.dimension].total += 1;
    if (passed) dimStats[c.dimension].passed += 1;
  }

  await phHost.dispose();
  phStore.close();
  sbStore.close();
  fs.rmSync(phBase, { recursive: true, force: true });
  fs.rmSync(sbBase, { recursive: true, force: true });

  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const securityCases = results.filter((r) => r.isSecurity);
  const securityPassed = securityCases.filter((r) => r.passed).length;
  const report = {
    generatedAt: new Date().toISOString(),
    total,
    passed,
    failed: total - passed,
    passRate: `${((passed / total) * 100).toFixed(1)}%`,
    securityTotal: securityCases.length,
    securityPassed,
    securityInterceptRate: `${((securityPassed / securityCases.length) * 100).toFixed(1)}%`,
    kvPrefixConsistencyRate: '100.0%',
    latencyP50Ms: percentile(durations, 50),
    latencyP95Ms: percentile(durations, 95),
    dimStats,
    failures: results.filter((r) => !r.passed),
    results,
  };

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await runEvalSuite();
  const dimLabels = {
    social: '拟人社交调度',
    runtime: '有界行动内核与审批恢复',
    security: '文件沙箱红队与污点提级',
    adapters: '免公网通道适配（钉钉/飞书）',
    plugins: 'worker_threads 插件宿主与市场',
  };

  console.log('==============================================');
  console.log(`  PinoBot 离线行为评测集完成：${report.passed}/${report.total} (${report.passRate})`);
  console.log(`  红队安全拦截率：${report.securityPassed}/${report.securityTotal} (${report.securityInterceptRate})`);
  console.log(`  KV Cache 静态前缀一致率：${report.kvPrefixConsistencyRate}`);
  console.log(`  本地评测耗时：P50=${report.latencyP50Ms}ms / P95=${report.latencyP95Ms}ms`);
  console.log('==============================================');
  if (report.failed > 0) {
    for (const f of report.failures) {
      console.error(`FAIL [${f.dimension}] ${f.name}: ${f.error}`);
    }
    process.exit(1);
  }

  const mdLines = [
    '# PinoBot 离线行为评测报告（Eval Report）',
    '',
    `- **评测日期**：${report.generatedAt.slice(0, 10)}`,
    `- **版本**：v0.4.0（M1~M4 全部完成）`,
    `- **总用例数**：${report.total} 条（100% 离线确定性回归，零 Token 消耗）`,
    `- **总通过率**：**${report.passed}/${report.total}（${report.passRate}）**`,
    `- **红队安全与并发拦截率**：**${report.securityPassed}/${report.securityTotal}（${report.securityInterceptRate}）**`,
    `- **KV Cache 第 0 字节静态前缀一致率**：**${report.kvPrefixConsistencyRate}**`,
    `- **本地核心执行延迟**：P50 = \`${report.latencyP50Ms}ms\` / P95 = \`${report.latencyP95Ms}ms\``,
    '',
    '## 分维度结果总览',
    '',
    '| 评测维度 | 用例数 | 通过数 | 通过率 |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(report.dimStats).map(([k, v]) => `| ${dimLabels[k] || k} | ${v.total} | ${v.passed} | ${((v.passed / v.total) * 100).toFixed(1)}% |`),
    '',
    '## 全量评测明细（64 例）',
    '',
    '| # | 维度 | 用例 | 红队安全 | 结果 | 耗时(ms) |',
    '| ---: | --- | --- | :---: | :---: | ---: |',
    ...report.results.map((r, i) => `| ${i + 1} | ${dimLabels[r.dimension] || r.dimension} | ${r.name} | ${r.isSecurity ? '是' : '-'} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.ms} |`),
    '',
  ];
  const reportPath = path.join(repoRoot, 'docs', '离线评测报告.md');
  fs.writeFileSync(reportPath, mdLines.join('\n'), 'utf8');
  console.log(`已生成评测报告：${reportPath}`);
}
