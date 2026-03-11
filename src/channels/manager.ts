import { MessageBus, toSessionKey, type InboundMediaItem, type OutboundMessage } from '../bus/index.js';
import type { NanobotConfig } from '../config/schema.js';
import { getMediaDir } from '../config/paths.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import {
  DingTalkChannel,
  DiscordChannel,
  EmailChannel,
  FeishuChannel,
  MatrixChannel,
  MochatChannel,
  QQChannel,
  SlackChannel,
  TelegramChannel,
  WecomChannel,
  WhatsAppChannel,
} from './adapters.js';
import type { ChannelAgentProcessor, ChannelInboundPayload, ChannelMediaItem, ChannelName, ChannelStatus } from './types.js';
import { getChannelConfig } from './types.js';

/**
 * 多通道管理器：统一接入 bus，并将入站消息转发到 agent。
 */
export class ChannelManager {
  private readonly config: NanobotConfig;
  private readonly agentProcessor: ChannelAgentProcessor;
  private readonly bus: MessageBus;
  private readonly adapters = new Map<ChannelName, BaseChannelAdapter>();
  private readonly runtimeTasks = new Map<ChannelName, Promise<void>>();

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

    this.adapters.set('telegram', new TelegramChannel(getChannelConfig(this.config, 'telegram')));
    this.adapters.set('discord', new DiscordChannel(getChannelConfig(this.config, 'discord')));
    this.adapters.set('feishu', new FeishuChannel(getChannelConfig(this.config, 'feishu')));
    this.adapters.set('whatsapp', new WhatsAppChannel(getChannelConfig(this.config, 'whatsapp')));
    this.adapters.set('mochat', new MochatChannel(getChannelConfig(this.config, 'mochat')));
    this.adapters.set('dingtalk', new DingTalkChannel(getChannelConfig(this.config, 'dingtalk')));
    this.adapters.set('slack', new SlackChannel(getChannelConfig(this.config, 'slack')));
    this.adapters.set('qq', new QQChannel(getChannelConfig(this.config, 'qq')));
    this.adapters.set('wecom', new WecomChannel(getChannelConfig(this.config, 'wecom')));
    this.adapters.set('matrix', new MatrixChannel(getChannelConfig(this.config, 'matrix')));
    this.adapters.set('email', new EmailChannel(getChannelConfig(this.config, 'email')));

