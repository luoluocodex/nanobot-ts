import { logInfo, logWarn } from '../utils/logger.js';
import type { InboundMessage, OutboundMessage } from '../bus/index.js';
import type { ChannelConfig, ChannelInboundPayload, ChannelName, ChannelRuntimeContext } from './types.js';

/**
 * 通道适配器基础类：封装 allowFrom、标准化入站和记录出站。
 */
export class BaseChannelAdapter<TConfig extends ChannelConfig = ChannelConfig> {
  readonly name: ChannelName;
  protected readonly config: TConfig;
  private readonly sentMessages: OutboundMessage[] = [];
  protected runtimeContext: ChannelRuntimeContext | null = null;
  private running = false;

  /**
   * 创建通道适配器。
   */
  constructor(name: ChannelName, config: TConfig) {
    this.name = name;
    this.config = config;
  }

  /**
   * 通道是否启用。
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * 启动通道运行态。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    if (runtimeContext) {
      this.runtimeContext = runtimeContext;
    }
    this.running = true;
    logInfo({
      module: `channels.${this.name}`,
      action: 'runtime_started',
    });
  }

  /**
   * 停止通道运行态。
   */
  async stop(): Promise<void> {
    this.running = false;
    this.runtimeContext = null;
    logInfo({
      module: `channels.${this.name}`,
      action: 'runtime_stopped',
    });
  }

  /**
   * 通道是否处于运行态。
   */
  isRunning(): boolean {
    return this.running;
  }

  /**
   * 是否允许给定 senderId 入站。
   */
  isAllowedSender(senderId: string): boolean {
    if (this.config.allowFrom.length === 0) {
      return true;
    }
    if (this.config.allowFrom.includes(senderId)) {
      return true;
    }
    if (senderId.includes('|')) {
      return senderId
        .split('|')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
        .some((item) => this.config.allowFrom.includes(item));
    }
    return false;
  }

  /**
   * 标准化入站消息。
   */
  toInbound(payload: ChannelInboundPayload): InboundMessage {
    const inbound: InboundMessage = {
      channel: this.name,
      senderId: payload.senderId,
      chatId: payload.chatId,
      content: payload.content,
      timestamp: new Date().toISOString(),
      metadata: payload.metadata ?? {},
    };
    if (payload.media && payload.media.length > 0) {
      inbound.media = payload.media;
    }
    return inbound;
  }

  /**
   * 发送出站消息（Phase 4 使用内存记录作为默认发送实现）。
   */
  async send(message: OutboundMessage): Promise<void> {
    this.recordSentMessage(message);
    logInfo({
      module: `channels.${this.name}`,
      action: 'send_message',
      chatId: message.chatId,
      detail: `content_length=${message.content.length}`,
    });
  }

  /**
   * 获取已发送消息（用于测试与诊断）。
   */
  getSentMessages(): OutboundMessage[] {
    return [...this.sentMessages];
  }

  /**
   * 获取通道 allowFrom 大小。
   */
  getAllowFromCount(): number {
    return this.config.allowFrom.length;
  }

  /**
   * 记录出站消息（用于测试、诊断与 fallback 行为）。
   */
  protected recordSentMessage(message: OutboundMessage): void {
    this.sentMessages.push(message);
  }

  /**
   * 发布入站 payload 到统一总线。
   */
  protected async publishInbound(payload: ChannelInboundPayload): Promise<void> {
    if (!this.runtimeContext) {
      logWarn({
        module: `channels.${this.name}`,
        action: 'inbound_drop_no_runtime_context',
      });
      return;
    }
    await this.runtimeContext.publishInbound(this.toInbound(payload));
  }

  /**
   * 获取媒体目录根路径。
   */
  protected getMediaRootDir(): string {
    return this.runtimeContext?.mediaRootDir ?? '~/.nanobot/media';
  }

  /**
   * 获取语音转写 API Key（若存在）。
   */
  protected getGroqApiKey(): string {
    return this.runtimeContext?.groqApiKey ?? '';
  }
}
