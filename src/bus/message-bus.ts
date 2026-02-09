import type { InboundMessage, OutboundMessage } from './types.js';

/**
 * 入站处理器签名。
 * 约定：处理器可以是同步函数，也可以返回 Promise。
 */
export type InboundHandler = (message: InboundMessage) => Promise<void> | void;

/**
 * 出站处理器签名。
 * 约定：处理器可以是同步函数，也可以返回 Promise。
 */
export type OutboundHandler = (message: OutboundMessage) => Promise<void> | void;

/**
 * 轻量消息总线：统一入站/出站事件发布与订阅。
 *
 * 设计意图：
 * 1. 解耦「通道适配层」与「Agent 编排层」，避免相互直接依赖。
 * 2. 通过订阅机制提供可扩展的事件插桩点（日志、审计、转发）。
 *
 * 行为特征：
 * 1. 同一类事件（inbound/outbound）按注册顺序串行执行。
 * 2. 处理器抛错会中断当前发布流程，调用方应在上层决定是否兜底。
 */
export class MessageBus {
  private readonly inboundHandlers = new Set<InboundHandler>();
  private readonly outboundHandlers = new Set<OutboundHandler>();

  /**
   * 订阅入站消息。
   *
   * @param handler 入站处理函数
   * @returns 取消订阅函数
   */
  onInbound(handler: InboundHandler): () => void {
    this.inboundHandlers.add(handler);
    return () => {
      this.inboundHandlers.delete(handler);
    };
  }

  /**
   * 订阅出站消息。
   *
   * @param handler 出站处理函数
   * @returns 取消订阅函数
   */
  onOutbound(handler: OutboundHandler): () => void {
    this.outboundHandlers.add(handler);
    return () => {
      this.outboundHandlers.delete(handler);
    };
  }

  /**
   * 发布入站消息，按注册顺序串行执行处理器。
   *
   * 说明：这里使用 for...of + await，刻意避免并发执行，
   * 目的是保证消息处理顺序与副作用顺序可预测。
   */
  async publishInbound(message: InboundMessage): Promise<void> {
    for (const handler of this.inboundHandlers) {
      await handler(message);
    }
  }

  /**
   * 发布出站消息，按注册顺序串行执行处理器。
   *
   * 说明：出站也采用串行策略，确保审核、风控、发送等步骤
   * 能按固定顺序执行，便于排查问题。
   */
  async publishOutbound(message: OutboundMessage): Promise<void> {
    for (const handler of this.outboundHandlers) {
      await handler(message);
    }
  }
}
