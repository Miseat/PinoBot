/**
 * PinoBot 在线热备份脚本（SQLite WAL 安全 VACUUM INTO + user-plugins ZIP 归档）。
 *
 * 用法：node --no-warnings ops/backup-sqlite.mjs [输出目录]
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const { DatabaseSync } = require('node:sqlite');
const { createZipBuffer } = require(path.join(repoRoot, 'packages', 'plugin-host', 'dist', 'index.js'));

const dataDir = path.resolve(process.env.PINOBOT_DATA_DIR || path.join(repoRoot, 'data'));
const pluginsDir = path.resolve(process.env.PINOBOT_PLUGINS_DIR || path.join(repoRoot, 'user-plugins'));
const outBase = path.resolve(process.argv[2] || path.join(repoRoot, '_tmp', 'backups'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(outBase, `pinobot-backup-${stamp}`);
fs.mkdirSync(outDir, { recursive: true });

const dbPath = path.join(dataDir, 'pinobot.sqlite');
if (fs.existsSync(dbPath)) {
  const backupDbPath = path.join(outDir, 'pinobot.sqlite');
  const db = new DatabaseSync(dbPath);
  const escaped = backupDbPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);
  db.close();
  const sha = crypto.createHash('sha256').update(fs.readFileSync(backupDbPath)).digest('hex');
  console.log(`[backup] SQLite 热备份完成: ${backupDbPath} (sha256=${sha.slice(0, 16)}...)`);
} else {
  console.log(`[backup] 未找到数据库文件，跳过: ${dbPath}`);
}

if (fs.existsSync(pluginsDir)) {
  const entries = [];
  const walk = (cur) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === '.snapshots' || ent.name === '.gitkeep' || ent.name === 'node_modules') continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full);
      else entries.push({ name: path.relative(pluginsDir, full).replace(/\\/g, '/'), content: fs.readFileSync(full) });
    }
  };
  walk(pluginsDir);
  if (entries.length > 0) {
    const zipBuf = createZipBuffer(entries);
    const zipPath = path.join(outDir, 'user-plugins.zip');
    fs.writeFileSync(zipPath, zipBuf);
    console.log(`[backup] 插件目录归档完成: ${zipPath} (${entries.length} 个文件, ${zipBuf.length} 字节)`);
  } else {
    console.log('[backup] user-plugins 为空，跳过插件归档');
  }
}
console.log(`[backup] 备份目录: ${outDir}`);
