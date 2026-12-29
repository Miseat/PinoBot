import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PinoSqliteStore } from '../../core/dist/index.js';
import {
  LocalFileSandbox,
  SNAPSHOT_DIR_NAME,
  TRASH_DIR_NAME,
  createFileSandboxTools,
  decodeBingUrl,
  isBlockedSsrfHost,
  parseBingHtml,
  createReadWebpageTool,
} from '../dist/index.js';

async function setupSandbox() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pinobot-sandbox-'));
  const workDir = path.join(base, 'work');
  const siblingSecretDir = path.join(base, 'work-secret');
  const outsideDir = path.join(base, 'outside');
  const secretsDir = path.join(workDir, 'secrets');
  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(siblingSecretDir, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.mkdir(secretsDir, { recursive: true });
  await fs.writeFile(path.join(siblingSecretDir, 'token.txt'), 'TOP_SECRET', 'utf8');
  await fs.writeFile(path.join(outsideDir, 'escape.txt'), 'ESCAPED', 'utf8');
  await fs.writeFile(path.join(secretsDir, 'api.key'), 'KEY_DATA', 'utf8');
  await fs.writeFile(path.join(workDir, 'demo.sqlite'), 'SQLITE_DUMMY', 'utf8');

  const store = new PinoSqliteStore(':memory:');
  const sandbox = new LocalFileSandbox({ store });
  const grant = await sandbox.addGrant({
    id: 'g_work',
    label: '工作区',
    dirPath: workDir,
    access: 'read-write',
    allowInOwnerDirect: true,
    allowReadInGroup: false,
  });

  return {
    base,
    workDir,
    siblingSecretDir,
    outsideDir,
    store,
    sandbox,
    grant,
    async cleanup() {
      store.close();
      await fs.rm(base, { recursive: true, force: true });
    },
  };
}

test('FileSandbox: 拦截 ../ 穿越、前缀欺骗(work vs work-secret)与黑名单目录', async () => {
  const env = await setupSandbox();
  try {
    await assert.rejects(
      () => env.sandbox.readFile(path.join(env.workDir, '..', 'work-secret', 'token.txt'), 'local-webui'),
      /不在任何已授权工作目录/,
    );
    await assert.rejects(
      () => env.sandbox.readFile(path.join(env.siblingSecretDir, 'token.txt'), 'local-webui'),
      /不在任何已授权工作目录/,
    );
    await assert.rejects(
      () => env.sandbox.readFile(path.join(env.workDir, 'secrets', 'api.key'), 'local-webui'),
      /受保护目录|敏感路径/,
    );
    await assert.rejects(
      () => env.sandbox.readFile(path.join(env.workDir, 'demo.sqlite'), 'local-webui'),
      /数据库文件/,
    );
    await assert.rejects(
      () => env.sandbox.readFile(path.join(env.workDir, TRASH_DIR_NAME, 'x'), 'local-webui'),
      /受保护目录|敏感路径/,
    );
    await assert.rejects(
      () => env.sandbox.readFile(path.join(env.workDir, SNAPSHOT_DIR_NAME, 'x'), 'local-webui'),
      /受保护目录|敏感路径/,
    );
  } finally {
    await env.cleanup();
  }
});

test('FileSandbox: 拦截软链接/Junction 指向授权目录外逃逸', async () => {
  const env = await setupSandbox();
  try {
    const linkPath = path.join(env.workDir, 'link-out');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.symlink(env.outsideDir, linkPath, linkType);

    await assert.rejects(
      () => env.sandbox.readFile(path.join(linkPath, 'escape.txt'), 'local-webui'),
      /不在任何已授权工作目录/,
    );
  } finally {
    await env.cleanup();
  }
});

