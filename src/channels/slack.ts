import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, SlackChannelConfig } from './types.js';

interface SlackWebClientLike {
  chatPostMessage: (options: { channel: string; text: string; thread_ts?: string }) => Promise<void>;
  filesUploadV2: (options: { channel: string; file: string; thread_ts?: string }) => Promise<void>;
  reactionsAdd?: (options: { channel: string; name: string; timestamp: string }) => Promise<void>;
  reactionsRemove?: (options: { channel: string; name: string; timestamp: string }) => Promise<void>;
}

/**
 * Slack 通道实现。
 *
 * 说明：
 * 1. 当前仍以运行时包装器为主，但已补齐上游 `send()` 的 thread/media 关键语义。
 * 2. 真正的 Socket Mode 入站链路后续再继续对齐。
 */
export class SlackChannel extends BaseChannelAdapter<SlackChannelConfig> {
  protected webClient: SlackWebClientLike | null = null;

  /**
   * 初始化 Slack 通道。
   */
  constructor(config: SlackChannelConfig) {
    super('slack', config);
  }

  /**
   * 启动 Slack 运行时。
   *
   * 说明：
   * 1. 先保留统一生命周期入口，便于后续补齐 socket/events 语义。
   * 2. 当前仅记录模式，不与外部 Slack API 建立连接。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    logInfo({
      module: 'channels.slack',
      action: 'runtime_wrapper_started',
      detail: `mode=${this.config.mode}`,
    });
  }

  /**
   * 发送 Slack 消息，并在频道消息中保留 thread 语义。
   */
  async send(message: OutboundMessage): Promise<void> {
    if (!this.webClient) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.slack',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=client_not_initialized',
      });
      return;
    }

    const slackMetadata = this.toSlackMetadata(message.metadata);
    const threadTs = slackMetadata.threadTs && slackMetadata.channelType !== 'im' ? slackMetadata.threadTs : undefined;
    const media = message.media ?? [];

    if (message.content.trim() || media.length === 0) {
      const text = media.length > 0 ? `${message.content}\n` : message.content || ' ';
      await this.webClient.chatPostMessage({
        channel: message.chatId,
        text,
        ...(threadTs ? { thread_ts: threadTs } : {}),
      });
    }

    for (const mediaPath of media) {
      await this.webClient.filesUploadV2({
        channel: message.chatId,
        file: mediaPath,
        ...(threadTs ? { thread_ts: threadTs } : {}),
      });
    }

    this.recordSentMessage(message);
    if (message.metadata._progress !== true) {
      await this.updateReactionEmoji(message.chatId, slackMetadata.eventTs);
    }
    logInfo({
      module: 'channels.slack',
      action: 'send_message',
      chatId: message.chatId,
      detail: `media=${media.length}`,
    });
  }

  /**
   * 读取 Slack metadata。
   */
  private toSlackMetadata(metadata: Record<string, unknown>): { threadTs?: string; channelType?: string; eventTs?: string } {
    const rawSlack = metadata.slack;
    if (!rawSlack || typeof rawSlack !== 'object' || Array.isArray(rawSlack)) {
      return {};
    }
    const result: { threadTs?: string; channelType?: string; eventTs?: string } = {};
    if (typeof (rawSlack as Record<string, unknown>).thread_ts === 'string') {
      result.threadTs = (rawSlack as Record<string, unknown>).thread_ts as string;
    }
    if (typeof (rawSlack as Record<string, unknown>).channel_type === 'string') {
      result.channelType = (rawSlack as Record<string, unknown>).channel_type as string;
    }
    const rawEvent = (rawSlack as Record<string, unknown>).event;
    if (rawEvent && typeof rawEvent === 'object' && !Array.isArray(rawEvent)) {
      const eventTs = (rawEvent as Record<string, unknown>).ts;
      if (typeof eventTs === 'string') {
        result.eventTs = eventTs;
      }
    }
    return result;
  }

  /**
   * 更新 Slack 消息反应状态。
   *
   * 说明：
   * 1. 先移除 in-progress 反应，再补上完成反应。
   * 2. 反应更新失败不应影响消息发送主流程。
   */
  private async updateReactionEmoji(chatId: string, ts?: string): Promise<void> {
    if (!this.webClient || !ts) {
      return;
    }

    try {
      await this.webClient.reactionsRemove?.({
        channel: chatId,
        name: this.config.reactEmoji,
        timestamp: ts,
      });
    } catch {
      // 反应状态只是附加体验，不应阻断消息发送。
    }

    if (!this.config.doneEmoji) {
      return;
    }

    try {
      await this.webClient.reactionsAdd?.({
        channel: chatId,
        name: this.config.doneEmoji,
        timestamp: ts,
      });
    } catch {
      // 同上，完成反应更新失败不影响主流程。
    }
  }
}
