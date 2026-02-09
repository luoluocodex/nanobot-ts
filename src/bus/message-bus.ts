import type { InboundMessage, OutboundMessage } from './types.js';

export type InboundHandler = (message: InboundMessage) => Promise<void> | void;
export type OutboundHandler = (message: OutboundMessage) => Promise<void> | void;

/**
 * 轻量消息总线：统一入站/出站事件发布与订阅。
 */
export class MessageBus {
  private readonly inboundHandlers = new Set<InboundHandler>();
  private readonly outboundHandlers = new Set<OutboundHandler>();

  /**
   * 订阅入站消息。
   */
  onInbound(handler: InboundHandler): () => void {
    this.inboundHandlers.add(handler);
    return () => {
      this.inboundHandlers.delete(handler);
    };
  }

  /**
   * 订阅出站消息。
   */
  onOutbound(handler: OutboundHandler): () => void {
    this.outboundHandlers.add(handler);
    return () => {
      this.outboundHandlers.delete(handler);
    };
  }

  /**
   * 发布入站消息，按注册顺序串行执行处理器。
   */
  async publishInbound(message: InboundMessage): Promise<void> {
    for (const handler of this.inboundHandlers) {
      await handler(message);
    }
  }

  /**
   * 发布出站消息，按注册顺序串行执行处理器。
   */
  async publishOutbound(message: OutboundMessage): Promise<void> {
    for (const handler of this.outboundHandlers) {
      await handler(message);
    }
  }
}
