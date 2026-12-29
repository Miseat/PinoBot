import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PinoSqliteStore } from '../../core/dist/index.js';
import { LocalFileSandbox } from '../../tools/dist/index.js';
import { PinoConfigStore, createWebUiServer, renderWebUiHtml } from '../dist/index.js';

async function startTestServer() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pinobot-webui-'));
  const workDir = path.join(base, 'work');
  const secretsDir = path.join(base, 'secrets');
  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(secretsDir, { recursive: true });

  const store = new PinoSqliteStore(':memory:');
  const configStore = new PinoConfigStore(path.join(secretsDir, 'config.json'));
  const sandbox = new LocalFileSandbox({
    store,
    extraBlockedRoots: [secretsDir],
  });
  const server = createWebUiServer({ store, sandbox, configStore, version: '0.1.0' });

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
    async close() {
      await new Promise((resolve) => server.close(resolve));
      store.close();
      await fs.rm(base, { recursive: true, force: true });
    },
  };
}

test('WebUI: 鉴权保护与 API Key 严格脱敏（绝不回传明文）', async () => {
  const env = await startTestServer();
  try {
    // 1. 首页 HTML 含五大模块
    const htmlRes = await fetch(`${env.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /对话与审批/);
    assert.match(html, /授权目录与快照/);
    assert.match(html, /回收站/);
    assert.match(html, /Trace 回放/);
    assert.match(html, /模型与安全设置/);

    // 校验前端内联 script 无语法错误
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(scriptMatch);
    // 用 Function 构造做纯语法解析（不执行）
    assert.doesNotThrow(() => new Function(scriptMatch[1]));

    // 2. 写入明文 API Key 与 adminToken
    const setRes = await fetch(`${env.baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llm: { mode: 'live', apiKey: 'sk-super-secret-99887766' },
        security: { adminToken: 'my-admin-pass-123' },
      }),
    });
    assert.equal(setRes.status, 200);
    const setBody = await setRes.text();
    assert.equal(setBody.includes('sk-super-secret-99887766'), false);
    assert.equal(setBody.includes('my-admin-pass-123'), false);

    // 3. 未带 Token 访问受保护 API 必返 401
    const unauth = await fetch(`${env.baseUrl}/api/config`);
    assert.equal(unauth.status, 401);

    // 4. 带正确 Token 访问返回 200 且仍严格脱敏
    const authed = await fetch(`${env.baseUrl}/api/config`, {
      headers: { Authorization: 'Bearer my-admin-pass-123' },
    });
    assert.equal(authed.status, 200);
    const rawJson = await authed.text();
    assert.equal(rawJson.includes('sk-super-secret-99887766'), false);
    assert.equal(rawJson.includes('my-admin-pass-123'), false);
    const parsed = JSON.parse(rawJson);
    assert.equal(parsed.config.llm.hasApiKey, true);
    assert.equal(parsed.config.llm.apiKeyMasked, 'sk-****7766');
    assert.equal(parsed.config.security.hasAdminToken, true);
  } finally {
    await env.close();
  }
});

test('WebUI E2E: 授权目录(拦截 secrets) -> 演练对话创建/软删挂起 -> 批准恢复 -> 回收站冲突安全回滚 -> Trace 回放', async () => {
  const env = await startTestServer();
  try {
    // 1. 尝试授权 secrets 目录必须返回 400
    const badGrant = await fetch(`${env.baseUrl}/api/grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'bad', dirPath: env.secretsDir, access: 'read-write' }),
    });
    assert.equal(badGrant.status, 400);

    // 2. 正常授权 workDir
    const okGrant = await fetch(`${env.baseUrl}/api/grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: '测试区', dirPath: env.workDir, access: 'read-write' }),
    });
    assert.equal(okGrant.status, 200);

    const filePath = path.join(env.workDir, 'demo.txt');

    // 3. 模拟群聊写文件必须被硬拦截（无法创建 demo.txt）
    const groupChat = await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: 'group', text: `新建 ${filePath} 内容: GROUP_BLOCK` }),
    });
    const groupJson = await groupChat.json();
    assert.match(groupJson.replyText || '', /群聊来源禁止/);
    await assert.rejects(() => fs.access(filePath));

    // 4. 本机控制台新建 demo.txt
    const createChat = await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: 'local-webui', text: `新建 ${filePath} 内容: ORIGINAL_V1` }),
    });
    const createJson = await createChat.json();
    assert.equal(createJson.status, 'completed');
    assert.equal(await fs.readFile(filePath, 'utf8'), 'ORIGINAL_V1');

    // 5. 发起软删除 -> 触发审批挂起卡片
    const delChat = await fetch(`${env.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: 'owner-direct', text: `删除 ${filePath}` }),
    });
    const delJson = await delChat.json();
    assert.equal(delJson.status, 'awaiting_approval');
    assert.equal(delJson.tickets.length, 1);
    const ticketId = delJson.tickets[0].ticketId;

    // 6. 批准审批单 -> 断点恢复软删除进回收站
    const decideRes = await fetch(`${env.baseUrl}/api/tickets/${ticketId}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', actorId: 'owner_local' }),
    });
    const decideJson = await decideRes.json();
    assert.equal(decideJson.status, 'completed');
    await assert.rejects(() => fs.access(filePath));

    // 7. 制造同名冲突并验证回收站 backup_existing 还原
    await fs.writeFile(filePath, 'CONFLICT_V2', 'utf8');
    const trashRes = await fetch(`${env.baseUrl}/api/trash`);
    const trashJson = await trashRes.json();
    assert.equal(trashJson.items.length, 1);
    const trashId = trashJson.items[0].trashId;

    const restoreRes = await fetch(`${env.baseUrl}/api/trash/${trashId}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conflict: 'backup_existing' }),
    });
    const restoreJson = await restoreRes.json();
    assert.equal(restoreJson.ok, true);
    assert.equal(restoreJson.conflictHandled, 'backup_existing');
    assert.ok(restoreJson.existingBackupSnapshotId);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'ORIGINAL_V1');

    // 8. 回滚被顶替的备份快照可找回 CONFLICT_V2
    const rbRes = await fetch(`${env.baseUrl}/api/snapshots/${restoreJson.existingBackupSnapshotId}/rollback`, {
      method: 'POST',
    });
    assert.equal(rbRes.status, 200);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'CONFLICT_V2');

    // 9. 验证 Trace 回放接口完整记录 llm -> approval -> tool
    const traceRes = await fetch(`${env.baseUrl}/api/runs/${delJson.runId}`);
    assert.equal(traceRes.status, 200);
    const traceJson = await traceRes.json();
    const stepTypes = new Set(traceJson.steps.map((s) => s.stepType));
    assert.ok(stepTypes.has('llm'));
    assert.ok(stepTypes.has('approval'));
    assert.ok(stepTypes.has('tool'));
  } finally {
    await env.close();
  }
});

test('renderWebUiHtml: 正确嵌入版本号', () => {
  const html = renderWebUiHtml('0.1.0');
  assert.match(html, /v0\.1\.0/);
});
