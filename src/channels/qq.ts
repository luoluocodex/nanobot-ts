import { logInfo } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, QQChannelConfig } from './types.js';

/**
 * QQ 通道运行时包装器。
 *
 * 当前阶段先承接配置与消息路由，后续再补齐 botpy 协议语义。
 */
export class QQChannel extends BaseChannelAdapter<QQChannelConfig> {
  /**
   * 初始化 QQ 通道。
   */
  constructor(config: QQChannelConfig) {
    super('qq', config);
  }

  /**
   * 启动 QQ 运行时。
   *
   * 说明：该实现仅保留生命周期与日志，避免未完成协议接入时出现静默行为。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    logInfo({
      module: 'channels.qq',
      action: 'runtime_wrapper_started',
      detail: 'transport=placeholder',
    });
  }
}
