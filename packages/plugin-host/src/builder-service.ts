/**
 * 对话式插件工坊服务（Builder Chat）。
 *
 * 硬安全边界：
 * - 仅允许 origin === 'builder'（本地桌面或鉴权管理台 WebUI）调用，群聊与外部通道硬拒绝；
 * - 复用核心 PinoAgentRuntime：需求 -> 写代码(自动快照) -> 静态校验 -> Worker 干跑 -> 报错回喂自修 -> 热重载上线。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  PinoAgentRuntime,
  type AgentRunOutcome,
  type AgentTool,
  type LlmCaller,
  type PinoSqliteStore,
  type ToolOrigin,
} from '@pinobot/core';
import type { PluginHost } from './plugin-host';

export const BUILDER_SYSTEM_PROMPT = [
  '你是 PinoBot 插件工坊工程师。用户会用自然语言描述想添加的 bot 小插件，你负责编写安全、简洁的 ESM 插件（manifest.json + index.mjs）。',
  '【插件规范】',
  '1. manifest.json 必须包含: id (小写字母/数字/-/_), name, version, description, entry ("./index.mjs"), permissions (数组)。',
  '2. index.mjs 必须导出 `export function setup(sdk)`，可选导出 `export function dispose()`。',
  '3. 可用权限：tools.register, commands.register, scheduler.register, messaging.send, http.outbound, workspace.read, workspace.write, memory.read, memory.write。',
  '4. 严禁导入 fs / child_process / worker_threads / vm / net / tls / dgram，严禁使用 eval() 或 new Function()。',
  '5. 工具注册示例：`sdk.registerTool({ name: "my_tool", description: "...", parameters: { type: "object", properties: {} }, riskLevel: "L0_READ", async execute(args) { return JSON.stringify({ ok: true }); } })`。',
  '【工作流】必须先调用 write_plugin_and_dry_run；如果返回错误（静态拦截或 Worker 干跑失败），必须根据错误信息修正代码后重新调用 write_plugin_and_dry_run，直至干跑通过后再调用 activate_plugin 热重载上线。',
].join('\n');

export interface PluginBuilderServiceOptions {
  store: PinoSqliteStore;
  host: PluginHost;
  llm: LlmCaller;
}

export class PluginBuilderService {
  private readonly store: PinoSqliteStore;
  private readonly host: PluginHost;
  private readonly llm: LlmCaller;

  constructor(options: PluginBuilderServiceOptions) {
    this.store = options.store;
    this.host = options.host;
    this.llm = options.llm;
  }

  createBuilderTools(): AgentTool[] {
    const host = this.host;

    const listPluginsTool: AgentTool = {
      name: 'list_plugins',
      description: '列出当前 user-plugins/ 中已有的全部插件及运行状态。',
      riskLevel: 'L0_READ',
      parameters: { type: 'object', properties: {} },
      async execute() {
        return JSON.stringify({
          ok: true,
          plugins: host.listPlugins().map((p) => ({
            pluginId: p.pluginId,
            name: p.manifest.name,
            version: p.manifest.version,
            enabled: p.enabled,
            running: p.running,
            permissions: p.manifest.permissions,
            tools: p.tools.map((t) => t.name),
            commands: p.commands.map((c) => c.name),
            lastError: p.lastError,
          })),
        });
      },
    };

    const readPluginTool: AgentTool<{ plugin_id: string }> = {
      name: 'read_plugin_source',
      description: '读取指定用户插件的 manifest.json 与 index.mjs 源码，便于继续迭代或排错。',
      riskLevel: 'L0_READ',
      parameters: {
        type: 'object',
        properties: {
          plugin_id: { type: 'string', description: '插件 ID' },
        },
        required: ['plugin_id'],
      },
      async execute(args) {
        const id = String(args.plugin_id || '').trim();
        const dir = path.join(host.pluginsDir, id);
        if (!fs.existsSync(dir)) return JSON.stringify({ ok: false, error: `插件不存在: ${id}` });
        const manifest = fs.existsSync(path.join(dir, 'manifest.json'))
          ? fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
          : '';
        const source = fs.existsSync(path.join(dir, 'index.mjs'))
          ? fs.readFileSync(path.join(dir, 'index.mjs'), 'utf8')
          : '';
        return JSON.stringify({ ok: true, pluginId: id, manifest, source });
      },
    };

    const writeAndDryRunTool: AgentTool<{
      plugin_id: string;
      manifest_json: string;
      source_mjs: string;
    }> = {
      name: 'write_plugin_and_dry_run',
      description: '写入插件文件（若已存在自动留历史快照）并立刻执行静态安全校验与隔离 Worker 干跑验证。',
      riskLevel: 'L1_WRITE_REVERSIBLE',
      parameters: {
        type: 'object',
        properties: {
          plugin_id: { type: 'string', description: '插件 ID（小写字母/数字/-/_）' },
          manifest_json: { type: 'string', description: 'manifest.json 完整 JSON 文本' },
          source_mjs: { type: 'string', description: 'index.mjs 完整 ESM 源码' },
        },
        required: ['plugin_id', 'manifest_json', 'source_mjs'],
      },
      async execute(args) {
        const id = String(args.plugin_id || '').trim();
        if (!/^[a-z0-9][a-z0-9-_]{1,47}$/.test(id)) {
          return JSON.stringify({ ok: false, error: `非法 plugin_id: ${id}` });
        }
        const dir = path.join(host.pluginsDir, id);
        let snapshotId: string | undefined;
        if (fs.existsSync(dir) && fs.existsSync(path.join(dir, 'index.mjs'))) {
          snapshotId = host.createSnapshot(id, 'before-builder-edit').snapshotId;
        } else {
          fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(path.join(dir, 'manifest.json'), String(args.manifest_json || ''), 'utf8');
        fs.writeFileSync(path.join(dir, 'index.mjs'), String(args.source_mjs || ''), 'utf8');

        const dryRun = await host.dryRunPlugin(dir);
        return JSON.stringify({
          ok: dryRun.ok,
          pluginId: id,
          snapshotId,
          errors: dryRun.errors,
          warnings: dryRun.warnings,
          tools: dryRun.tools.map((t) => t.name),
          commands: dryRun.commands.map((c) => c.name),
          durationMs: dryRun.durationMs,
        });
      },
    };

    const activateTool: AgentTool<{ plugin_id: string }> = {
      name: 'activate_plugin',
      description: '干跑通过后，热重载激活插件并挂载到主程序 Worker 线程池。',
      riskLevel: 'L1_WRITE_REVERSIBLE',
      parameters: {
        type: 'object',
        properties: {
          plugin_id: { type: 'string', description: '插件 ID' },
        },
        required: ['plugin_id'],
      },
      async execute(args) {
        const id = String(args.plugin_id || '').trim();
        const info = await host.loadPlugin(id, { installedFrom: 'builder', forceEnable: true });
        return JSON.stringify({
          ok: true,
          pluginId: info.pluginId,
          running: info.running,
          tools: info.tools.map((t) => t.name),
          commands: info.commands.map((c) => c.name),
          reloadCount: info.reloadCount,
        });
      },
    };

    const rollbackTool: AgentTool<{ plugin_id: string; snapshot_id: string }> = {
      name: 'rollback_plugin',
      description: '将插件代码回滚到指定历史快照并立即热重载。',
      riskLevel: 'L1_WRITE_REVERSIBLE',
      parameters: {
        type: 'object',
        properties: {
          plugin_id: { type: 'string' },
          snapshot_id: { type: 'string' },
        },
        required: ['plugin_id', 'snapshot_id'],
      },
      async execute(args) {
        const info = await host.rollbackSnapshot(String(args.plugin_id || ''), String(args.snapshot_id || ''));
        return JSON.stringify({ ok: true, pluginId: info.pluginId, running: info.running });
      },
    };

    return [listPluginsTool, readPluginTool, writeAndDryRunTool, activateTool, rollbackTool];
  }

  async runChat(input: {
    userText: string;
    origin?: ToolOrigin;
    conversationId?: string;
    llmOverride?: LlmCaller;
  }): Promise<AgentRunOutcome> {
    const origin = input.origin || 'builder';
    if (origin !== 'builder' && origin !== 'local-webui') {
      throw new Error('插件工坊仅允许本地桌面或鉴权管理台 WebUI 访问，已拒绝外部群聊/非工坊来源');
    }

    const runtime = new PinoAgentRuntime({
      store: this.store,
      llm: input.llmOverride || this.llm,
      tools: this.createBuilderTools(),
      defaultMaxRounds: 8,
      defaultDeadlineMs: 120_000,
    });

    return runtime.startRun({
      origin: 'builder',
      channel: 'local-webui',
      conversationId: input.conversationId || 'builder_chat',
      sender: { id: 'owner_local', displayName: '主人', role: 'owner' },
      system: BUILDER_SYSTEM_PROMPT,
      user: input.userText,
      approverId: 'owner_local',
    });
  }
}
