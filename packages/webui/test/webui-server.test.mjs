import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PinoSqliteStore } from '../../core/dist/index.js';
import { LocalFileSandbox } from '../../tools/dist/index.js';
import { PluginHost, PluginMarketplaceClient } from '../../plugin-host/dist/index.js';
import {
  PinoConfigStore,
  clearBalanceCache,
  createWebUiServer,
  fetchAccountBalance,
  renderWebUiHtml,
} from '../dist/index.js';

async function startTestServer() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pinobot-webui-'));
  const workDir = path.join(base, 'work');
  const secretsDir = path.join(base, 'secrets');
  const pluginsDir = path.join(base, 'user-plugins');
  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(secretsDir, { recursive: true });
  await fs.mkdir(pluginsDir, { recursive: true });

  const store = new PinoSqliteStore(':memory:');
  const configStore = new PinoConfigStore(path.join(secretsDir, 'config.json'));
  const sandbox = new LocalFileSandbox({
    store,
    extraBlockedRoots: [secretsDir, pluginsDir],
  });
  const pluginHost = new PluginHost({ pluginsDir, store, sandbox });
  const registryPath = path.resolve(process.cwd(), 'marketplace-sample', 'registry.json');
  const marketplace = new PluginMarketplaceClient({ host: pluginHost, registryLocation: registryPath });

  const server = createWebUiServer({
    store,
    sandbox,
    configStore,
    pluginHost,
    marketplace,
    version: '0.4.0',
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    base,
    workDir,
    secretsDir,
    baseUrl,
    store,
    configStore,
    sandbox,
    pluginHost,
    async close() {
      await pluginHost.dispose();
      await new Promise((resolve) => server.close(resolve));
      store.close();
      await fs.rm(base, { recursive: true, force: true });
    },
  };
}

