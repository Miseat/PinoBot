/**
 * PinoBot 插件宿主、PluginSDK、静态市场与插件工坊契约（对齐架构文档 §7.2）。
 */

import type { ChannelType, PluginInstallSource, ToolRiskLevel } from '@pinobot/core';

export const ALL_PLUGIN_PERMISSIONS = [
  'tools.register',
  'commands.register',
  'scheduler.register',
  'messaging.send',
  'http.outbound',
  'workspace.read',
  'workspace.write',
  'memory.read',
  'memory.write',
] as const;

export type PluginPermission = (typeof ALL_PLUGIN_PERMISSIONS)[number];

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  /** 相对于插件目录的 ESM 入口文件，默认 ./index.mjs */
  entry: string;
  permissions: PluginPermission[];
  author?: string;
  homepage?: string;
  sha256?: string;
}

export interface RegisteredPluginToolMeta {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  riskLevel: ToolRiskLevel;
  handlerName: string;
  terminal?: boolean;
  untrustedSource?: boolean;
}

export interface RegisteredPluginCommandMeta {
  name: string;
  description: string;
  handlerName: string;
}

export interface RegisteredPluginTaskMeta {
  taskId: string;
  expr: string;
  handlerName: string;
}

export interface LoadedPluginInfo {
  pluginId: string;
  manifest: PluginManifest;
  dir: string;
  enabled: boolean;
  running: boolean;
  faultCount: number;
  disabledReason?: string;
  installedFrom: PluginInstallSource;
  tools: RegisteredPluginToolMeta[];
  commands: RegisteredPluginCommandMeta[];
  tasks: RegisteredPluginTaskMeta[];
  reloadCount: number;
  lastError?: string;
}

export interface PluginSnapshotMeta {
  snapshotId: string;
  pluginId: string;
  createdAt: number;
  reason?: string;
  files: string[];
}

export interface DryRunResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  tools: RegisteredPluginToolMeta[];
  commands: RegisteredPluginCommandMeta[];
  tasks: RegisteredPluginTaskMeta[];
  durationMs: number;
}

export interface MarketplaceRegistryEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  permissions: PluginPermission[];
  /** 支持相对 registry.json 的文件路径或 https:// 下载地址 */
  downloadUrl: string;
  sha256: string;
}

export interface MarketplaceCatalog {
  version: number;
  updatedAt: string;
  plugins: MarketplaceRegistryEntry[];
}

export interface PluginSDK {
  readonly pluginId: string;
  readonly logger: {
    info(msg: string): void;
    warn(msg: string): void;
    error(msg: string): void;
  };
  registerTool(tool: {
    name: string;
    description: string;
    parameters?: Record<string, unknown>;
    riskLevel?: ToolRiskLevel;
    handlerName?: string;
    terminal?: boolean;
    untrustedSource?: boolean;
    execute?: (args: Record<string, any>) => Promise<string | unknown> | string | unknown;
  }): void;
  registerCommand(
    name: string,
    description: string,
    handlerOrName: string | ((argsText: string) => Promise<string | unknown> | string | unknown),
  ): void;
  scheduleTask(
    cronOrInterval: string,
    taskId: string,
    handlerOrName: string | (() => Promise<void> | void),
  ): void;
  sendMessage(channel: ChannelType, conversationId: string, text: string): Promise<{ ok: boolean; error?: string }>;
  readMemory(query: string): Promise<string[]>;
  writeMemory(text: string, category?: string): Promise<{ ok: boolean; id?: number; error?: string }>;
  workspace: {
    listDir(dirPath: string): Promise<string[]>;
    readFile(filePath: string): Promise<{ content: string; totalLines: number; truncated: boolean }>;
    createFile(filePath: string, content: string): Promise<{ snapshotId: string }>;
    patchFile(filePath: string, target: string, replacement: string): Promise<{ snapshotId: string }>;
  };
}
