import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson } from './http-client.js';
import type { DiscordChannelConfig } from './types.js';

const DISCORD_API_BASE = 'https://discord.com/api/v10';

/**
 * Discord 通道实现：使用 Bot Token 调用 Discord REST 发送消息。
 */
export class DiscordChannel extends BaseChannelAdapter<DiscordChannelConfig> {
  constructor(config: DiscordChannelConfig) {
    super('discord', config);
  }

  /**
   * 发送 Discord 消息；遇到限流时按 retry_after 进行一次重试。
   */
  async send(message: OutboundMessage): Promise<void> {
    const token = this.config.token.trim();
    if (!token) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.discord',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=missing_token',
      });
      return;
    }

    const url = `${DISCORD_API_BASE}/channels/${message.chatId}/messages`;
    let result = await postJson({
      url,
      headers: {
        authorization: `Bot ${token}`,
      },
      body: {
        content: message.content,
      },
    });

    if (!result.ok && result.status === 429 && typeof result.body === 'object' && result.body !== null) {
      const retryAfter = Number((result.body as { retry_after?: unknown }).retry_after ?? 1);
      const waitMs = Number.isFinite(retryAfter) ? Math.max(200, retryAfter * 1000) : 1000;
      await new Promise((resolve) => {
        setTimeout(resolve, waitMs);
      });
      result = await postJson({
        url,
        headers: {
          authorization: `Bot ${token}`,
        },
        body: {
          content: message.content,
        },
      });
    }

    if (result.ok) {
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.discord',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=discord_rest',
      });
      return;
    }

    this.recordSentMessage(message);
    logWarn({
      module: 'channels.discord',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: `reason=delivery_failed status=${result.status}`,
    });
  }
}
