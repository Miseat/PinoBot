import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PinoSqliteStore } from '../../core/dist/index.js';
import { LocalFileSandbox } from '../../tools/dist/index.js';
import { PluginHost, PluginMarketplaceClient } from '../../plugin-host/dist/index.js';
import { PinoConfigStore, createWebUiServer, renderWebUiHtml } from '../dist/index.js';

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
    for (const label of ['对话与审批', '授权目录与快照', '回收站', '插件工坊', '插件市场', '通道与记忆', 'Trace 回放', '模型与安全设置', '新手 3 分钟向导']) {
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
        },
      }),
    });
    assert.equal(setRes.status, 200);
    const setBody = await setRes.text();
    assert.equal(setBody.includes('sk-super-secret-99887766'), false);
    assert.equal(setBody.includes('my-admin-pass-123'), false);
    assert.equal(setBody.includes('dt_secret_xyz987'), false);
    assert.equal(setBody.includes('fs_secret_abc654'), false);

    const unauth = await fetch(`${env.baseUrl}/api/config`);
    assert.equal(unauth.status, 401);

    const authed = await fetch(`${env.baseUrl}/api/config`, {
      headers: { Authorization: 'Bearer my-admin-pass-123' },
    });
    assert.equal(authed.status, 200);
    const rawJson = await authed.text();
    assert.equal(rawJson.includes('dt_secret_xyz987'), false);
    assert.equal(rawJson.includes('fs_secret_abc654'), false);
    const parsed = JSON.parse(rawJson);
    assert.equal(parsed.config.llm.apiKeyMasked, 'sk-****7766');
    assert.equal(parsed.config.channels.dingtalk.hasClientSecret, true);
    assert.equal(parsed.config.channels.feishu.hasAppSecret, true);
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
    // 1. 通道状态
    const chRes = await (await fetch(`${env.baseUrl}/api/channels/status`)).json();
    assert.equal(chRes.channels.length, 2);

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

test('renderWebUiHtml: 正确嵌入版本号', () => {
  const html = renderWebUiHtml('0.4.0');
  assert.match(html, /v0\.4\.0/);
});
