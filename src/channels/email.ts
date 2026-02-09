import type { OutboundMessage } from '../bus/index.js';
import { logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { EmailChannelConfig } from './types.js';

/**
 * Email 通道实现。
 */
export class EmailChannel extends BaseChannelAdapter<EmailChannelConfig> {
  constructor(config: EmailChannelConfig) {
    super('email', config);
  }

  /**
   * 当前仅保留标准发送入口；SMTP/IMAP 直连将在后续补齐。
   */
  async send(message: OutboundMessage): Promise<void> {
    this.recordSentMessage(message);
    logWarn({
      module: 'channels.email',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: 'reason=runtime_transport_not_ready',
    });
  }
}
