#!/usr/bin/env node
/**
 * PinoBot 命令行入口（CLI）。
 *
 * 支持子命令：
 * - pinobot / pinobot start [--port|-p <num>] [--host|-H <addr>] [--home <dir>]
 * - pinobot doctor
 * - pinobot update
 * - pinobot --version | -v | version
 * - pinobot --help | -h | help
 */

import * as os from 'node:os';
import * as path from 'node:path';
import { readPackageVersion, startServer } from './index';

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 5;

function printHelp(version: string): void {
  console.log(`PinoBot v${version} — 一个拟人聊天与智能群管 Agent

用法:
  pinobot [start] [选项]     启动 PinoBot 控制台与运行时服务
  pinobot doctor             检查运行环境（Node.js / node:sqlite / 数据目录）
  pinobot update             显示当前平台的一键更新命令
  pinobot --version, -v      查看版本号
  pinobot --help, -h         显示帮助信息

选项:
  -p, --port <端口>          监听端口（默认 3210，或读取 PINOBOT_PORT）
  -H, --host <地址>          监听地址（默认 127.0.0.1，或读取 PINOBOT_HOST）
      --home <目录>          数据根目录（存放 data/、secrets/、user-plugins/）

常用环境变量:
  PINOBOT_HOME               默认数据根目录（一键安装默认为 ~/.pinobot）
  PINOBOT_HOST               监听地址（公网暴露前请先在控制台开启访问鉴权）
  PINOBOT_PORT               监听端口
  PINOBOT_TZ                 时区（默认 Asia/Shanghai）
  PINOBOT_DATA_DIR           自定义数据库目录
  PINOBOT_SECRETS_DIR        自定义配置与密钥目录
  PINOBOT_PLUGINS_DIR        自定义插件目录

更新命令:
  Windows (PowerShell):
    irm https://raw.githubusercontent.com/Miseat/PinoBot/main/install.ps1 | iex
  Linux / macOS:
    curl -fsSL https://raw.githubusercontent.com/Miseat/PinoBot/main/install.sh | bash
`);
}

function checkNodeVersion(raw: string): boolean {
  const clean = raw.replace(/^v/, '').split('.');
  const major = Number(clean[0] || 0);
  const minor = Number(clean[1] || 0);
  return major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR);
}

function runDoctor(version: string): void {
  const nodeOk = checkNodeVersion(process.version);
  let sqliteOk = false;
  let sqliteNote = '';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sqlite = require('node:sqlite');
    sqliteOk = typeof sqlite?.DatabaseSync === 'function';
    sqliteNote = sqliteOk ? 'DatabaseSync 可用' : '缺少 DatabaseSync';
  } catch (err: any) {
    sqliteNote = err?.message || String(err);
  }
  const homeDir = process.env.PINOBOT_HOME
    ? path.resolve(process.env.PINOBOT_HOME)
    : path.join(os.homedir(), '.pinobot');

  console.log(`PinoBot v${version} 环境诊断`);
  console.log(`- Node.js   : ${process.version} ${nodeOk ? '[OK]' : `[FAIL: 需要 >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0]`}`);
  console.log(`- SQLite    : ${sqliteOk ? '[OK]' : '[FAIL]'} (${sqliteNote})`);
  console.log(`- 平台架构  : ${process.platform} / ${process.arch}`);
  console.log(`- 默认数据目录: ${homeDir}`);
  console.log(`- 时区配置  : ${process.env.PINOBOT_TZ || process.env.TZ || 'Asia/Shanghai (默认)'}`);

  if (!nodeOk || !sqliteOk) {
    process.exitCode = 1;
  }
}

function printUpdate(): void {
  console.log('请运行对应平台的一键更新命令（不会覆盖你的 data/、secrets/、user-plugins/ 数据）：');
  if (process.platform === 'win32') {
    console.log('\n  irm https://raw.githubusercontent.com/Miseat/PinoBot/main/install.ps1 | iex\n');
  } else {
    console.log('\n  curl -fsSL https://raw.githubusercontent.com/Miseat/PinoBot/main/install.sh | bash\n');
  }
}

function main(): void {
  const version = readPackageVersion();
  const argv = process.argv.slice(2);
  const first = argv[0];

  if (first === '--version' || first === '-v' || first === 'version') {
    console.log(`PinoBot v${version}`);
    return;
  }
  if (first === '--help' || first === '-h' || first === 'help') {
    printHelp(version);
    return;
  }
  if (first === 'doctor') {
    runDoctor(version);
    return;
  }
  if (first === 'update') {
    printUpdate();
    return;
  }

  let idx = first === 'start' ? 1 : 0;
  let host: string | undefined;
  let port: number | undefined;
  let homeDir: string | undefined;

  while (idx < argv.length) {
    const arg = argv[idx];
    if (arg === '--help' || arg === '-h') {
      printHelp(version);
      return;
    }
    if (arg === '--version' || arg === '-v') {
      console.log(`PinoBot v${version}`);
      return;
    }
    if ((arg === '--port' || arg === '-p') && argv[idx + 1]) {
      const parsed = Number(argv[idx + 1]);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 65535) {
        console.error(`无效端口: ${argv[idx + 1]}`);
        process.exit(1);
      }
      port = parsed;
      idx += 2;
      continue;
    }
    if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 65535) {
        console.error(`无效端口: ${arg.slice('--port='.length)}`);
        process.exit(1);
      }
      port = parsed;
      idx += 1;
      continue;
    }
    if ((arg === '--host' || arg === '-H') && argv[idx + 1]) {
      host = argv[idx + 1];
      idx += 2;
      continue;
    }
    if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
      idx += 1;
      continue;
    }
    if (arg === '--home' && argv[idx + 1]) {
      homeDir = argv[idx + 1];
      idx += 2;
      continue;
    }
    if (arg.startsWith('--home=')) {
      homeDir = arg.slice('--home='.length);
      idx += 1;
      continue;
    }
    console.error(`未知参数: ${arg}（运行 pinobot --help 查看用法）`);
    process.exit(1);
  }

  void startServer({ host, port, homeDir });
}

main();