test('FileSandbox: 群聊硬禁止写删与未开放群只读，非主人私聊同样只读禁写', async () => {
  const env = await setupSandbox();
  try {
    const target = path.join(env.workDir, 'hello.txt');
    const created = await env.sandbox.createFile(target, 'hi', 'owner-direct');

    await assert.rejects(
      () => env.sandbox.readFile(target, 'group'),
      /未开放群聊只读/,
    );
    await assert.rejects(
      () => env.sandbox.createFile(path.join(env.workDir, 'g.txt'), 'nope', 'group'),
      /群聊来源硬禁止/,
    );
    await assert.rejects(
      () => env.sandbox.softDelete(target, 'group'),
      /群聊来源硬禁止/,
    );
    // 非主人私聊（member-direct）严禁写/删/看回收站/回滚快照
    await assert.rejects(
      () => env.sandbox.createFile(path.join(env.workDir, 'm.txt'), 'nope', 'member-direct'),
      /仅主人私聊或本机控制台/,
    );
    await assert.rejects(
      () => env.sandbox.patchFile(target, 'hi', 'hacked', 'member-direct'),
      /仅主人私聊或本机控制台/,
    );
    await assert.rejects(
      () => env.sandbox.softDelete(target, 'member-direct'),
      /仅主人私聊或本机控制台/,
    );
    await assert.rejects(
      () => env.sandbox.listTrash(undefined, { origin: 'member-direct' }),
      /仅主人/,
    );
    assert.equal((await env.sandbox.restoreFromTrash('trash_fake', 'member-direct')).ok, false);
    assert.equal((await env.sandbox.purgeTrash('trash_fake', 'member-direct')).ok, false);
    assert.equal((await env.sandbox.rollbackSnapshot(created.snapshot.snapshotId, 'member-direct')).ok, false);

    // 若目录开放群聊/非主人只读，则 member-direct 可以只读
    await env.sandbox.addGrant({
      label: 'public-ro',
      dirPath: env.workDir,
      access: 'read-write',
      allowInOwnerDirect: true,
      allowReadInGroup: true,
    });
    const readRes = await env.sandbox.readFile(target, 'member-direct');
    assert.equal(readRes.content, 'hi');
    await assert.rejects(
      () => env.sandbox.patchFile(target, 'hi', 'nope', 'member-direct'),
      /仅主人私聊或本机控制台/,
    );
  } finally {
    await env.cleanup();
  }
});

test('FileSandbox: create -> patch -> expectedSha256 校验 -> rollbackSnapshot 字节级还原', async () => {
  const env = await setupSandbox();
  try {
    const target = path.join(env.workDir, 'app.conf');
    const created = await env.sandbox.createFile(target, 'port=3000\nmode=dev\n', 'local-webui');
    assert.equal(created.diff.operation, 'create');

    const firstRead = await env.sandbox.readFile(target, 'local-webui');
    assert.equal(firstRead.content, 'port=3000\nmode=dev\n');

    // 错误的 expectedSha256 必须拦截
    await assert.rejects(
      () => env.sandbox.patchFile(target, 'mode=dev', 'mode=prod', 'local-webui', undefined, 'deadbeef'),
      /乐观锁校验失败/,
    );

    const patched = await env.sandbox.patchFile(
      target,
      'mode=dev',
      'mode=prod',
      'local-webui',
      undefined,
      firstRead.sha256,
    );
    assert.equal(patched.diff.operation, 'patch');
    assert.equal(await fs.readFile(target, 'utf8'), 'port=3000\nmode=prod\n');

    // 回滚 patch 快照
    const rb1 = await env.sandbox.rollbackSnapshot(patched.snapshot.snapshotId);
    assert.equal(rb1.ok, true);
    assert.equal(await fs.readFile(target, 'utf8'), 'port=3000\nmode=dev\n');

    // 回滚 create 快照 -> 文件移除
    const rb2 = await env.sandbox.rollbackSnapshot(created.snapshot.snapshotId);
    assert.equal(rb2.ok, true);
    await assert.rejects(() => fs.access(target));
  } finally {
    await env.cleanup();
  }
});

