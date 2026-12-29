/**
 * 生成内置离线示例插件市场（marketplace-sample/registry.json + 真实可用 .zip 插件包）。
 * 在断网 / 离线环境下，用户可在 WebUI「插件市场」一键体验权限弹窗、SHA-256 校验与 Worker 热挂载。
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const { createZipBuffer } = require(path.join(repoRoot, 'packages', 'plugin-host', 'dist', 'index.js'));

const outDir = path.join(repoRoot, 'marketplace-sample');
fs.mkdirSync(outDir, { recursive: true });

const samplePlugins = [
  {
    manifest: {
      id: 'dice-roller',
      name: '掷骰子与抽签',
      version: '1.0.0',
      description: '提供公平掷骰子（d6/d20/自定义面数）与随机抽签工具，适合群聊破冰与聚餐决策。',
      entry: './index.mjs',
      author: 'PinoBot Official',
      permissions: ['tools.register', 'commands.register'],
    },
    source: `export function setup(sdk) {
  sdk.registerTool({
    name: 'roll_dice',
    description: '掷骰子，支持指定面数（默认 6）和颗数（默认 1）。',
    parameters: {
      type: 'object',
      properties: {
        sides: { type: 'number', description: '骰子面数，2~1000' },
        count: { type: 'number', description: '骰子数量，1~10' },
      },
    },
    riskLevel: 'L0_READ',
    async execute(args) {
      const sides = Math.max(2, Math.min(1000, Math.floor(Number(args?.sides) || 6)));
      const count = Math.max(1, Math.min(10, Math.floor(Number(args?.count) || 1)));
      const rolls = [];
      for (let i = 0; i < count; i += 1) {
        rolls.push(1 + Math.floor(Math.random() * sides));
      }
      return JSON.stringify({ ok: true, sides, count, rolls, total: rolls.reduce((a, b) => a + b, 0) });
    },
  });

  sdk.registerCommand('roll', '快捷掷骰子命令（如 /roll 20）', async (argText) => {
    const sides = Math.max(2, Math.min(1000, Math.floor(Number(argText) || 6)));
    const val = 1 + Math.floor(Math.random() * sides);
    return '掷出了 d' + sides + ' = ' + val;
  });
}
`,
  },
  {
    manifest: {
      id: 'standup-note',
      name: '每日站会纪要模板',
      version: '1.0.0',
      description: '一键生成结构化每日站会纪要（昨日完成 / 今日计划 / 风险阻塞），支持写入长期记忆。',
      entry: './index.mjs',
      author: 'PinoBot Official',
      permissions: ['tools.register', 'commands.register', 'memory.write'],
    },
    source: `export function setup(sdk) {
  sdk.registerTool({
    name: 'format_standup',
    description: '生成简洁的每日站会纪要文本并可选存入长期记忆。',
    parameters: {
      type: 'object',
      properties: {
        done: { type: 'string', description: '昨日完成事项' },
        todo: { type: 'string', description: '今日计划事项' },
        blocker: { type: 'string', description: '当前风险或阻塞' },
        saveToMemory: { type: 'boolean', description: '是否同步记录进记忆库' },
      },
      required: ['done', 'todo'],
    },
    riskLevel: 'L0_READ',
    async execute(args) {
      const today = new Date().toISOString().slice(0, 10);
      const report = [
        '【每日站会 ' + today + '】',
        '- 昨日完成：' + (args.done || '无'),
        '- 今日计划：' + (args.todo || '无'),
        '- 阻塞风险：' + (args.blocker || '暂无'),
      ].join('\\n');
      if (args.saveToMemory) {
        await sdk.writeMemory(report, 'standup');
      }
      return JSON.stringify({ ok: true, report, saved: Boolean(args.saveToMemory) });
    },
  });

  sdk.registerCommand('standup', '快速生成今日站会空白模板', async () => {
    return '【每日站会模板】\\n- 昨日完成：\\n- 今日计划：\\n- 阻塞风险：';
  });
}
`,
  },
];

const entries = [];
for (const item of samplePlugins) {
  const zipBuf = createZipBuffer([
    { name: 'manifest.json', content: JSON.stringify(item.manifest, null, 2) },
    { name: 'index.mjs', content: item.source },
  ]);
  const fileName = `${item.manifest.id}.zip`;
  fs.writeFileSync(path.join(outDir, fileName), zipBuf);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  entries.push({
    id: item.manifest.id,
    name: item.manifest.name,
    version: item.manifest.version,
    description: item.manifest.description,
    author: item.manifest.author,
    permissions: item.manifest.permissions,
    downloadUrl: `./${fileName}`,
    sha256,
  });
}

const registry = {
  version: 1,
  updatedAt: '2026-12-29T00:00:00.000Z',
  plugins: entries,
};
fs.writeFileSync(path.join(outDir, 'registry.json'), JSON.stringify(registry, null, 2), 'utf8');
console.log(`Generated ${entries.length} sample marketplace plugins in ${outDir}`);
