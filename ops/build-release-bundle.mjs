#!/usr/bin/env node
/**
 * 构建 PinoBot 零第三方运行时依赖的自包含纯 Node 运行时包。
 *
 * 产物位置：_tmp/release-bundle/
 * - pinobot-v<version>-runtime.tar.gz
 * - pinobot-v<version>-runtime.zip
 * - SHA256SUMS.txt
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const version = String(rootPkg.version || '0.1.0').trim();
const tag = version.startsWith('v') ? version : `v${version}`;

const stageRoot = path.join(repoRoot, '_tmp', 'release-stage');
const runtimeDir = path.join(stageRoot, 'pinobot-runtime');
const outDir = path.join(repoRoot, '_tmp', 'release-bundle');

const workspacePkgs = ['core', 'tools', 'adapters', 'plugin-host', 'webui'];

function copyDir(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required directory: ${src} (run pnpm build first)`);
  }
  fs.cpSync(src, dst, { recursive: true });
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

fs.rmSync(stageRoot, { recursive: true, force: true });
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(runtimeDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. 顶层运行时元信息与文档
fs.writeFileSync(
  path.join(runtimeDir, 'package.json'),
  JSON.stringify(
    {
      name: 'pinobot-runtime',
      private: true,
      version,
      description: 'PinoBot — 一个拟人聊天与智能群管 Agent（预编译运行时）',
      engines: { node: '>=22.5.0' },
      bin: { pinobot: 'bin/pinobot.js' },
      license: 'MIT',
    },
    null,
    2,
  ) + '\n',
  'utf8',
);

for (const docFile of ['README.md', 'CHANGELOG.md', 'LICENSE']) {
  const src = path.join(repoRoot, docFile);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(runtimeDir, docFile));
  }
}

// 2. CLI 启动引导脚本（默认数据目录 ~/.pinobot）
const binDir = path.join(runtimeDir, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const launcher = `#!/usr/bin/env node
'use strict';
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
const hasHomeArg = args.some((a) => a === '--home' || a.startsWith('--home='));
if (!process.env.PINOBOT_HOME && !hasHomeArg) {
  process.env.PINOBOT_HOME = path.join(os.homedir(), '.pinobot');
}
if (!process.env.PINOBOT_REGISTRY_URL) {
  process.env.PINOBOT_REGISTRY_URL = path.resolve(__dirname, '..', 'marketplace-sample', 'registry.json');
}
require(path.resolve(__dirname, '..', 'apps', 'server', 'dist', 'cli.js'));
`;
const launcherPath = path.join(binDir, 'pinobot.js');
fs.writeFileSync(launcherPath, launcher, 'utf8');
try {
  fs.chmodSync(launcherPath, 0o755);
} catch {
  // Windows ignores POSIX mode bits
}

// 3. apps/server 产物
const serverOut = path.join(runtimeDir, 'apps', 'server');
fs.mkdirSync(serverOut, { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'apps', 'server', 'package.json'), path.join(serverOut, 'package.json'));
copyDir(path.join(repoRoot, 'apps', 'server', 'dist'), path.join(serverOut, 'dist'));

// 4. marketplace-sample
copyDir(path.join(repoRoot, 'marketplace-sample'), path.join(runtimeDir, 'marketplace-sample'));

// 5. @pinobot/* 工作区包（仅 package.json + dist）
for (const name of workspacePkgs) {
  const pkgSrc = path.join(repoRoot, 'packages', name);
  const pkgDst = path.join(runtimeDir, 'node_modules', '@pinobot', name);
  fs.mkdirSync(pkgDst, { recursive: true });
  fs.copyFileSync(path.join(pkgSrc, 'package.json'), path.join(pkgDst, 'package.json'));
  copyDir(path.join(pkgSrc, 'dist'), path.join(pkgDst, 'dist'));
}

// 6. 打包 tar.gz 与 zip
const tarName = `pinobot-${tag}-runtime.tar.gz`;
const zipName = `pinobot-${tag}-runtime.zip`;
const tarPath = path.join(outDir, tarName);
const zipPath = path.join(outDir, zipName);

execFileSync('tar', ['-czf', tarPath, '-C', stageRoot, 'pinobot-runtime'], { stdio: 'inherit' });

if (process.platform === 'win32') {
  const psCmd = `Compress-Archive -Path '${runtimeDir.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { stdio: 'inherit' });
} else {
  execFileSync('zip', ['-rq', zipPath, 'pinobot-runtime'], { cwd: stageRoot, stdio: 'inherit' });
}

// 7. 生成 SHA256SUMS.txt
const sums = [
  `${sha256File(tarPath)}  ${tarName}`,
  `${sha256File(zipPath)}  ${zipName}`,
].join('\n') + '\n';
fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), sums, 'utf8');

console.log(`Built PinoBot runtime bundle for ${tag}:`);
console.log(`  - ${tarPath} (${fs.statSync(tarPath).size} bytes)`);
console.log(`  - ${zipPath} (${fs.statSync(zipPath).size} bytes)`);
console.log(`  - ${path.join(outDir, 'SHA256SUMS.txt')}`);
