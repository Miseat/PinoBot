/**
 * PinoBot Electron 桌面轻壳控制器（可完全脱离真实 Electron 二进制做确定性单元测试）。
 *
 * 特性：
 * - 单实例锁（二次双击自动唤醒主窗口，不重复起端口）；
 * - userData 目录隔离（data/pinobot.sqlite、secrets/config.json、user-plugins/）；
 * - 随机空闲端口 127.0.0.1:0 内嵌启动全套 PinoBot Core + PluginHost + ChannelManager + WebUI；
 * - BrowserWindow 安全加固（contextIsolation: true, nodeIntegration: false, sandbox: true）；
 * - 关闭按钮最小化至系统托盘，托盘菜单支持“打开主控制台 / 开机自启 / 彻底退出”。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ChannelManager } from '@pinobot/adapters';
import {
  ChatProvider,
  GroupModerationEngine,
  MemePickerService,
  PinoAgentRuntime,
  PinoSqliteStore,
  ProactiveDirectScheduler,
  SocialCoordinator,
} from '@pinobot/core';
import { PluginHost, PluginMarketplaceClient } from '@pinobot/plugin-host';
import { LocalFileSandbox, createFileSandboxTools, createReadWebpageTool, createWebSearchTool } from '@pinobot/tools';
import { PinoConfigStore, PinoLogBuffer, createDemoLlmCaller, createWebUiServer } from '@pinobot/webui';

export interface DesktopWindowLike {
  loadURL(url: string): Promise<void> | void;
  show(): void;
  focus(): void;
  hide(): void;
  isMinimized(): boolean;
  restore(): void;
  destroy(): void;
  on(event: 'close', listener: (e: { preventDefault(): void }) => void): void;
}

export interface DesktopTrayMenuItem {
  label: string;
  type?: 'normal' | 'checkbox' | 'separator';
  checked?: boolean;
  click?: () => void;
}

export interface DesktopTrayLike {
  setToolTip(tip: string): void;
  setContextMenu(items: DesktopTrayMenuItem[]): void;
  on(event: 'click' | 'double-click', listener: () => void): void;
  destroy(): void;
}

export interface ElectronRuntimeBindings {
  getUserDataPath(): string;
  requestSingleInstanceLock(): boolean;
  onSecondInstance(listener: () => void): void;
  createBrowserWindow(options: {
    width: number;
    height: number;
    title: string;
    preloadPath: string;
    contextIsolation: true;
    nodeIntegration: false;
    sandbox: true;
  }): DesktopWindowLike;
  createTray(tooltip: string): DesktopTrayLike;
  setLoginItemEnabled(enabled: boolean): void;
  getLoginItemEnabled(): boolean;
  quit(): void;
}

export interface DesktopStartResult {
  started: boolean;
  reason?: string;
  url?: string;
  port?: number;
  userDataDir?: string;
}

export class PinoDesktopController {
  private readonly bindings: ElectronRuntimeBindings;
  private readonly version: string;
  private readonly registryLocation: string;
  private readonly preloadPath: string;

  private mainWindow: DesktopWindowLike | null = null;
  private tray: DesktopTrayLike | null = null;
  private store: PinoSqliteStore | null = null;
  private pluginHost: PluginHost | null = null;
  private channelManager: ChannelManager | null = null;
  private coordinator: SocialCoordinator | null = null;
  private server: import('node:http').Server | null = null;
  private isQuitting = false;
  private currentUrl = '';

  constructor(options: {
    bindings: ElectronRuntimeBindings;
    version?: string;
    registryLocation?: string;
    preloadPath?: string;
  }) {
    this.bindings = options.bindings;
    this.version = options.version || '0.6.0';
    this.registryLocation = options.registryLocation || path.resolve(__dirname, '..', '..', '..', 'marketplace-sample', 'registry.json');
    this.preloadPath = options.preloadPath || path.join(__dirname, 'preload.js');
  }

  getUrl(): string {
    return this.currentUrl;
  }

  async start(): Promise<DesktopStartResult> {
    if (!this.bindings.requestSingleInstanceLock()) {
      this.bindings.quit();
      return { started: false, reason: 'secondary-instance-quit' };
    }

    const userDataDir = path.resolve(this.bindings.getUserDataPath());
    const dataDir = path.join(userDataDir, 'data');
    const secretsDir = path.join(userDataDir, 'secrets');
    const pluginsDir = path.join(userDataDir, 'user-plugins');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });

    const store = new PinoSqliteStore(path.join(dataDir, 'pinobot.sqlite'));
    const configStore = new PinoConfigStore(path.join(secretsDir, 'config.json'));
    const sandbox = new LocalFileSandbox({
      store,
      extraBlockedRoots: [secretsDir, dataDir, pluginsDir],
    });
    const pluginHost = new PluginHost({ pluginsDir, store, sandbox });
    const marketplace = new PluginMarketplaceClient({ host: pluginHost, registryLocation: this.registryLocation });

    const demoLlm = createDemoLlmCaller(() => store.listGrants()[0]?.realPath ?? null);
    const getAllTools = () => [
      ...createFileSandboxTools(sandbox),
      createWebSearchTool(),
      createReadWebpageTool(),
      ...pluginHost.getAgentTools(),
    ];

    let coordinator!: SocialCoordinator;
    const runtime = new PinoAgentRuntime({
      store,
      llm: (req) => {
        const cfg = configStore.getInternalConfig().llm;
        if (cfg.mode === 'live' && cfg.apiKey) {
          return new ChatProvider({ provider: cfg.provider, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model }).chat(req);
        }
        return demoLlm(req);
      },
      tools: getAllTools(),
      computeFileHash: (p) => sandbox.computeSha256(p),
      dailyTokenLimit: configStore.getInternalConfig().llm.dailyTokenLimit,
      onSlowRunAck: async (info) => {
        await coordinator.sendAckIfSlow(info.runId, info.channel, info.conversationId);
      },
    });
    const initCfg = configStore.getInternalConfig();
    const logBuffer = new PinoLogBuffer(1000);
    const moderationEngine = new GroupModerationEngine({ store, policy: initCfg.moderation });
    const memePicker = new MemePickerService({ policy: initCfg.meme });
    coordinator = new SocialCoordinator({
      store,
      runtime,
      getTools: getAllTools,
      personaPrompt: initCfg.llm.systemPrompt,
      proactiveInGroup: initCfg.social.proactiveInGroup
        || initCfg.channels.dingtalk.proactiveInGroup
        || initCfg.channels.feishu.proactiveInGroup
        || initCfg.channels.qqOneBot.proactiveInGroup,
      moderation: moderationEngine,
      memePicker,
    });
    coordinator.updateSocialPolicy(initCfg.social);
    coordinator.setGroupOverrides(initCfg.groupOverrides);
    const channelManager = new ChannelManager(coordinator);
    const proactiveScheduler = new ProactiveDirectScheduler({
      store,
      getAdapter: (ch) => channelManager.getAdapters().find((a) => a.channel === ch),
      llm: (req) => {
        const cfg = configStore.getInternalConfig().llm;
        if (cfg.mode === 'live' && cfg.apiKey) {
          return new ChatProvider({ provider: cfg.provider, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model }).chat(req);
        }
        return demoLlm(req);
      },
      getPersona: () => configStore.getInternalConfig().llm.systemPrompt,
      config: initCfg.proactiveDirect,
    });
    const server = createWebUiServer({
      store,
      sandbox,
      configStore,
      pluginHost,
      marketplace,
      channelManager,
      coordinator,
      proactiveScheduler,
      logBuffer,
      version: this.version,
    });

    await pluginHost.loadAll();
    const chCfg = configStore.getInternalConfig().channels;
    await channelManager.applyConfig({
      dingtalk: chCfg.dingtalk,
      feishu: chCfg.feishu,
      qqOneBot: chCfg.qqOneBot,
    });
    proactiveScheduler.start();
    logBuffer.info('desktop', `PinoBot 桌面壳 v${this.version} 启动完成`);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const url = `http://127.0.0.1:${port}`;

    this.store = store;
    this.pluginHost = pluginHost;
    this.coordinator = coordinator;
    this.channelManager = channelManager;
    this.server = server;
    this.currentUrl = url;

    this.mainWindow = this.bindings.createBrowserWindow({
      width: 1220,
      height: 820,
      title: `PinoBot v${this.version}`,
      preloadPath: this.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });

    // 关闭窗口默认最小化至系统托盘驻留
    this.mainWindow.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        this.mainWindow?.hide();
      }
    });
    await this.mainWindow.loadURL(url);

    this.tray = this.bindings.createTray(`PinoBot v${this.version}`);
    this.tray.setToolTip(`PinoBot v${this.version} 运行中`);
    this.refreshTrayMenu();
    this.tray.on('click', () => this.showMainWindow());
    this.tray.on('double-click', () => this.showMainWindow());

    this.bindings.onSecondInstance(() => this.showMainWindow());

    return { started: true, url, port, userDataDir };
  }

  refreshTrayMenu(): void {
    if (!this.tray) return;
    const autoStart = this.bindings.getLoginItemEnabled();
    this.tray.setContextMenu([
      { label: '打开 PinoBot 控制台', click: () => this.showMainWindow() },
      {
        label: '开机自动启动',
        type: 'checkbox',
        checked: autoStart,
        click: () => {
          this.bindings.setLoginItemEnabled(!this.bindings.getLoginItemEnabled());
          this.refreshTrayMenu();
        },
      },
      { label: '-', type: 'separator' },
      { label: '彻底退出 PinoBot', click: () => { void this.quit(); } },
    ]);
  }

  showMainWindow(): void {
    if (!this.mainWindow) return;
    if (this.mainWindow.isMinimized()) this.mainWindow.restore();
    this.mainWindow.show();
    this.mainWindow.focus();
  }

  async quit(): Promise<void> {
    if (this.isQuitting) return;
    this.isQuitting = true;
    this.coordinator?.dispose();
    await this.channelManager?.stopAll().catch(() => {});
    await this.pluginHost?.dispose().catch(() => {});
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
    this.store?.close();
    this.store = null;
    this.tray?.destroy();
    this.tray = null;
    this.mainWindow?.destroy();
    this.mainWindow = null;
    this.bindings.quit();
  }
}