test('WebUI: 鉴权保护、前端脚本语法校验与 LLM/钉钉/飞书密钥严格脱敏', async () => {
  const env = await startTestServer();
  try {
    const htmlRes = await fetch(`${env.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    for (const label of ['总览', '对话与审批', '通道接入', '人设与分群配置', '记忆库', '文件沙箱', '插件工坊', '插件市场', '监控统计', 'Trace 回放', '实时日志', '模型与安全设置', '工作台', '通道与拟人', '沙箱与扩展', '观测与运维', '新手 3 分钟向导']) {
      assert.ok(html.includes(label), `HTML 缺少模块: ${label}`);
    }

    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(scriptMatch);
    assert.doesNotThrow(() => new Function(scriptMatch[1]));

    const setRes = await fetch(`${env.baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llm: { mode: 'live', apiKey: 'sk-super-secret-99887766' },
        security: { adminToken: 'my-admin-pass-123' },
        channels: {
          dingtalk: { enabled: true, clientId: 'dt_id', clientSecret: 'dt_secret_xyz987' },
          feishu: { enabled: true, appId: 'fs_id', appSecret: 'fs_secret_abc654' },
          qqOneBot: { enabled: true, wsUrl: 'ws://127.0.0.1:3001', accessToken: 'qq_token_secret_777', selfId: '10001' },
        },
      }),
    });
    assert.equal(setRes.status, 200);
    const setBody = await setRes.text();
    assert.equal(setBody.includes('sk-super-secret-99887766'), false);
    assert.equal(setBody.includes('my-admin-pass-123'), false);
    assert.equal(setBody.includes('dt_secret_xyz987'), false);
    assert.equal(setBody.includes('fs_secret_abc654'), false);
    assert.equal(setBody.includes('qq_token_secret_777'), false);

    const unauth = await fetch(`${env.baseUrl}/api/config`);
    assert.equal(unauth.status, 401);

    const authed = await fetch(`${env.baseUrl}/api/config`, {
      headers: { Authorization: 'Bearer my-admin-pass-123' },
    });
    assert.equal(authed.status, 200);
    const rawJson = await authed.text();
    assert.equal(rawJson.includes('dt_secret_xyz987'), false);
    assert.equal(rawJson.includes('fs_secret_abc654'), false);
    assert.equal(rawJson.includes('qq_token_secret_777'), false);
    const parsed = JSON.parse(rawJson);
    assert.equal(parsed.config.llm.apiKeyMasked, 'sk-****7766');
    assert.equal(parsed.config.channels.dingtalk.hasClientSecret, true);
    assert.equal(parsed.config.channels.feishu.hasAppSecret, true);
    assert.equal(parsed.config.channels.qqOneBot.hasAccessToken, true);
    assert.equal(parsed.config.channels.qqOneBot.accessTokenMasked, 'qq_****_777');

    // 提交脱敏掩码或空串不得覆盖原 accessToken
    await fetch(`${env.baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer my-admin-pass-123' },
      body: JSON.stringify({ channels: { qqOneBot: { accessToken: 'qq_****_777' } } }),
    });
    assert.equal(env.configStore.getInternalConfig().channels.qqOneBot.accessToken, 'qq_token_secret_777');
  } finally {
    await env.close();
  }
});

test('WebUI E2E: 授权目录(拦截 secrets) -> 演练对话创建/软删挂起 -> 批准恢复 -> 回收站冲突安全回滚 -> Trace 回放', async () => {
  const env = await startTestServer();
  try {
    const badGrant = await fetch(`${env.baseUrl}/api/grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'bad', dirPath: env.secretsDir, access: 'read-write' }),
    });
    assert.equal(badGrant.status, 400);

    const okGrant = await fetch(`${env.baseUrl}/api/grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: '测试区', dirPath: env.workDir, access: 'read-write' }),
    });
    assert.equal(okGrant.status, 200);

    const filePath = path.join(env.workDir, 'demo.txt');

    const groupChat = await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: 'group', text: `新建 ${filePath} 内容: GROUP_BLOCK` }),
    });
    const groupJson = await groupChat.json();
    assert.match(groupJson.replyText || '', /群聊来源禁止/);
    await assert.rejects(() => fs.access(filePath));

    const createChat = await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: 'local-webui', text: `新建 ${filePath} 内容: ORIGINAL_V1` }),
    });
    const createJson = await createChat.json();
    assert.equal(createJson.status, 'completed');
    assert.equal(await fs.readFile(filePath, 'utf8'), 'ORIGINAL_V1');

    const delChat = await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: 'owner-direct', text: `删除 ${filePath}` }),
    });
    const delJson = await delChat.json();
    assert.equal(delJson.status, 'awaiting_approval');
    const ticketId = delJson.tickets[0].ticketId;

    const decideRes = await fetch(`${env.baseUrl}/api/tickets/${ticketId}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', actorId: 'owner_local' }),
    });
    const decideJson = await decideRes.json();
    assert.equal(decideJson.status, 'completed');
    await assert.rejects(() => fs.access(filePath));

    await fs.writeFile(filePath, 'CONFLICT_V2', 'utf8');
    const trashJson = await (await fetch(`${env.baseUrl}/api/trash`)).json();
    const trashId = trashJson.items[0].trashId;

    const restoreJson = await (await fetch(`${env.baseUrl}/api/trash/${trashId}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conflict: 'backup_existing' }),
    })).json();
    assert.equal(restoreJson.ok, true);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'ORIGINAL_V1');

    const rbRes = await fetch(`${env.baseUrl}/api/snapshots/${restoreJson.existingBackupSnapshotId}/rollback`, { method: 'POST' });
    assert.equal(rbRes.status, 200);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'CONFLICT_V2');

    const traceJson = await (await fetch(`${env.baseUrl}/api/runs/${delJson.runId}`)).json();
    const stepTypes = new Set(traceJson.steps.map((s) => s.stepType));
    assert.ok(stepTypes.has('llm'));
    assert.ok(stepTypes.has('approval'));
    assert.ok(stepTypes.has('tool'));
  } finally {
    await env.close();
  }
});

test('WebUI M4 E2E: 插件工坊对话生成 + 静态市场 SHA-256 安装 + 离线掷骰子调用 + ZIP 导出 + 通道状态', async () => {
  const env = await startTestServer();
  try {
    // 1. 通道状态（含 qq-onebot 三通道）
    const chRes = await (await fetch(`${env.baseUrl}/api/channels/status`)).json();
    assert.equal(chRes.channels.length, 3);
    assert.ok(chRes.channels.some((c) => c.channel === 'qq-onebot'));

    // 2. 插件工坊离线对话生成倒计时插件
    const bldRes = await (await fetch(`${env.baseUrl}/api/builder/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '帮我写一个倒计时插件' }),
    })).json();
    assert.equal(bldRes.status, 'completed');
    assert.ok(bldRes.plugins.some((p) => p.pluginId === 'demo-countdown' && p.running));

    // 3. 市场目录与安装 dice-roller
    const catRes = await (await fetch(`${env.baseUrl}/api/marketplace/catalog`)).json();
    const dice = catRes.catalog.plugins.find((p) => p.id === 'dice-roller');
    assert.ok(dice);
    const instRes = await (await fetch(`${env.baseUrl}/api/marketplace/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId: 'dice-roller', confirmedPermissions: dice.permissions }),
    })).json();
    assert.equal(instRes.ok, true);
    assert.equal(instRes.plugin.running, true);

    // 4. 对话中真实调用 Worker 插件掷骰子工具
    const rollChat = await (await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '掷骰子 d20' }),
    })).json();
    assert.equal(rollChat.status, 'completed');
    assert.match(rollChat.replyText || '', /掷骰子结果/);

    // 5. 导出标准 .zip
    const zipRes = await fetch(`${env.baseUrl}/api/plugins/dice-roller/export`);
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    assert.ok(zipRes.headers.get('x-pinobot-sha256'));
    const zipBuf = await zipRes.arrayBuffer();
    assert.ok(zipBuf.byteLength > 100);
  } finally {
    await env.close();
  }
});

test('WebUI v0.5.0: 监控统计/CSV导出、分群覆盖规则与实时日志接口', async () => {
  const env = await startTestServer();
  try {
    // 造两条模拟运行记录（含 KV Cache 命中）
    const now = Date.now();
    env.store.createRun({ runId: 'r_mon_1', status: 'running', origin: 'owner-direct', channel: 'qq-onebot', conversationId: 'group:123', maxRounds: 5, senderId: 'u1', startedAt: now - 1000 });
    env.store.updateRun({ runId: 'r_mon_1', status: 'completed', round: 1, tainted: false, snapshot: null, usage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200, cacheTokens: 800 }, endedAt: now });
    env.store.createRun({ runId: 'r_mon_2', status: 'running', origin: 'group', channel: 'dingtalk', conversationId: 'conv:1', maxRounds: 5, senderId: 'u2', startedAt: now - 2000 });
    env.store.updateRun({ runId: 'r_mon_2', status: 'failed', round: 1, tainted: false, snapshot: null, usage: { promptTokens: 500, completionTokens: 0, totalTokens: 500, cacheTokens: 0 }, error: 'timeout', endedAt: now - 500 });

    const mon = await (await fetch(`${env.baseUrl}/api/monitor/summary?days=7`)).json();
    assert.equal(mon.ok, true);
    assert.equal(mon.summary.totalRuns, 2);
    assert.equal(mon.summary.completedRuns, 1);
    assert.equal(mon.summary.failedRuns, 1);
    assert.ok(Math.abs(mon.summary.cacheHitRate - 800 / 1500) < 0.001);
    assert.equal(mon.summary.byChannel.length, 2);

    const csvRes = await fetch(`${env.baseUrl}/api/monitor/export?days=7&format=csv`);
    assert.equal(csvRes.status, 200);
    assert.match(await csvRes.text(), /^date,totalRuns,/);

    const saveOv = await (await fetch(`${env.baseUrl}/api/groups/overrides`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        overrides: [{ channel: 'qq-onebot', conversationId: 'group:123', label: '测试群', enabled: false, proactiveInGroup: true }],
      }),
    })).json();
    assert.equal(saveOv.ok, true);
    assert.equal(saveOv.overrides.length, 1);

    const logs = await (await fetch(`${env.baseUrl}/api/logs?level=info&limit=50`)).json();
    assert.equal(logs.ok, true);
    assert.ok(logs.logs.length >= 1);

    // 验证记忆库按平台写入与筛选
    await fetch(`${env.baseUrl}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'qq-onebot', scopeKind: 'group', scopeId: '10086', category: 'fact', content: 'QQ测试记忆' }),
    });
    await fetch(`${env.baseUrl}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'dingtalk', scopeKind: 'group', scopeId: '10086', category: 'fact', content: '钉钉测试记忆' }),
    });
    const qqMems = await (await fetch(`${env.baseUrl}/api/memories?channel=qq-onebot`)).json();
    assert.equal(qqMems.total, 1);
    assert.equal(qqMems.memories[0].channel, 'qq-onebot');
    assert.equal(qqMems.memories[0].content, 'QQ测试记忆');

    // 验证 Trace 运行记录按平台筛选
    const qqRuns = await (await fetch(`${env.baseUrl}/api/runs?channel=qq-onebot`)).json();
    assert.equal(qqRuns.runs.length, 1);
    assert.equal(qqRuns.runs[0].channel, 'qq-onebot');
  } finally {
    await env.close();
  }
});

test('renderWebUiHtml: 正确嵌入版本号', () => {
  const html = renderWebUiHtml('0.5.0');
  assert.match(html, /v0\.5\.0/);
  assert.match(html, /id="authBanner"/);
  assert.match(html, /id="groupConfigModal"/);
  assert.match(html, /id="ovBalanceValue"/);
  assert.match(html, /id="ovBalanceTag"/);
  assert.doesNotMatch(html, /id="pluginCountBadge"/);
  assert.match(html, /id="builderPluginCount"/);
  assert.match(html, /id="chatSessionList"/);
  assert.match(html, /id="memFilterGroup"/);
  assert.match(html, /id="monTrendSvg"/);
});

test('WebUI API: 余额接口、群目录、记忆按群筛选、多会话分栏与自动命名', async () => {
  const env = await startTestServer();
  try {
    const bal = await (await fetch(`${env.baseUrl}/api/monitor/balance`)).json();
    assert.equal(bal.ok, true);
    assert.ok(bal.balance && typeof bal.balance.supported === 'boolean');

    // 写入群配置与两条群记忆
    await fetch(`${env.baseUrl}/api/groups/overrides`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        overrides: [{ channel: 'qq-onebot', conversationId: 'group:10086', label: '测试主群', groupName: '主群真名', enabled: true }],
      }),
    });
    await fetch(`${env.baseUrl}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'qq-onebot', scopeKind: 'group', scopeId: '10086', category: 'fact', content: 'A群记忆' }),
    });
    await fetch(`${env.baseUrl}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'qq-onebot', scopeKind: 'group', scopeId: '10087', category: 'fact', content: 'B群记忆' }),
    });

    const cat = await (await fetch(`${env.baseUrl}/api/groups/catalog`)).json();
    assert.equal(cat.ok, true);
    const g1 = cat.groups.find((g) => g.groupId === '10086');
    assert.ok(g1);
    assert.equal(g1.label, '测试主群');
    assert.equal(g1.groupName, '主群真名');

    const memsFiltered = await (await fetch(`${env.baseUrl}/api/memories?channel=qq-onebot&scopeKind=group&scopeId=10086`)).json();
    assert.equal(memsFiltered.total, 1);
    assert.equal(memsFiltered.memories[0].content, 'A群记忆');

    // 多会话创建、发送自动命名、查询、改名与删除
    const sRes = await (await fetch(`${env.baseUrl}/api/chat/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(sRes.ok, true);
    const sid = sRes.session.sessionId;
    const chatRes = await (await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid, text: '帮我查一下今天的天气情况', origin: 'local-webui', channel: 'local-webui' }),
    })).json();
    assert.equal(chatRes.ok, true);
    assert.equal(chatRes.sessionId, sid);
    assert.ok(chatRes.sessionTitle && chatRes.sessionTitle !== '新对话');

    const listMsgs = await (await fetch(`${env.baseUrl}/api/chat/sessions/${sid}/messages`)).json();
    assert.equal(listMsgs.messages.length, 2);

    const renRes = await (await fetch(`${env.baseUrl}/api/chat/sessions/${sid}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '天气查询' }),
    })).json();
    assert.equal(renRes.session.title, '天气查询');

    const delRes = await (await fetch(`${env.baseUrl}/api/chat/sessions/${sid}`, { method: 'DELETE' })).json();
    assert.equal(delRes.ok, true);
  } finally {
    await env.close();
  }
});

test('WebUI API: chatStyle、temperature、maxOutputTokens 与分群频率字段持久化及 /api/styles', async () => {
  const env = await startTestServer();
  try {
    const saveRes = await (await fetch(`${env.baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llm: { temperature: 0.9, maxOutputTokens: 600 },
        social: { proactiveMessageThreshold: 8, proactiveReplyProbability: 0.8, proactivePseudoRandomStep: 0.02, proactiveMinIntervalSeconds: 10 },
        chatStyle: {
          enabled: true,
          skillDir: 'data/chat-styles',
          primaryStyle: 'northern-netizen-chat',
          extraStyles: [{ style: 'naruto-mobile-chat', probability: 0.3, maxChars: 60, maxLines: 3 }],
          glossary: [{ term: 'ml', meaning: 'master love' }],
          bannedPatterns: ['首先', '作为AI'],
          replacements: [{ from: '……', to: '...' }],
          stripMarkdown: true,
          stripTrailingPeriod: true,
        },
        groupOverrides: [{
          channel: 'qq-onebot',
          conversationId: 'group:900900',
          enabled: true,
          proactiveInGroup: true,
          proactiveMessageThreshold: 20,
          proactiveReplyProbability: 0.25,
          proactiveMinIntervalSeconds: 15,
          enablePrimaryStyle: false,
        }],
      }),
    })).json();
    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.config.llm.temperature, 0.9);
    assert.equal(saveRes.config.llm.maxOutputTokens, 600);
    assert.equal(saveRes.config.social.proactiveMessageThreshold, 8);
    assert.equal(saveRes.config.chatStyle.enabled, true);
    assert.equal(saveRes.config.chatStyle.primaryStyle, 'northern-netizen-chat');
    assert.equal(saveRes.config.chatStyle.extraStyles[0].style, 'naruto-mobile-chat');
    assert.equal(saveRes.config.groupOverrides[0].proactiveMessageThreshold, 20);
    assert.equal(saveRes.config.groupOverrides[0].enablePrimaryStyle, false);

    const stylesRes = await (await fetch(`${env.baseUrl}/api/styles`)).json();
    assert.equal(stylesRes.ok, true);
    assert.ok(Array.isArray(stylesRes.styles));
  } finally {
    await env.close();
  }
});