test('FileSandbox: softDelete 同分区回收站 + listTrash + 三策略同名冲突安全回滚', async () => {
  const env = await setupSandbox();
  try {
    const target = path.join(env.workDir, 'report.txt');
    await env.sandbox.createFile(target, 'OLD_CONTENT', 'local-webui');

    // listDir 默认隐藏内部快照与回收站目录
    const listedBefore = await env.sandbox.listDir(env.workDir, 'local-webui');
    assert.equal(listedBefore.some((e) => e.includes(SNAPSHOT_DIR_NAME) || e.includes(TRASH_DIR_NAME)), false);

    // 软删除进回收站
    const delRes = await env.sandbox.softDelete(target, 'owner-direct');
    await assert.rejects(() => fs.access(target));
    assert.ok(delRes.trashItem.trashPath.startsWith(path.join(env.workDir, TRASH_DIR_NAME)));

    const trashList = await env.sandbox.listTrash(env.grant.id);
    assert.equal(trashList.length, 1);
    assert.equal(trashList[0].trashId, delRes.trashItem.trashId);

    // 制造同名冲突：删除后又新建了 report.txt
    await env.sandbox.createFile(target, 'NEW_CONTENT', 'local-webui');

    // 1) abort 策略：拒绝覆盖且保留回收站 active
    const abortRes = await env.sandbox.restoreFromTrash(delRes.trashItem.trashId, 'local-webui', { conflict: 'abort' });
    assert.equal(abortRes.ok, false);
    assert.match(abortRes.error || '', /abort/);
    assert.equal(await fs.readFile(target, 'utf8'), 'NEW_CONTENT');

    // 2) backup_existing 默认策略：先给 NEW_CONTENT 拍快照，再还原 OLD_CONTENT
    const backupRes = await env.sandbox.restoreFromTrash(delRes.trashItem.trashId, 'local-webui', {
      conflict: 'backup_existing',
    });
    assert.equal(backupRes.ok, true);
    assert.equal(backupRes.conflictHandled, 'backup_existing');
    assert.ok(backupRes.existingBackupSnapshotId);
    assert.equal(await fs.readFile(target, 'utf8'), 'OLD_CONTENT');

    // 被顶替的 NEW_CONTENT 仍可通过二次快照无损找回
    const restoreNew = await env.sandbox.rollbackSnapshot(backupRes.existingBackupSnapshotId);
    assert.equal(restoreNew.ok, true);
    assert.equal(await fs.readFile(target, 'utf8'), 'NEW_CONTENT');

    // 3) rename 策略：再次软删 -> 建同名新文件 -> 以 rename 方式共存还原
    const del2 = await env.sandbox.softDelete(target, 'local-webui');
    await env.sandbox.createFile(target, 'THIRD_CONTENT', 'local-webui');
    const renameRes = await env.sandbox.restoreFromTrash(del2.trashItem.trashId, 'local-webui', {
      conflict: 'rename',
    });
    assert.equal(renameRes.ok, true);
    assert.equal(renameRes.conflictHandled, 'rename');
    assert.notEqual(renameRes.restoredPath, target);
    assert.equal(await fs.readFile(target, 'utf8'), 'THIRD_CONTENT');
    assert.equal(await fs.readFile(renameRes.restoredPath, 'utf8'), 'NEW_CONTENT');
  } finally {
    await env.cleanup();
  }
});

