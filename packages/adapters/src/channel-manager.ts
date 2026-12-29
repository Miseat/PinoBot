/**
 * 多通道生命周期管理器：统一管理钉钉 Stream 与飞书 WS 实例、热重连、状态查询与 SocialCoordinator 桥接。
 */

import type { CanonicalEvent, ChannelAdapter, SocialCoordinator } from '@pinobot/core';
import { DingTalkStreamAdapter } from './dingtalk-stream';
import { FeishuWsAdapter } from './feishu-ws';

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
}

export interface ChannelStatusSnapshot {
  channel: 'dingtalk' | 'feishu';
  enabled: boolean;
  configured: boolean;
  status: string;
  lastError: string;
}

export class ChannelManager {
  private readonly coordinator: SocialCoordinator;
  private dingtalk: DingTalkStreamAdapter | null = null;
  private feishu: FeishuWsAdapter | null = null;
  private lastConfig: ChannelsRuntimeConfig = {};
  private lastErrors: Record<'dingtalk' | 'feishu', string> = { dingtalk: '', feishu: '' };

  constructor(coordinator: SocialCoordinator) {
    this.coordinator = coordinator;
  }

  private handleEvent = (event: CanonicalEvent): void => {
    if (event.type === 'message') {
      void this.coordinator.ingest(event.message).catch(() => {});
    } else if (event.type === 'card_action') {
      void this.coordinator.handleCardAction(event.action).catch(() => {});
    } else if (event.type === 'lifecycle' && event.status === 'error') {
      if (event.channel === 'dingtalk' || event.channel === 'feishu') {
        this.lastErrors[event.channel] = event.detail || '连接异常';
      }
    }
  };

  async applyConfig(config: ChannelsRuntimeConfig): Promise<ChannelStatusSnapshot[]> {
    this.lastConfig = config;
    await this.stopAll();
    this.lastErrors = { dingtalk: '', feishu: '' };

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

    return this.getStatuses();
  }

  getAdapters(): ChannelAdapter[] {
    const list: ChannelAdapter[] = [];
    if (this.dingtalk) list.push(this.dingtalk);
    if (this.feishu) list.push(this.feishu);
    return list;
  }

  getStatuses(): ChannelStatusSnapshot[] {
    const dt = this.lastConfig.dingtalk;
    const fsCfg = this.lastConfig.feishu;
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
  }
}
