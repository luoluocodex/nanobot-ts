import { logInfo } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, MatrixChannelConfig } from './types.js';

/**
 * Matrix 通道运行时包装器。
 *
 * 说明：
 * 1. 先完成与上游 `nanobot/channels/matrix.py` 的文件级映射。
 * 2. 当前只承接配置与生命周期，协议细节后续按阻断项补齐。
 */
export class MatrixChannel extends BaseChannelAdapter<MatrixChannelConfig> {
  /**
   * 初始化 Matrix 通道。
   */
  constructor(config: MatrixChannelConfig) {
    super('matrix', config);
  }

  /**
   * 启动 Matrix 运行时占位实现。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    logInfo({
      module: 'channels.matrix',
      action: 'runtime_wrapper_started',
      detail: `homeserver=${this.config.homeserver} e2ee=${this.config.e2eeEnabled ? 'on' : 'off'}`,
    });
  }
}
