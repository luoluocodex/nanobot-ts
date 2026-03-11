import type { OutboundMessage } from '../bus/index.js';
import { logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, WecomChannelConfig } from './types.js';

/**
 * WeCom 通道占位实现。
 *
 * 现状说明：
 * 1. 上游新增了基于 `wecom_aibot_sdk` 的 WebSocket 长连接版本。
 * 2. TS 侧尚未完成等价 SDK 选型与协议接线，因此先保留同名入口与配置契约。
 * 3. 当用户启用该通道时，运行时会明确输出未完成告警，而不是静默忽略。
 */
export class WecomChannel extends BaseChannelAdapter<WecomChannelConfig> {
  /**
   * 初始化 WeCom 通道。
   */
  constructor(config: WecomChannelConfig) {
    super('wecom', config);
  }

  /**
   * 启动 WeCom 运行时。
   *
   * 为什么仍然调用 `super.start()`：
   * 这样可以保留统一的状态观测与配置诊断能力，便于后续真实实现无缝替换。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    logWarn({
      module: 'channels.wecom',
      action: 'runtime_not_implemented',
      detail: 'sdk=missing parity=blocked',
    });
  }

  /**
   * 发送 WeCom 出站消息。
   *
   * 当前阶段仅记录并提示未实现，避免用户误以为消息已经真正发出。
   */
  async send(message: OutboundMessage): Promise<void> {
    this.recordSentMessage(message);
    logWarn({
      module: 'channels.wecom',
      action: 'send_not_implemented',
      chatId: message.chatId,
      detail: 'sdk=missing parity=blocked',
    });
  }
}
