/**
 * 隔离插件工作线程入口（运行于独立 node:worker_threads V8 Isolate）。
 *
 * 关键避坑：tsconfig 为 CommonJS，动态加载 ESM 用户插件 (.mjs) 必须使用
 * `new Function('u', 'return import(u)')` 防止 tsc 编译成 require()。
 */

import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

interface WorkerInitData {
  pluginId: string;
  entryPath: string;
  permissions: string[];
  dryRun?: boolean;
}

const data = workerData as WorkerInitData;
const port = parentPort!;
const perms = new Set<string>(data.permissions || []);

// 若未声明 http.outbound 权限，在 Worker 内直接封禁 globalThis.fetch
if (!perms.has('http.outbound')) {
  Object.defineProperty(globalThis, 'fetch', {
    value: async () => {
      throw new Error(`PERMISSION_DENIED: 插件 ${data.pluginId} 未声明 http.outbound 权限`);
    },
    configurable: false,
    writable: false,
  });
}

let rpcSeq = 1;
const pendingRpcs = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const toolHandlers = new Map<string, (args: Record<string, any>) => Promise<any> | any>();
const commandHandlers = new Map<string, (argsText: string) => Promise<any> | any>();
const taskHandlers = new Map<string, () => Promise<any> | any>();

const registeredTools: any[] = [];
const registeredCommands: any[] = [];
const registeredTasks: any[] = [];
let pluginModule: any = null;

function callHost(method: string, args: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = rpcSeq++;
    pendingRpcs.set(id, { resolve, reject });
    port.postMessage({ type: 'rpc', id, method, args });
  });
}

const sdk = {
  pluginId: data.pluginId,
  logger: {
    info: (msg: string) => { port.postMessage({ type: 'log', level: 'info', msg: String(msg) }); },
    warn: (msg: string) => { port.postMessage({ type: 'log', level: 'warn', msg: String(msg) }); },
    error: (msg: string) => { port.postMessage({ type: 'log', level: 'error', msg: String(msg) }); },
  },
  registerTool(tool: any) {
    if (!tool || !tool.name) throw new Error('registerTool 必须提供 tool.name');
    const handlerName = String(tool.handlerName || `__inline_tool_${tool.name}`);
    if (typeof tool.execute === 'function') {
      toolHandlers.set(handlerName, tool.execute);
    }
    registeredTools.push({
      name: String(tool.name),
      description: String(tool.description || ''),
      parameters: tool.parameters || { type: 'object', properties: {} },
      riskLevel: tool.riskLevel || 'L0_READ',
      handlerName,
      terminal: Boolean(tool.terminal),
      untrustedSource: Boolean(tool.untrustedSource),
    });
  },
  registerCommand(name: string, description: string, handlerOrName: any) {
    const handlerName = typeof handlerOrName === 'string'
      ? handlerOrName
      : `__inline_cmd_${name}`;
    if (typeof handlerOrName === 'function') {
      commandHandlers.set(handlerName, handlerOrName);
    }
    registeredCommands.push({
      name: String(name),
      description: String(description || ''),
      handlerName,
    });
  },
  scheduleTask(expr: string, taskId: string, handlerOrName: any) {
    const handlerName = typeof handlerOrName === 'string'
      ? handlerOrName
      : `__inline_task_${taskId}`;
    if (typeof handlerOrName === 'function') {
      taskHandlers.set(handlerName, handlerOrName);
    }
    registeredTasks.push({
      taskId: String(taskId),
      expr: String(expr),
      handlerName,
    });
  },
  sendMessage: (channel: string, conversationId: string, text: string) =>
    callHost('messaging.send', { channel, conversationId, text }),
  readMemory: (query: string) =>
    callHost('memory.read', { query }),
  writeMemory: (text: string, category?: string) =>
    callHost('memory.write', { text, category }),
  workspace: {
    listDir: (dirPath: string) => callHost('workspace.listDir', { dirPath }),
    readFile: (filePath: string) => callHost('workspace.readFile', { filePath }),
    createFile: (filePath: string, content: string) => callHost('workspace.createFile', { filePath, content }),
    patchFile: (filePath: string, target: string, replacement: string) =>
      callHost('workspace.patchFile', { filePath, target, replacement }),
  },
};

// 原生 ESM 动态导入（规避 CommonJS tsc 把 import() 转成 require()）
const importEsm = new Function('u', 'return import(u)') as (u: string) => Promise<any>;

async function bootstrap(): Promise<void> {
  try {
    const fileUrl = `${pathToFileURL(data.entryPath).href}?t=${Date.now()}`;
    pluginModule = await importEsm(fileUrl);
    if (typeof pluginModule?.setup === 'function') {
      await pluginModule.setup(sdk);
    } else if (typeof pluginModule?.default?.setup === 'function') {
      await pluginModule.default.setup(sdk);
    } else {
      throw new Error('插件入口必须导出 setup(sdk) 函数');
    }
    port.postMessage({
      type: 'ready',
      tools: registeredTools,
      commands: registeredCommands,
      tasks: registeredTasks,
    });
  } catch (err: any) {
    port.postMessage({
      type: 'init_error',
      error: String(err?.stack || err?.message || err),
    });
  }
}

port.on('message', async (msg: any) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'rpc_result') {
    const pending = pendingRpcs.get(msg.id);
    if (!pending) return;
    pendingRpcs.delete(msg.id);
    if (msg.ok) pending.resolve(msg.result);
    else pending.reject(new Error(String(msg.error || 'RPC failed')));
    return;
  }

  if (msg.type === 'invoke') {
    const { id, kind, handlerName, payload } = msg;
    try {
      let fn: any = null;
      if (kind === 'tool') fn = toolHandlers.get(handlerName);
      else if (kind === 'command') fn = commandHandlers.get(handlerName);
      else if (kind === 'task') fn = taskHandlers.get(handlerName);
      if (!fn && typeof pluginModule?.[handlerName] === 'function') {
        fn = pluginModule[handlerName];
      }
      if (!fn && typeof pluginModule?.handlers?.[handlerName] === 'function') {
        fn = pluginModule.handlers[handlerName];
      }
      if (typeof fn !== 'function') {
        throw new Error(`未找到处理函数: ${handlerName}`);
      }
      const res = await fn(payload, sdk);
      port.postMessage({
        type: 'invoke_result',
        id,
        ok: true,
        result: typeof res === 'string' ? res : JSON.stringify(res ?? { ok: true }),
      });
    } catch (err: any) {
      port.postMessage({
        type: 'invoke_result',
        id,
        ok: false,
        error: String(err?.message || err),
      });
    }
    return;
  }

  if (msg.type === 'dispose') {
    try {
      if (typeof pluginModule?.dispose === 'function') await pluginModule.dispose();
    } catch {
      // 忽略退出异常
    }
    port.postMessage({ type: 'disposed' });
  }
});

void bootstrap();