    this.bus.onInbound(async (message) => {
      const payload: {
        senderId: string;
        chatId: string;
        content: string;
        media?: ChannelMediaItem[];
        metadata?: Record<string, unknown>;
      } = {
        senderId: message.senderId,
        chatId: message.chatId,
        content: message.content,
        metadata: message.metadata,
      };
      const media = this.toChannelMedia(message.media);
      if (media && media.length > 0) {
        payload.media = media;
      }
      await this.handleInbound(message.channel as ChannelName, payload);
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
   * 启动所有已启用通道运行态。
   */
  async startAll(): Promise<void> {
    for (const [name, adapter] of this.adapters.entries()) {
      if (!adapter.isEnabled()) {
        continue;
      }
      if (this.runtimeTasks.has(name)) {
        continue;
      }
      const task = adapter
        .start({
          publishInbound: async (message) => {
            await this.bus.publishInbound(message);
          },
          mediaRootDir: getMediaDir(),
          groqApiKey: this.config.providers.groq.apiKey,
        })
        .catch((error) => {
          logError({
            module: 'channels.manager',
            action: 'channel_runtime_failed',
            errorType: error instanceof Error ? error.name : 'UnknownError',
            detail: `channel=${name}`,
          });
        })
        .finally(() => {
          this.runtimeTasks.delete(name);
        });
      this.runtimeTasks.set(name, task);
      logInfo({
        module: 'channels.manager',
        action: 'channel_started',
        detail: `channel=${name}`,
      });
    }
  }

  /**
   * 停止所有通道运行态。
   */
  async stopAll(): Promise<void> {
    for (const [name, adapter] of this.adapters.entries()) {
      if (!adapter.isRunning()) {
        continue;
      }
      await adapter.stop();
      logInfo({
        module: 'channels.manager',
        action: 'channel_stopped',
        detail: `channel=${name}`,
      });
    }
    const tasks = [...this.runtimeTasks.values()];
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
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

    const inbound = adapter.toInbound(this.normalizeInboundPayload(channel, payload));
    const metadataSessionKey = typeof inbound.metadata.sessionKey === 'string' ? inbound.metadata.sessionKey : '';
    // 通道可在 metadata 中显式声明线程/话题级 session key，manager 只负责透传而不理解协议细节。
    const sessionKey = metadataSessionKey || toSessionKey(inbound);
    const agentResult = await this.agentProcessor.processDirect(inbound.content, sessionKey);

    const outbound: OutboundMessage = {
      channel,
      chatId: inbound.chatId,
      content: agentResult.content,
      metadata: {
        sessionKey,
      },
    };

    if (!agentResult.suppressOutbound) {
      await this.bus.publishOutbound(outbound);
    }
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
   * 返回通道状态摘要。
   */
  getStatus(): ChannelStatus[] {
    const names: ChannelName[] = [
      'telegram',
      'discord',
      'feishu',
      'whatsapp',
      'mochat',
      'dingtalk',
      'slack',
      'qq',
      'wecom',
      'matrix',
      'email',
    ];
    return names.map((name) => {
      const adapter = this.adapters.get(name)!;
      return {
        name,
        enabled: adapter.isEnabled(),
        running: adapter.isRunning(),
        allowFromCount: adapter.getAllowFromCount(),
        sentCount: adapter.getSentMessages().length,
      };
    });
  }

  /**
   * 对 Telegram/Discord 入站媒体做内容归一化，生成可检索文本片段。
   */
  private normalizeInboundPayload(channel: ChannelName, payload: ChannelInboundPayload): ChannelInboundPayload {
    if ((channel !== 'telegram' && channel !== 'discord') || !payload.media || payload.media.length === 0) {
      return payload;
    }

    const mediaLines = payload.media.map((item) => this.mediaItemToLine(item));
    const mergedContent = [payload.content, ...mediaLines]
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .join('\n');
    const metadata: Record<string, unknown> = {
      ...(payload.metadata ?? {}),
      mediaCount: payload.media.length,
      media: payload.media,
    };
    return {
      ...payload,
      content: mergedContent || '[empty message]',
      metadata,
    };
  }

  /**
   * 将单个媒体项渲染为统一文本片段。
   */
  private mediaItemToLine(item: ChannelMediaItem): string {
    if (item.transcription && (item.type === 'voice' || item.type === 'audio')) {
      return `[transcription: ${item.transcription}]`;
    }
    if (item.type === 'attachment' && typeof item.sizeBytes === 'number' && item.sizeBytes > 20 * 1024 * 1024) {
      return `[attachment: ${item.name ?? 'file'} - too large]`;
    }
    const locator = item.path ?? item.url ?? item.name ?? item.type;
    return `[${item.type}: ${locator}]`;
  }

  /**
   * 将 bus 媒体数组收敛为通道媒体类型，丢弃未知 type。
   */
  private toChannelMedia(media: InboundMediaItem[] | undefined): ChannelMediaItem[] | undefined {
    if (!media || media.length === 0) {
      return undefined;
    }
    const normalized: ChannelMediaItem[] = [];
    for (const item of media) {
      const type = item.type;
      if (type !== 'image' && type !== 'voice' && type !== 'audio' && type !== 'file' && type !== 'attachment') {
        continue;
      }
      const mediaItem: ChannelMediaItem = { type };
      if (typeof item.path === 'string') {
        mediaItem.path = item.path;
      }
      if (typeof item.url === 'string') {
        mediaItem.url = item.url;
      }
      if (typeof item.name === 'string') {
        mediaItem.name = item.name;
      }
      if (typeof item.transcription === 'string') {
        mediaItem.transcription = item.transcription;
      }
      if (typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes)) {
        mediaItem.sizeBytes = item.sizeBytes;
      }
      normalized.push(mediaItem);
    }
    return normalized;
  }
}
