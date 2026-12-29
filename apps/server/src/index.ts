/**
 * PinoBot 本地 / Linux 无头服务端入口（M1~M4 完整闭环）。
 *
 * 环境变量：
 * - PINOBOT_HOME（可选；设置后 data/secrets/user-plugins 默认落在该目录下）
 * - PINOBOT_HOST（默认 127.0.0.1；Docker 部署设为 0.0.0.0）
 * - PINOBOT_PORT（默认 3210）
 * - PINOBOT_DATA_DIR（默认 <PINOBOT_HOME 或 repoRoot>/data）
 * - PINOBOT_SECRETS_DIR（默认 <PINOBOT_HOME 或 repoRoot>/secrets）
 * - PINOBOT_PLUGINS_DIR（默认 <PINOBOT_HOME 或 repoRoot>/user-plugins）
 * - PINOBOT_REGISTRY_URL（默认 <repoRoot>/marketplace-sample/registry.json）
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ChannelManager } from '@pinobot/adapters';
import {
  ChatProvider,
  ChatStyleEngine,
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

export function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (typeof raw?.version === 'string' && raw.version.trim()) return raw.version.trim();
  } catch {
    // fall back below
  }
  return '0.1.0';
}

export interface StartServerOptions {
  host?: string;
  port?: number;
  homeDir?: string;
}

export async function startServer(opts: StartServerOptions = {}): Promise<void> {
  const version = readPackageVersion();
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const homeRoot = opts.homeDir
    ? path.resolve(opts.homeDir)
    : (process.env.PINOBOT_HOME ? path.resolve(process.env.PINOBOT_HOME) : repoRoot);
  const host = opts.host || process.env.PINOBOT_HOST || '127.0.0.1';
  const port = Math.max(0, Number(opts.port ?? process.env.PINOBOT_PORT ?? 3210));
  const dataDir = path.resolve(process.env.PINOBOT_DATA_DIR || path.join(homeRoot, 'data'));
  const secretsDir = path.resolve(process.env.PINOBOT_SECRETS_DIR || path.join(homeRoot, 'secrets'));
  const pluginsDir = path.resolve(process.env.PINOBOT_PLUGINS_DIR || path.join(homeRoot, 'user-plugins'));
  const registryLocation = process.env.PINOBOT_REGISTRY_URL || path.join(repoRoot, 'marketplace-sample', 'registry.json');
  const dbPath = path.join(dataDir, 'pinobot.sqlite');
  const configPath = path.join(secretsDir, 'config.json');

  const store = new PinoSqliteStore(dbPath);
  const configStore = new PinoConfigStore(configPath);
  const sandbox = new LocalFileSandbox({
    store,
    // 硬黑名单保护核心源码、密钥、数据库与插件源码目录（仅允许 PluginBuilderService 管理插件）
    extraBlockedRoots: [
      secretsDir,
      dataDir,
      pluginsDir,
      path.join(repoRoot, 'packages'),
      path.join(repoRoot, 'apps'),
    ],
  });

  const pluginHost = new PluginHost({
    pluginsDir,
    store,
    sandbox,
  });
  const marketplace = new PluginMarketplaceClient({
    host: pluginHost,
    registryLocation,
  });

  const demoLlm = createDemoLlmCaller(() => store.listGrants()[0]?.realPath ?? null);
  const resolveLlm = (req: any) => {
    const cfg = configStore.getInternalConfig().llm;
    if (cfg.mode === 'live' && cfg.apiKey) {
      const provider = new ChatProvider({
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
      });
      return provider.chat({
        ...req,
        temperature: req.temperature ?? cfg.temperature,
        maxTokens: req.maxTokens ?? cfg.maxOutputTokens,
      });
    }
    return demoLlm(req);
  };

  const getAllTools = () => [
    ...createFileSandboxTools(sandbox),
    createWebSearchTool(),
    createReadWebpageTool(),
    ...pluginHost.getAgentTools(),
  ];

  let coordinator!: SocialCoordinator;
  const runtime = new PinoAgentRuntime({
    store,
    llm: resolveLlm,
    tools: getAllTools(),
    computeFileHash: (p) => sandbox.computeSha256(p),
    dailyTokenLimit: configStore.getInternalConfig().llm.dailyTokenLimit,
    onSlowRunAck: async (info) => {
      await coordinator.sendAckIfSlow(info.runId, info.channel, info.conversationId);
    },
  });

  const pubCfg = configStore.getInternalConfig();
  const logBuffer = new PinoLogBuffer(1000);
  const moderationEngine = new GroupModerationEngine({ store, policy: pubCfg.moderation });
  const memePicker = new MemePickerService({ policy: pubCfg.meme });
  const chatStyleEngine = new ChatStyleEngine({ policy: pubCfg.chatStyle, baseDir: homeRoot });
  coordinator = new SocialCoordinator({
    store,
    runtime,
    getTools: getAllTools,
    personaPrompt: pubCfg.llm.systemPrompt,
    proactiveInGroup: pubCfg.social.proactiveInGroup
      || pubCfg.channels.dingtalk.proactiveInGroup
      || pubCfg.channels.feishu.proactiveInGroup
      || pubCfg.channels.qqOneBot.proactiveInGroup,
    moderation: moderationEngine,
    memePicker,
    chatStyle: chatStyleEngine,
  });
  coordinator.updateSocialPolicy(pubCfg.social);
  coordinator.setGroupOverrides(pubCfg.groupOverrides);
  const channelManager = new ChannelManager(coordinator);
  const proactiveScheduler = new ProactiveDirectScheduler({
    store,
    getAdapter: (ch) => channelManager.getAdapters().find((a) => a.channel === ch),
    llm: resolveLlm,
    getPersona: () => configStore.getInternalConfig().llm.systemPrompt,
    config: pubCfg.proactiveDirect,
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
    version,
  });

  const loadedPlugins = await pluginHost.loadAll();
  const chCfg = configStore.getInternalConfig().channels;
  const statuses = await channelManager.applyConfig({
    dingtalk: chCfg.dingtalk,
    feishu: chCfg.feishu,
    qqOneBot: chCfg.qqOneBot,
  });
  proactiveScheduler.start();
  logBuffer.info(
    'server',
    `启动完成，已发现插件 ${loadedPlugins.length} 个，表情包 ${memePicker.count()} 张，风格 ${chatStyleEngine.listAvailableStyles().length} 个（主风格: ${pubCfg.chatStyle.primaryStyle || '未设'}）`,
  );
  logBuffer.info('channels', `通道状态: ${statuses.map((s) => `${s.channel}=${s.status}`).join(', ')}`);

  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    const pub = configStore.getPublicConfig();
    console.log('==============================================');
    console.log(`  PinoBot v${version} 已启动`);
    console.log(`  控制台地址: http://${host}:${actualPort}`);
    console.log(`  数据目录  : ${homeRoot}`);
    console.log(`  数据库路径: ${dbPath}`);
    console.log(`  插件目录  : ${pluginsDir} (已发现 ${loadedPlugins.length} 个)`);
    console.log(`  当前模式  : ${pub.llm.mode === 'live' && pub.llm.hasApiKey ? '真实大模型 (live)' : '离线演练模式 (demo)'}`);
    console.log(`  访问鉴权  : ${pub.security.hasAdminToken ? '已开启' : '未开启（默认仅监听本机）'}`);
    console.log('==============================================');
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[PinoBot] 收到 ${signal}，正在优雅关闭...`);
    proactiveScheduler.stop();
    coordinator.dispose();
    await channelManager.stopAll().catch(() => {});
    await pluginHost.dispose().catch(() => {});
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => {
      store.close();
      process.exit(1);
    }, 5000).unref();
  };

  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
}

if (require.main === module) {
  void startServer();
}
