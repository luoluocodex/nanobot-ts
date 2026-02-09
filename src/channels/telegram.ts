import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson } from './http-client.js';
import type { TelegramChannelConfig } from './types.js';

/**
 * Telegram 通道实现：优先走官方 Bot HTTP API 发送消息。
 */
export class TelegramChannel extends BaseChannelAdapter<TelegramChannelConfig> {
  constructor(config: TelegramChannelConfig) {
    super('telegram', config);
  }

  /**
   * 发送 Telegram 消息；凭据缺失时回退为本地记录，避免中断链路。
   */
  async send(message: OutboundMessage): Promise<void> {
    const token = this.config.token.trim();
    if (!token) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.telegram',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=missing_token',
      });
      return;
    }

    const apiBase = 'https://api.telegram.org';
    const url = `${apiBase}/bot${token}/sendMessage`;
    const result = await postJson({
      url,
      body: {
        chat_id: message.chatId,
        text: message.content,
      },
    });

    const success =
      result.ok &&
      typeof result.body === 'object' &&
      result.body !== null &&
      'ok' in result.body &&
      (result.body as { ok?: unknown }).ok === true;

    if (success) {
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.telegram',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=telegram_http',
      });
      return;
    }

    this.recordSentMessage(message);
    logWarn({
      module: 'channels.telegram',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: `reason=delivery_failed status=${result.status}`,
    });
  }
}
