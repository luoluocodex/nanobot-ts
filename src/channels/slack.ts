import { logInfo } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, SlackChannelConfig } from './types.js';

/**
 * Slack 通道运行时包装器。
 *
 * 当前阶段仅完成 1:1 文件映射与配置承接，发送行为沿用基类默认逻辑。
 */
export class SlackChannel extends BaseChannelAdapter<SlackChannelConfig> {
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
}