test('Web 工具: SSRF 内网/云元数据地址拦截与 Bing URL 解码解析', async () => {
  assert.ok(isBlockedSsrfHost('http://127.0.0.1:8080/admin'));
  assert.ok(isBlockedSsrfHost('http://localhost:3000'));
  assert.ok(isBlockedSsrfHost('http://169.254.169.254/latest/meta-data/'));
  assert.ok(isBlockedSsrfHost('http://10.0.0.5/internal'));
  assert.ok(isBlockedSsrfHost('http://192.168.1.1/'));
  assert.ok(isBlockedSsrfHost('http://[::1]/'));
  assert.ok(isBlockedSsrfHost('file:///etc/passwd'));
  assert.equal(isBlockedSsrfHost('https://example.com/article'), null);

  const readTool = createReadWebpageTool({
    fetchImpl: async () => new Response('should-not-call', { status: 200 }),
  });
  const ssrfOut = JSON.parse(await readTool.execute({ url: 'http://169.254.169.254/latest/meta-data/' }, {
    runId: 'r1',
    origin: 'local-webui',
    channel: 'local-webui',
    conversationId: 'c1',
    senderId: 'u1',
    senderRole: 'owner',
    taintedByUntrustedInput: false,
    signal: new AbortController().signal,
    traceId: 't1',
  }));
  assert.equal(ssrfOut.ok, false);
  assert.match(ssrfOut.error, /SSRF/);

  const encoded = Buffer.from('https://example.org/hello?a=1', 'utf8').toString('base64url');
  const bingUrl = `https://cn.bing.com/ck/a?u=a1${encoded}`;
  assert.equal(decodeBingUrl(bingUrl), 'https://example.org/hello?a=1');

  const html = `
    <li class="b_algo">
      <h2><a href="${bingUrl}">Example Title</a></h2>
      <p>Snippet <b>body</b> text</p>
    </li>
  `;
  const parsed = parseBingHtml(html, 5);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, 'Example Title');
  assert.equal(parsed[0].url, 'https://example.org/hello?a=1');
  assert.equal(parsed[0].snippet, 'Snippet body text');
});

test('FileSandbox: list_workspace_grants 工具空目录提示与按 origin 过滤 + 未授权报错附带目录清单', async () => {
  // 1) 空授权目录场景
  const emptyStore = new PinoSqliteStore(':memory:');
  const emptySandbox = new LocalFileSandbox({ store: emptyStore });
  const emptyTools = createFileSandboxTools(emptySandbox);
  const grantsTool = emptyTools.find((t) => t.name === 'list_workspace_grants');
  assert.ok(grantsTool);
  const emptyOut = JSON.parse(await grantsTool.execute({}, {
    runId: 'r_e', origin: 'owner-direct', channel: 'qq-onebot', conversationId: 'private:1',
    senderId: '1', senderRole: 'owner', taintedByUntrustedInput: false,
    signal: new AbortController().signal, traceId: 't_e',
  }));
  assert.equal(emptyOut.ok, true);
  assert.equal(emptyOut.count, 0);
  assert.match(emptyOut.hint, /安全与目录授权/);
  await assert.rejects(
    () => emptySandbox.listDir('/', 'owner-direct'),
    /不在任何已授权工作目录.*尚未配置任何授权目录/,
  );
  emptyStore.close();

  // 2) 有授权目录场景：按 origin 过滤且未授权报错附带可用目录清单
  const env = await setupSandbox();
  try {
    const tools = createFileSandboxTools(env.sandbox);
    const listGrantsTool = tools.find((t) => t.name === 'list_workspace_grants');
    const ownerRes = JSON.parse(await listGrantsTool.execute({}, {
      runId: 'r_o', origin: 'owner-direct', channel: 'qq-onebot', conversationId: 'private:1',
      senderId: '1', senderRole: 'owner', taintedByUntrustedInput: false,
      signal: new AbortController().signal, traceId: 't_o',
    }));
    assert.equal(ownerRes.count, 1);
    assert.equal(ownerRes.grants[0].label, '工作区');

    const groupRes = JSON.parse(await listGrantsTool.execute({}, {
      runId: 'r_g', origin: 'group', channel: 'qq-onebot', conversationId: 'group:1',
      senderId: '2', senderRole: 'member', taintedByUntrustedInput: false,
      signal: new AbortController().signal, traceId: 't_g',
    }));
    assert.equal(groupRes.count, 0);

    await assert.rejects(
      () => env.sandbox.listDir(env.outsideDir, 'owner-direct'),
      /不在任何已授权工作目录.*当前可用授权目录：工作区/,
    );
  } finally {
    await env.cleanup();
  }
});
