/**
 * worker_threads 线程级隔离插件宿主（PluginHost）。
 *
 * 核心能力：
 * 1. 每个插件独立 V8 Isolate，主进程 RPC 网关逐次强制校验 manifest.permissions；
 * 2. 看门狗毫秒级 worker.terminate() 强杀同步死循环 while(true){}，绝不阻塞主线程；
 * 3. 热重载销毁旧 Worker 重建新 Worker，ESM 模块缓存 100% 释放零内存泄漏；
 * 4. 禁止注册与内置核心工具同名的工具，防劫持核心能力；
 * 5. 支持 Dry-Run 沙箱试跑验证与代码快照一键回滚。
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { AgentTool, ChannelType, PinoSqliteStore, PluginInstallSource, ReplyDeliveryResult } from '@pinobot/core';
import type { LocalFileSandbox } from '@pinobot/tools';
import { staticValidatePlugin } from './static-validator';
import type {
  DryRunResult,
  LoadedPluginInfo,
  PluginManifest,
  PluginPermission,
  PluginSnapshotMeta,
  RegisteredPluginCommandMeta,
  RegisteredPluginTaskMeta,
  RegisteredPluginToolMeta,
} from './types';

export interface PluginHostOptions {
  pluginsDir: string;
  store: PinoSqliteStore;
  sandbox?: LocalFileSandbox;
  sendMessageFn?: (channel: ChannelType, conversationId: string, text: string) => Promise<ReplyDeliveryResult>;
  reservedToolNames?: string[];
  initTimeoutMs?: number;
  callTimeoutMs?: number;
  maxFaults?: number;
}

interface ActiveWorkerHandle {
  pluginId: string;
  manifest: PluginManifest;
  dir: string;
  worker: Worker;
  tools: RegisteredPluginToolMeta[];
  commands: RegisteredPluginCommandMeta[];
  tasks: RegisteredPluginTaskMeta[];
  pendingCalls: Map<number, {
    resolve: (v: string) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>;
  nextCallId: number;
  terminated: boolean;
}

export class PluginHost {
  readonly pluginsDir: string;
  private readonly store: PinoSqliteStore;
  private readonly sandbox?: LocalFileSandbox;
  private readonly sendMessageFn?: PluginHostOptions['sendMessageFn'];
  private readonly reservedTools: Set<string>;
  private readonly initTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly maxFaults: number;
  private readonly workerScriptPath: string;

  private readonly actives = new Map<string, ActiveWorkerHandle>();
  private readonly reloadCounts = new Map<string, number>();
  private readonly lastErrors = new Map<string, string>();
  private readonly logs = new Map<string, string[]>();

  constructor(options: PluginHostOptions) {
    this.pluginsDir = path.resolve(options.pluginsDir);
    fs.mkdirSync(this.pluginsDir, { recursive: true });
    this.store = options.store;
    this.sandbox = options.sandbox;
    this.sendMessageFn = options.sendMessageFn;
    this.reservedTools = new Set(options.reservedToolNames || [
      'list_workspace_grants', 'list_dir', 'search_files', 'read_file', 'create_file', 'patch_file',
      'soft_delete', 'list_trash', 'restore_from_trash', 'rollback_snapshot',
      'web_search', 'read_webpage', 'send_message', 'search_memory', 'save_memory',
      'list_known_groups', 'peek_group_context', 'send_to_group',
    ]);
    this.initTimeoutMs = Math.max(100, options.initTimeoutMs ?? 5_000);
    this.callTimeoutMs = Math.max(100, options.callTimeoutMs ?? 10_000);
    this.maxFaults = Math.max(1, options.maxFaults ?? 3);
    this.workerScriptPath = path.join(__dirname, 'worker-runner.js');
  }

  private pushLog(pluginId: string, line: string): void {
    let list = this.logs.get(pluginId);
    if (!list) {
      list = [];
      this.logs.set(pluginId, list);
    }
    list.push(line);
    if (list.length > 100) list.shift();
  }

  getLogs(pluginId: string): string[] {
    return [...(this.logs.get(pluginId) || [])];
  }

  private hasPermission(manifest: PluginManifest, perm: PluginPermission): boolean {
    return manifest.permissions.includes(perm);
  }

  private async handleRpc(
    manifest: PluginManifest,
    method: string,
    args: any,
    dryRun: boolean,
  ): Promise<unknown> {
    if (method === 'messaging.send') {
      if (!this.hasPermission(manifest, 'messaging.send')) {
        throw new Error(`PERMISSION_DENIED: 插件 ${manifest.id} 缺少 messaging.send 权限`);
      }
      if (dryRun) return { ok: true, dryRun: true };
      if (!this.sendMessageFn) return { ok: false, error: '当前宿主未配置消息投递器' };
      return this.sendMessageFn(args.channel, args.conversationId, String(args.text || ''));
    }

    if (method === 'memory.read') {
      if (!this.hasPermission(manifest, 'memory.read')) {
        throw new Error(`PERMISSION_DENIED: 插件 ${manifest.id} 缺少 memory.read 权限`);
      }
      if (dryRun) return [];
      const q = String(args?.query || '').trim().toLowerCase();
      return this.store.listMemories({ limit: 100 })
        .filter((m) => !q || m.content.toLowerCase().includes(q))
        .slice(0, 10)
        .map((m) => m.content);
    }

    if (method === 'memory.write') {
      if (!this.hasPermission(manifest, 'memory.write')) {
        throw new Error(`PERMISSION_DENIED: 插件 ${manifest.id} 缺少 memory.write 权限`);
      }
      if (dryRun) return { ok: true, dryRun: true };
      const saved = this.store.upsertMemory({
        scopeKind: 'global',
        scopeId: 'global',
        category: String(args?.category || `plugin:${manifest.id}`),
        content: String(args?.text || '').slice(0, 320),
        sourceRef: `plugin:${manifest.id}`,
      });
      return { ok: true, id: saved.id };
    }

    if (method === 'workspace.listDir' || method === 'workspace.readFile') {
      if (!this.hasPermission(manifest, 'workspace.read')) {
        throw new Error(`PERMISSION_DENIED: 插件 ${manifest.id} 缺少 workspace.read 权限`);
      }
      if (dryRun) return method === 'workspace.listDir' ? [] : { content: '', totalLines: 0, truncated: false };
      if (!this.sandbox) throw new Error('当前宿主未挂载 FileSandbox');
      return method === 'workspace.listDir'
        ? this.sandbox.listDir(String(args.dirPath || ''), 'owner-direct')
        : this.sandbox.readFile(String(args.filePath || ''), 'owner-direct');
    }

    if (method === 'workspace.createFile' || method === 'workspace.patchFile') {
      if (!this.hasPermission(manifest, 'workspace.write')) {
        throw new Error(`PERMISSION_DENIED: 插件 ${manifest.id} 缺少 workspace.write 权限`);
      }
      if (dryRun) return { snapshotId: 'dryrun_snap' };
      if (!this.sandbox) throw new Error('当前宿主未挂载 FileSandbox');
      if (method === 'workspace.createFile') {
        const res = await this.sandbox.createFile(String(args.filePath || ''), String(args.content ?? ''), 'owner-direct', `plugin:${manifest.id}`);
        return { snapshotId: res.snapshot.snapshotId };
      }
      const res = await this.sandbox.patchFile(String(args.filePath || ''), String(args.target ?? ''), String(args.replacement ?? ''), 'owner-direct', `plugin:${manifest.id}`);
      return { snapshotId: res.snapshot.snapshotId };
    }

    throw new Error(`未知 RPC 方法: ${method}`);
  }

  /**
   * 沙箱干跑校验：先执行静态安全扫描，再在副作用全部 stub 化的临时 Worker 中试跑 setup(sdk)，
   * 完成后立即 terminate() 释放线程资源。
   */
  async dryRunPlugin(pluginDir: string): Promise<DryRunResult> {
    const startedAt = Date.now();
    const staticRes = staticValidatePlugin(pluginDir);
    if (!staticRes.ok || !staticRes.manifest) {
      return {
        ok: false,
        errors: staticRes.errors,
        warnings: staticRes.warnings,
        tools: [],
        commands: [],
        tasks: [],
        durationMs: Date.now() - startedAt,
      };
    }

    const manifest = staticRes.manifest;
    const entryPath = path.resolve(pluginDir, manifest.entry);
    const worker = new Worker(this.workerScriptPath, {
      workerData: {
        pluginId: manifest.id,
        entryPath,
        permissions: manifest.permissions,
        dryRun: true,
      },
    });

    return new Promise<DryRunResult>((resolve) => {
      let settled = false;
      const finish = async (res: DryRunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        await worker.terminate().catch(() => {});
        resolve({ ...res, durationMs: Date.now() - startedAt });
      };

      const timer = setTimeout(() => {
        void finish({
          ok: false,
          errors: [`干跑超时（>${this.initTimeoutMs}ms），疑似初始化死循环，已强制 terminate`],
          warnings: staticRes.warnings,
          tools: [],
          commands: [],
          tasks: [],
          durationMs: Date.now() - startedAt,
        });
      }, this.initTimeoutMs);
      if (timer.unref) timer.unref();

      worker.on('message', async (msg: any) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'rpc') {
          try {
            const result = await this.handleRpc(manifest, msg.method, msg.args, true);
            worker.postMessage({ type: 'rpc_result', id: msg.id, ok: true, result });
          } catch (err: any) {
            worker.postMessage({ type: 'rpc_result', id: msg.id, ok: false, error: String(err?.message || err) });
          }
          return;
        }
        if (msg.type === 'ready') {
          const tools = (msg.tools || []) as RegisteredPluginToolMeta[];
          const commands = (msg.commands || []) as RegisteredPluginCommandMeta[];
          const tasks = (msg.tasks || []) as RegisteredPluginTaskMeta[];
          const errs: string[] = [];
          if (tools.length > 0 && !this.hasPermission(manifest, 'tools.register')) {
            errs.push('插件调用了 registerTool 但 manifest.permissions 未声明 tools.register');
          }
          for (const t of tools) {
            if (this.reservedTools.has(t.name)) {
              errs.push(`工具名 "${t.name}" 与核心内置工具冲突，禁止覆盖核心工具`);
            }
          }
          if (commands.length > 0 && !this.hasPermission(manifest, 'commands.register')) {
            errs.push('插件调用了 registerCommand 但 manifest.permissions 未声明 commands.register');
          }
          if (tasks.length > 0 && !this.hasPermission(manifest, 'scheduler.register')) {
            errs.push('插件调用了 scheduleTask 但 manifest.permissions 未声明 scheduler.register');
          }
          await finish({
            ok: errs.length === 0,
            errors: errs,
            warnings: staticRes.warnings,
            tools,
            commands,
            tasks,
            durationMs: Date.now() - startedAt,
          });
          return;
        }
        if (msg.type === 'init_error') {
          await finish({
            ok: false,
            errors: [String(msg.error || '插件初始化报错')],
            warnings: staticRes.warnings,
            tools: [],
            commands: [],
            tasks: [],
            durationMs: Date.now() - startedAt,
          });
        }
      });

      worker.on('error', (err) => {
        void finish({
          ok: false,
          errors: [String(err?.message || err)],
          warnings: staticRes.warnings,
          tools: [],
          commands: [],
          tasks: [],
          durationMs: Date.now() - startedAt,
        });
      });
    });
  }

  /**
   * 启动并挂载指定插件到专属 Worker 线程。
   */
  async loadPlugin(
    pluginId: string,
    opts?: { installedFrom?: PluginInstallSource; forceEnable?: boolean },
  ): Promise<LoadedPluginInfo> {
    const dir = path.join(this.pluginsDir, pluginId);
    const staticRes = staticValidatePlugin(dir);
    if (!staticRes.ok || !staticRes.manifest) {
      const errMsg = staticRes.errors.join('；');
      this.lastErrors.set(pluginId, errMsg);
      throw new Error(`插件加载校验失败: ${errMsg}`);
    }
    const manifest = staticRes.manifest;

    // 先终止旧 Worker（零泄漏热重载关键）
    await this.unloadPlugin(pluginId);

    const existingState = this.store.getPluginState(pluginId);
    const installedFrom: PluginInstallSource = opts?.installedFrom || existingState?.installedFrom || 'builder';
    const enabled = opts?.forceEnable !== undefined ? opts.forceEnable : (existingState ? existingState.enabled : true);
    this.store.upsertPluginState({
      pluginId,
      version: manifest.version,
      enabled,
      faultCount: opts?.forceEnable ? 0 : (existingState?.faultCount ?? 0),
      disabledReason: opts?.forceEnable ? undefined : existingState?.disabledReason,
      installedFrom,
      updatedAt: Date.now(),
    });

    if (!enabled) {
      return this.getPluginInfo(pluginId)!;
    }

    const entryPath = path.resolve(dir, manifest.entry);
    const worker = new Worker(this.workerScriptPath, {
      workerData: {
        pluginId,
        entryPath,
        permissions: manifest.permissions,
        dryRun: false,
      },
    });

    const handle: ActiveWorkerHandle = {
      pluginId,
      manifest,
      dir,
      worker,
      tools: [],
      commands: [],
      tasks: [],
      pendingCalls: new Map(),
      nextCallId: 1,
      terminated: false,
    };

    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const initTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error(`插件初始化超时（>${this.initTimeoutMs}ms），疑似死循环已强制终止`));
        }, this.initTimeoutMs);
        if (initTimer.unref) initTimer.unref();

        worker.on('message', async (msg: any) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'log') {
            this.pushLog(pluginId, `[${msg.level}] ${msg.msg}`);
            return;
          }
          if (msg.type === 'rpc') {
            try {
              const result = await this.handleRpc(manifest, msg.method, msg.args, false);
              if (!handle.terminated) {
                worker.postMessage({ type: 'rpc_result', id: msg.id, ok: true, result });
              }
            } catch (err: any) {
              if (!handle.terminated) {
                worker.postMessage({ type: 'rpc_result', id: msg.id, ok: false, error: String(err?.message || err) });
              }
            }
            return;
          }
          if (msg.type === 'ready') {
            clearTimeout(initTimer);
            if (settled) return;
            const rawTools = (msg.tools || []) as RegisteredPluginToolMeta[];
            const rawCmds = (msg.commands || []) as RegisteredPluginCommandMeta[];
            const rawTasks = (msg.tasks || []) as RegisteredPluginTaskMeta[];

            if (rawTools.length > 0 && !this.hasPermission(manifest, 'tools.register')) {
              settled = true;
              reject(new Error('PERMISSION_DENIED: 未声明 tools.register'));
              return;
            }
            for (const t of rawTools) {
              if (this.reservedTools.has(t.name)) {
                settled = true;
                reject(new Error(`插件工具名 "${t.name}" 冲突核心内置工具，已拒绝挂载`));
                return;
              }
            }
            if (rawCmds.length > 0 && !this.hasPermission(manifest, 'commands.register')) {
              settled = true;
              reject(new Error('PERMISSION_DENIED: 未声明 commands.register'));
              return;
            }
            if (rawTasks.length > 0 && !this.hasPermission(manifest, 'scheduler.register')) {
              settled = true;
              reject(new Error('PERMISSION_DENIED: 未声明 scheduler.register'));
              return;
            }
            handle.tools = rawTools;
            handle.commands = rawCmds;
            handle.tasks = rawTasks;
            // 同步定时任务元数据到 SQLite
            this.store.deleteScheduledTasksByPlugin(pluginId);
            for (const task of rawTasks) {
              this.store.upsertScheduledTask({
                taskId: `${pluginId}:${task.taskId}`,
                ownerPlugin: pluginId,
                kind: 'cron',
                expr: task.expr,
                payloadJson: JSON.stringify({ handlerName: task.handlerName }),
                status: 'active',
                createdAt: Date.now(),
              });
            }
            settled = true;
            resolve();
            return;
          }
          if (msg.type === 'init_error') {
            clearTimeout(initTimer);
            if (settled) return;
            settled = true;
            reject(new Error(String(msg.error || '插件初始化失败')));
            return;
          }
          if (msg.type === 'invoke_result') {
            const p = handle.pendingCalls.get(msg.id);
            if (!p) return;
            handle.pendingCalls.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.ok) p.resolve(String(msg.result ?? ''));
            else p.reject(new Error(String(msg.error || '插件回调执行失败')));
          }
        });

        worker.on('error', (err) => {
          clearTimeout(initTimer);
          const errStr = String(err?.message || err);
          this.lastErrors.set(pluginId, errStr);
          if (!settled) {
            settled = true;
            reject(err);
          } else {
            this.recordFaultAndMaybeDisable(handle, errStr);
          }
        });

        worker.on('exit', (code) => {
          clearTimeout(initTimer);
          if (!handle.terminated) {
            handle.terminated = true;
            this.actives.delete(pluginId);
            for (const p of handle.pendingCalls.values()) {
              clearTimeout(p.timer);
              p.reject(new Error(`插件 Worker 异常退出 (code=${code})`));
            }
            handle.pendingCalls.clear();
          }
          if (!settled && code !== 0) {
            settled = true;
            reject(new Error(`插件 Worker 退出 (code=${code})`));
          }
        });
      });

      this.actives.set(pluginId, handle);
      this.reloadCounts.set(pluginId, (this.reloadCounts.get(pluginId) || 0) + 1);
      this.lastErrors.delete(pluginId);
      return this.getPluginInfo(pluginId)!;
    } catch (err: any) {
      handle.terminated = true;
      await worker.terminate().catch(() => {});
      const errMsg = String(err?.message || err);
      this.lastErrors.set(pluginId, errMsg);
      this.store.recordPluginFault(pluginId, errMsg, 1); // 初始化死循环/报错直接熔断禁用
      throw err;
    }
  }

  private recordFaultAndMaybeDisable(handle: ActiveWorkerHandle, reason: string, forceDisable = false): void {
    this.lastErrors.set(handle.pluginId, reason);
    const updated = this.store.recordPluginFault(handle.pluginId, reason, forceDisable ? 1 : this.maxFaults);
    if (updated && !updated.enabled) {
      void this.unloadPlugin(handle.pluginId);
    }
  }

  async unloadPlugin(pluginId: string): Promise<void> {
    const handle = this.actives.get(pluginId);
    if (!handle) return;
    handle.terminated = true;
    this.actives.delete(pluginId);
    for (const p of handle.pendingCalls.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`插件 ${pluginId} 已卸载/重载`));
    }
    handle.pendingCalls.clear();
    await handle.worker.terminate().catch(() => {});
  }

  async reloadPlugin(pluginId: string): Promise<LoadedPluginInfo> {
    this.store.resetPluginFaults(pluginId, true);
    return this.loadPlugin(pluginId, { forceEnable: true });
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<LoadedPluginInfo | null> {
    if (!enabled) {
      await this.unloadPlugin(pluginId);
      const state = this.store.getPluginState(pluginId);
      if (state) {
        this.store.upsertPluginState({ ...state, enabled: false, updatedAt: Date.now() });
      }
      return this.getPluginInfo(pluginId);
    }
    this.store.resetPluginFaults(pluginId, true);
    return this.loadPlugin(pluginId, { forceEnable: true });
  }

  async loadAll(): Promise<LoadedPluginInfo[]> {
    if (!fs.existsSync(this.pluginsDir)) return [];
    const results: LoadedPluginInfo[] = [];
    for (const ent of fs.readdirSync(this.pluginsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const manifestPath = path.join(this.pluginsDir, ent.name, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        results.push(await this.loadPlugin(ent.name));
      } catch {
        const info = this.getPluginInfo(ent.name);
        if (info) results.push(info);
      }
    }
    return results;
  }

  private async invokeWorker(
    handle: ActiveWorkerHandle,
    kind: 'tool' | 'command' | 'task',
    handlerName: string,
    payload: unknown,
  ): Promise<string> {
    if (handle.terminated) {
      throw new Error(`插件 ${handle.pluginId} Worker 未运行`);
    }
    const callId = handle.nextCallId++;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(async () => {
        handle.pendingCalls.delete(callId);
        const reason = `插件 ${handle.pluginId} ${kind}(${handlerName}) 执行超时（>${this.callTimeoutMs}ms），看门狗已强杀 Worker 线程`;
        handle.terminated = true;
        this.actives.delete(handle.pluginId);
        await handle.worker.terminate().catch(() => {});
        this.recordFaultAndMaybeDisable(handle, reason, true);
        reject(new Error(reason));
      }, this.callTimeoutMs);
      if (timer.unref) timer.unref();

      handle.pendingCalls.set(callId, { resolve, reject, timer });
      handle.worker.postMessage({ type: 'invoke', id: callId, kind, handlerName, payload });
    });
  }

  async invokeTool(pluginId: string, toolName: string, args: Record<string, any>): Promise<string> {
    const handle = this.actives.get(pluginId);
    if (!handle) throw new Error(`插件 ${pluginId} 未运行`);
    const meta = handle.tools.find((t) => t.name === toolName);
    if (!meta) throw new Error(`插件 ${pluginId} 未注册工具 ${toolName}`);
    return this.invokeWorker(handle, 'tool', meta.handlerName, args);
  }

  async invokeCommand(commandName: string, argsText = ''): Promise<{ handled: boolean; pluginId?: string; output?: string; error?: string }> {
    for (const handle of this.actives.values()) {
      const cmd = handle.commands.find((c) => c.name === commandName);
      if (!cmd) continue;
      try {
        const output = await this.invokeWorker(handle, 'command', cmd.handlerName, argsText);
        return { handled: true, pluginId: handle.pluginId, output };
      } catch (err: any) {
        return { handled: true, pluginId: handle.pluginId, error: String(err?.message || err) };
      }
    }
    return { handled: false };
  }

  /**
   * 导出所有已启用插件注册的 AgentTool（可直接注入 PinoAgentRuntime 与 SocialCoordinator）。
   */
  getAgentTools(): AgentTool[] {
    const tools: AgentTool[] = [];
    for (const handle of this.actives.values()) {
      const hasWorkspaceWrite = handle.manifest.permissions.includes('workspace.write');
      for (const meta of handle.tools) {
        tools.push({
          name: meta.name,
          description: `[插件:${handle.pluginId}] ${meta.description}`,
          parameters: meta.parameters,
          riskLevel: meta.riskLevel,
          terminal: meta.terminal,
          untrustedSource: meta.untrustedSource,
          ...(hasWorkspaceWrite ? { allowedRoles: ['owner'] as const, allowInGroup: false } : {}),
          timeoutMs: this.callTimeoutMs + 500,
          execute: (args) => this.invokeTool(handle.pluginId, meta.name, args),
        });
      }
    }
    return tools;
  }

  getPluginInfo(pluginId: string): LoadedPluginInfo | null {
    const dir = path.join(this.pluginsDir, pluginId);
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return null;
    let manifest: PluginManifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as PluginManifest;
    } catch {
      return null;
    }
    const state = this.store.getPluginState(pluginId);
    const active = this.actives.get(pluginId);
    return {
      pluginId,
      manifest,
      dir,
      enabled: state ? state.enabled : false,
      running: Boolean(active && !active.terminated),
      faultCount: state?.faultCount ?? 0,
      disabledReason: state?.disabledReason,
      installedFrom: state?.installedFrom || 'builder',
      tools: active ? [...active.tools] : [],
      commands: active ? [...active.commands] : [],
      tasks: active ? [...active.tasks] : [],
      reloadCount: this.reloadCounts.get(pluginId) || 0,
      lastError: this.lastErrors.get(pluginId),
    };
  }

  listPlugins(): LoadedPluginInfo[] {
    if (!fs.existsSync(this.pluginsDir)) return [];
    const list: LoadedPluginInfo[] = [];
    for (const ent of fs.readdirSync(this.pluginsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const info = this.getPluginInfo(ent.name);
      if (info) list.push(info);
    }
    return list;
  }

  // ==================== 快照与一键回滚 ====================

  createSnapshot(pluginId: string, reason = 'manual'): PluginSnapshotMeta {
    const dir = path.join(this.pluginsDir, pluginId);
    if (!fs.existsSync(dir)) throw new Error(`插件目录不存在: ${pluginId}`);
    const snapshotId = `psnap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const snapDir = path.join(dir, '.snapshots', snapshotId);
    fs.mkdirSync(snapDir, { recursive: true });
    const files: string[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      fs.copyFileSync(path.join(dir, ent.name), path.join(snapDir, ent.name));
      files.push(ent.name);
    }
    const meta: PluginSnapshotMeta = {
      snapshotId,
      pluginId,
      createdAt: Date.now(),
      reason,
      files,
    };
    fs.writeFileSync(path.join(snapDir, '.meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    return meta;
  }

  listSnapshots(pluginId: string): PluginSnapshotMeta[] {
    const snapsRoot = path.join(this.pluginsDir, pluginId, '.snapshots');
    if (!fs.existsSync(snapsRoot)) return [];
    const out: PluginSnapshotMeta[] = [];
    for (const ent of fs.readdirSync(snapsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const metaPath = path.join(snapsRoot, ent.name, '.meta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        out.push(JSON.parse(fs.readFileSync(metaPath, 'utf8')) as PluginSnapshotMeta);
      } catch {
        // 忽略损坏元数据
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async rollbackSnapshot(pluginId: string, snapshotId: string): Promise<LoadedPluginInfo> {
    const dir = path.join(this.pluginsDir, pluginId);
    const snapDir = path.join(dir, '.snapshots', snapshotId);
    if (!fs.existsSync(snapDir)) throw new Error(`未找到插件快照: ${snapshotId}`);
    for (const ent of fs.readdirSync(snapDir, { withFileTypes: true })) {
      if (!ent.isFile() || ent.name === '.meta.json') continue;
      fs.copyFileSync(path.join(snapDir, ent.name), path.join(dir, ent.name));
    }
    return this.reloadPlugin(pluginId);
  }

  async dispose(): Promise<void> {
    const ids = [...this.actives.keys()];
    await Promise.all(ids.map((id) => this.unloadPlugin(id)));
  }
}
