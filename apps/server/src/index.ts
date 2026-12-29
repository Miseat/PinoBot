/**
 * PinoBot 本地 / Linux 无头服务端入口。
 *
 * 环境变量：
 * - PINOBOT_HOST（默认 127.0.0.1）
 * - PINOBOT_PORT（默认 3210）
 * - PINOBOT_DATA_DIR（默认 <repoRoot>/data）
 * - PINOBOT_SECRETS_DIR（默认 <repoRoot>/secrets）
 */

import * as path from 'node:path';
import { PinoSqliteStore } from '@pinobot/core';
import { LocalFileSandbox } from '@pinobot/tools';
import { PinoConfigStore, createWebUiServer } from '@pinobot/webui';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const host = process.env.PINOBOT_HOST || '127.0.0.1';
const port = Math.max(0, Number(process.env.PINOBOT_PORT ?? 3210));
const dataDir = path.resolve(process.env.PINOBOT_DATA_DIR || path.join(repoRoot, 'data'));
const secretsDir = path.resolve(process.env.PINOBOT_SECRETS_DIR || path.join(repoRoot, 'secrets'));
const dbPath = path.join(dataDir, 'pinobot.sqlite');
const configPath = path.join(secretsDir, 'config.json');

const store = new PinoSqliteStore(dbPath);
const configStore = new PinoConfigStore(configPath);
const sandbox = new LocalFileSandbox({
  store,
  // 硬黑名单保护核心源码、密钥目录与数据库目录，杜绝自改核心
  extraBlockedRoots: [
    secretsDir,
    dataDir,
    path.join(repoRoot, 'packages'),
    path.join(repoRoot, 'apps'),
  ],
});

const server = createWebUiServer({
  store,
  sandbox,
  configStore,
  version: '0.1.0',
});

server.listen(port, host, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const pubCfg = configStore.getPublicConfig();
  console.log('==============================================');
  console.log('  PinoBot Server v0.1.0 已启动');
  console.log(`  控制台地址: http://${host}:${actualPort}`);
  console.log(`  数据库路径: ${dbPath}`);
  console.log(`  当前模式  : ${pubCfg.llm.mode === 'live' && pubCfg.llm.hasApiKey ? '真实大模型 (live)' : '离线演练模式 (demo)'}`);
  console.log(`  访问鉴权  : ${pubCfg.security.hasAdminToken ? '已开启' : '未开启（默认仅监听本机）'}`);
  console.log('==============================================');
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[PinoBot] 收到 ${signal}，正在优雅关闭...`);
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => {
    store.close();
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
