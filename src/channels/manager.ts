import { MessageBus, toSessionKey, type OutboundMessage } from '../bus/index.js';
import type { NanobotConfig } from '../config/schema.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import {
  DiscordChannelAdapter,
  FeishuChannelAdapter,
  TelegramChannelAdapter,
  WhatsAppChannelAdapter,
} from './adapters.js';
import type { ChannelAgentProcessor, ChannelInboundPayload, ChannelName, ChannelStatus } from './types.js';
import { getChannelConfig } from './types.js';

/**
 * 四通道管理器：统一接入 bus，并将入站消息转发到 agent。
 */
export class ChannelManager {
  private readonly config: NanobotConfig;
  private readonly agentProcessor: ChannelAgentProcessor;
  private readonly bus: MessageBus;
  private readonly adapters = new Map<ChannelName, BaseChannelAdapter>();

  /**
   * 初始化通道管理器。
   */
  constructor(options: {
    config: NanobotConfig;
    agentProcessor: ChannelAgentProcessor;
    bus?: MessageBus;
  }) {
    this.config = options.config;
    this.agentProcessor = options.agentProcessor;
    this.bus = options.bus ?? new MessageBus();

    this.adapters.set('telegram', new TelegramChannelAdapter(getChannelConfig(this.config, 'telegram')));
    this.adapters.set('discord', new DiscordChannelAdapter(getChannelConfig(this.config, 'discord')));
    this.adapters.set('feishu', new FeishuChannelAdapter(getChannelConfig(this.config, 'feishu')));
    this.adapters.set('whatsapp', new WhatsAppChannelAdapter(getChannelConfig(this.config, 'whatsapp')));

    this.bus.onInbound(async (message) => {
      await this.handleInbound(message.channel as ChannelName, {
        senderId: message.senderId,
        chatId: message.chatId,
        content: message.content,
        metadata: message.metadata,
      });
    });

    this.bus.onOutbound(async (message) => {
      await this.dispatchOutbound(message);
    });
  }

  /**
   * 获取 bus 实例。
   */
  getBus(): MessageBus {
    return this.bus;
  }

  /**
   * 处理指定通道入站消息。
   */
  async handleInbound(channel: ChannelName, payload: ChannelInboundPayload): Promise<{ accepted: boolean; reason?: string }> {
    const adapter = this.adapters.get(channel);
    if (!adapter) {
      return { accepted: false, reason: 'channel_not_found' };
    }
    if (!adapter.isEnabled()) {
      return { accepted: false, reason: 'channel_disabled' };
    }
    if (!adapter.isAllowedSender(payload.senderId)) {
      logWarn({
        module: `channels.${channel}`,
        action: 'reject_sender',
        chatId: payload.chatId,
        detail: `senderId=${payload.senderId}`,
      });
      return { accepted: false, reason: 'sender_not_allowed' };
    }

    const inbound = adapter.toInbound(payload);
    const sessionKey = toSessionKey(inbound);
    const agentResult = await this.agentProcessor.processDirect(inbound.content, sessionKey);

    const outbound: OutboundMessage = {
      channel,
      chatId: inbound.chatId,
      content: agentResult.content,
      metadata: {
        sessionKey,
      },
    };

    await this.bus.publishOutbound(outbound);
    logInfo({
      module: `channels.${channel}`,
      action: 'inbound_processed',
      sessionId: sessionKey,
      chatId: inbound.chatId,
    });
    return { accepted: true };
  }

  /**
   * 发送出站消息到对应通道。
   */
  async dispatchOutbound(message: OutboundMessage): Promise<void> {
    const channel = message.channel as ChannelName;
    const adapter = this.adapters.get(channel);
    if (!adapter || !adapter.isEnabled()) {
      return;
    }
    await adapter.send(message);
  }

  /**
   * 获取指定通道发送记录。
   */
  getSentMessages(channel: ChannelName): OutboundMessage[] {
    const adapter = this.adapters.get(channel);
    return adapter ? adapter.getSentMessages() : [];
  }

  /**
   * 返回四通道状态摘要。
   */
  getStatus(): ChannelStatus[] {
    const names: ChannelName[] = ['telegram', 'discord', 'feishu', 'whatsapp'];
    return names.map((name) => {
      const adapter = this.adapters.get(name)!;
      return {
        name,
        enabled: adapter.isEnabled(),
        allowFromCount: adapter.getAllowFromCount(),
        sentCount: adapter.getSentMessages().length,
      };
    });
  }
}
