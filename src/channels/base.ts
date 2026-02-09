import { logInfo } from '../utils/logger.js';
import type { InboundMessage, OutboundMessage } from '../bus/index.js';
import type { ChannelConfig, ChannelInboundPayload, ChannelName } from './types.js';

/**
 * 通道适配器基础类：封装 allowFrom、标准化入站和记录出站。
 */
export class BaseChannelAdapter<TConfig extends ChannelConfig = ChannelConfig> {
  readonly name: ChannelName;
  protected readonly config: TConfig;
  private readonly sentMessages: OutboundMessage[] = [];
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
  async start(): Promise<void> {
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
    return this.config.allowFrom.includes(senderId);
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
}
