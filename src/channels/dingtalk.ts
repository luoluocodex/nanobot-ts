import type { OutboundMessage } from '../bus/index.js';
import { logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { DingTalkChannelConfig } from './types.js';

/**
 * DingTalk 通道实现。
 */
export class DingTalkChannel extends BaseChannelAdapter<DingTalkChannelConfig> {
  constructor(config: DingTalkChannelConfig) {
    super('dingtalk', config);
  }

  /**
   * 当前仅保留标准发送入口；凭据模型补齐后切换为直连发送。
   */
  async send(message: OutboundMessage): Promise<void> {
    this.recordSentMessage(message);
    logWarn({
      module: 'channels.dingtalk',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: 'reason=runtime_transport_not_ready',
    });
  }
}
