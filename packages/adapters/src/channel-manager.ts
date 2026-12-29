/**
 * 多通道生命周期管理器：统一管理钉钉 Stream、飞书 WS 与 QQ OneBot v11 实例、热重连、状态查询与 SocialCoordinator 桥接。
 */

import type { CanonicalEvent, ChannelAdapter, SocialCoordinator } from '@pinobot/core';
import { DingTalkStreamAdapter } from './dingtalk-stream';
import { FeishuWsAdapter } from './feishu-ws';
import { QqOneBotAdapter } from './qq-onebot';

export interface ChannelsRuntimeConfig {
  dingtalk?: {
    enabled: boolean;
    clientId: string;
    clientSecret: string;
    robotCode?: string;
    ownerUserIds?: string[];
    cardTemplateId?: string;
  };
  feishu?: {
    enabled: boolean;
    appId: string;
    appSecret: string;
    ownerOpenIds?: string[];
  };
  qqOneBot?: {
    enabled: boolean;
    wsUrl: string;
    accessToken?: string;
    selfId?: string;
    ownerUserIds?: string[];
    groupWhitelist?: string[];
  };
}

export interface ChannelStatusSnapshot {
  channel: 'dingtalk' | 'feishu' | 'qq-onebot';
  enabled: boolean;
  configured: boolean;
  status: string;
  lastError: string;
}

export class ChannelManager {
  private readonly coordinator: SocialCoordinator;
  private dingtalk: DingTalkStreamAdapter | null = null;
  private feishu: FeishuWsAdapter | null = null;
  private qqOneBot: QqOneBotAdapter | null = null;
  private lastConfig: ChannelsRuntimeConfig = {};
  private lastErrors: Record<'dingtalk' | 'feishu' | 'qq-onebot', string> = {
    dingtalk: '',
    feishu: '',
    'qq-onebot': '',
  };

  constructor(coordinator: SocialCoordinator) {
    this.coordinator = coordinator;
  }

  private handleEvent = (event: CanonicalEvent): void => {
    if (event.type === 'message') {
      void this.coordinator.ingest(event.message).catch(() => {});
    } else if (event.type === 'card_action') {
      void this.coordinator.handleCardAction(event.action).catch(() => {});
    } else if (event.type === 'lifecycle' && event.status === 'error') {
      if (event.channel === 'dingtalk' || event.channel === 'feishu' || event.channel === 'qq-onebot') {
        this.lastErrors[event.channel] = event.detail || '连接异常';
      }
    }
  };

  async applyConfig(config: ChannelsRuntimeConfig): Promise<ChannelStatusSnapshot[]> {
    this.lastConfig = config;
    await this.stopAll();
    this.lastErrors = { dingtalk: '', feishu: '', 'qq-onebot': '' };

    const dt = config.dingtalk;
    if (dt?.enabled && dt.clientId && dt.clientSecret) {
      this.dingtalk = new DingTalkStreamAdapter({
        clientId: dt.clientId,
        clientSecret: dt.clientSecret,
        robotCode: dt.robotCode,
        ownerUserIds: dt.ownerUserIds,
        cardTemplateId: dt.cardTemplateId,
      });
      this.coordinator.registerAdapter(this.dingtalk);
      try {
        await this.dingtalk.start(this.handleEvent);
      } catch (err: any) {
        this.lastErrors.dingtalk = String(err?.message || err);
      }
    }

    const fsCfg = config.feishu;
    if (fsCfg?.enabled && fsCfg.appId && fsCfg.appSecret) {
      this.feishu = new FeishuWsAdapter({
        appId: fsCfg.appId,
        appSecret: fsCfg.appSecret,
        ownerOpenIds: fsCfg.ownerOpenIds,
      });
      this.coordinator.registerAdapter(this.feishu);
      try {
        await this.feishu.start(this.handleEvent);
      } catch (err: any) {
        this.lastErrors.feishu = String(err?.message || err);
      }
    }

    const qqCfg = config.qqOneBot;
    if (qqCfg?.enabled && qqCfg.wsUrl) {
      this.qqOneBot = new QqOneBotAdapter({
        wsUrl: qqCfg.wsUrl,
        accessToken: qqCfg.accessToken,
        selfId: qqCfg.selfId,
        ownerUserIds: qqCfg.ownerUserIds,
        groupWhitelist: qqCfg.groupWhitelist,
      });
      this.coordinator.registerAdapter(this.qqOneBot);
      try {
        await this.qqOneBot.start(this.handleEvent);
      } catch (err: any) {
        this.lastErrors['qq-onebot'] = String(err?.message || err);
      }
    }

    return this.getStatuses();
  }

  getAdapters(): ChannelAdapter[] {
    const list: ChannelAdapter[] = [];
    if (this.dingtalk) list.push(this.dingtalk);
    if (this.feishu) list.push(this.feishu);
    if (this.qqOneBot) list.push(this.qqOneBot);
    return list;
  }

  getStatuses(): ChannelStatusSnapshot[] {
    const dt = this.lastConfig.dingtalk;
    const fsCfg = this.lastConfig.feishu;
    const qqCfg = this.lastConfig.qqOneBot;
    return [
      {
        channel: 'dingtalk',
        enabled: Boolean(dt?.enabled),
        configured: Boolean(dt?.clientId && dt?.clientSecret),
        status: this.dingtalk ? this.dingtalk.getStatus().status : 'disconnected',
        lastError: this.lastErrors.dingtalk || (this.dingtalk?.getStatus().lastError ?? ''),
      },
      {
        channel: 'feishu',
        enabled: Boolean(fsCfg?.enabled),
        configured: Boolean(fsCfg?.appId && fsCfg?.appSecret),
        status: this.feishu ? this.feishu.getStatus().status : 'disconnected',
        lastError: this.lastErrors.feishu || (this.feishu?.getStatus().lastError ?? ''),
      },
      {
        channel: 'qq-onebot',
        enabled: Boolean(qqCfg?.enabled),
        configured: Boolean(qqCfg?.wsUrl),
        status: this.qqOneBot ? this.qqOneBot.getStatus().status : 'disconnected',
        lastError: this.lastErrors['qq-onebot'] || (this.qqOneBot?.getStatus().lastError ?? ''),
      },
    ];
  }

  async stopAll(): Promise<void> {
    if (this.dingtalk) {
      await this.dingtalk.stop();
      this.dingtalk = null;
    }
    if (this.feishu) {
      await this.feishu.stop();
      this.feishu = null;
    }
    if (this.qqOneBot) {
      await this.qqOneBot.stop();
      this.qqOneBot = null;
    }
  }
}
