import { logInfo } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, MochatChannelConfig } from './types.js';

/**
 * Mochat 通道运行时包装器。
 *
 * 该文件用于对齐上游 `nanobot/channels/mochat.py` 的文件级映射。
 */
export class MochatChannel extends BaseChannelAdapter<MochatChannelConfig> {
  /**
   * 初始化 Mochat 通道。
   */
  constructor(config: MochatChannelConfig) {
    super('mochat', config);
  }

  /**
   * 启动 Mochat 运行时。
   *
   * 当前仅记录基础配置，后续版本再接入 socket/watch/panel 语义。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    logInfo({
      module: 'channels.mochat',
      action: 'runtime_wrapper_started',
      detail: `baseUrl=${this.config.baseUrl}`,
    });
  }
}