test('balance-client: 智能识别余额/额度/API不支持并防止 Key 串厂', async () => {
  // 1) DeepSeek 官方 -> balance
  clearBalanceCache();
  const ds = await fetchAccountBalance(
    { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-ds-12345678' },
    {
      forceRefresh: true,
      fetchImpl: async (url) => {
        assert.equal(String(url), 'https://api.deepseek.com/user/balance');
        return new Response(JSON.stringify({
          balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '2.00', topped_up_balance: '10.34' }],
        }), { status: 200 });
      },
    },
  );
  assert.equal(ds.supported, true);
  assert.equal(ds.kind, 'balance');
  assert.equal(ds.providerLabel, 'DeepSeek');
  assert.equal(ds.balances[0].total, 12.34);

  // 2) provider=deepseek 但 baseUrl 为第三方域名 -> 绝不能请求 api.deepseek.com
  clearBalanceCache();
  const calledUrls = [];
  const relayUnsupported = await fetchAccountBalance(
    { provider: 'deepseek', baseUrl: 'https://relay.example.test/v1', model: 'deepseek-chat', apiKey: 'sk-relay-87654321' },
    {
      forceRefresh: true,
      fetchImpl: async (url) => {
        calledUrls.push(String(url));
        return new Response('Not Found', { status: 404 });
      },
    },
  );
  assert.ok(calledUrls.every((u) => !u.includes('api.deepseek.com')));
  assert.equal(relayUnsupported.supported, false);
  assert.equal(relayUnsupported.kind, 'unsupported');

  // 3) OpenRouter 子 Key: /credits 403 -> 自动降级 /auth/key 返回 quota
  clearBalanceCache();
  const orQuota = await fetchAccountBalance(
    { provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', apiKey: 'sk-or-11223344' },
    {
      forceRefresh: true,
      fetchImpl: async (url) => {
        if (String(url).includes('/credits')) return new Response('{}', { status: 403 });
        return new Response(JSON.stringify({ data: { limit: 10, usage: 2.5, limit_remaining: 7.5 } }), { status: 200 });
      },
    },
  );
  assert.equal(orQuota.supported, true);
  assert.equal(orQuota.kind, 'quota');
  assert.equal(orQuota.quota.remaining, 7.5);
  assert.equal(orQuota.quota.total, 10);

  // 4) 自定义 One-API 兼容中转站 -> quota（有限额度 + 无限额度）
  clearBalanceCache();
  const oneApi = await fetchAccountBalance(
    { provider: 'openai', baseUrl: 'https://oneapi.example.test/v1', model: 'gpt-4o', apiKey: 'sk-one-99887766' },
    {
      forceRefresh: true,
      fetchImpl: async (url) => {
        if (String(url).includes('/subscription')) {
          return new Response(JSON.stringify({ hard_limit_usd: 50 }), { status: 200 });
        }
        return new Response(JSON.stringify({ total_usage: 1250 }), { status: 200 });
      },
    },
  );
  assert.equal(oneApi.supported, true);
  assert.equal(oneApi.kind, 'quota');
  assert.equal(oneApi.quota.total, 50);
  assert.equal(oneApi.quota.used, 12.5);
  assert.equal(oneApi.quota.remaining, 37.5);

  clearBalanceCache();
  const oneApiUnlimited = await fetchAccountBalance(
    { provider: 'openai', baseUrl: 'https://oneapi.example.test/v1', model: 'gpt-4o', apiKey: 'sk-one-unlimited' },
    {
      forceRefresh: true,
      fetchImpl: async () => new Response(JSON.stringify({ unlimited_quota: true }), { status: 200 }),
    },
  );
  assert.equal(oneApiUnlimited.supported, true);
  assert.equal(oneApiUnlimited.kind, 'quota');
  assert.equal(oneApiUnlimited.quota.unlimited, true);

  // 5) Gemini / OpenAI 官方 -> 零网络请求直接 unsupported
  clearBalanceCache();
  let unexpectedCalls = 0;
  const gem = await fetchAccountBalance(
    { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'AIza-test' },
    { forceRefresh: true, fetchImpl: async () => { unexpectedCalls += 1; return new Response('{}', { status: 200 }); } },
  );
  const oai = await fetchAccountBalance(
    { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', apiKey: 'sk-oai-test' },
    { forceRefresh: true, fetchImpl: async () => { unexpectedCalls += 1; return new Response('{}', { status: 200 }); } },
  );
  assert.equal(unexpectedCalls, 0);
  assert.equal(gem.supported, false);
  assert.equal(gem.kind, 'unsupported');
  assert.equal(oai.supported, false);
  assert.equal(oai.kind, 'unsupported');
});
