import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, QQChannelConfig } from './types.js';

interface QQAuthorLike {
  member_openid?: string;
  memberOpenid?: string;
  id?: string | number;
  user_openid?: string;
  userOpenid?: string;
}

interface QQMessageLike {
  id?: string;
  content?: string;
  group_openid?: string;
  groupOpenid?: string;
  author?: QQAuthorLike;
}

interface QQApiLike {
  post_group_message?: (options: Record<string, unknown>) => Promise<void>;
  post_c2c_message?: (options: Record<string, unknown>) => Promise<void>;
}

interface QQClientLike {
  api?: QQApiLike;
  close?: () => Promise<void> | void;
}

/**
 * QQ 通道运行时包装器。
 *
 * 说明：
 * 1. 当前仍不直接绑定 botpy SDK，但已补齐 group/c2c 路由、去重与消息序列号语义。
 * 2. 通过注入 `_client` 保持测试与未来真实 SDK 接线都可复用同一发送路径。
 */
export class QQChannel extends BaseChannelAdapter<QQChannelConfig> {
  private client: QQClientLike | null = null;
  private readonly processedIds: string[] = [];
  private msgSeq = 1;
  private readonly chatTypeCache = new Map<string, 'group' | 'c2c'>();

  /**
   * 初始化 QQ 通道。
   */
  constructor(config: QQChannelConfig) {
    super('qq', config);
  }

  /**
   * 启动 QQ 运行时。
   *
   * 说明：当前保留生命周期入口与日志，真实 botpy 连接后续继续对齐。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    logInfo({
      module: 'channels.qq',
      action: 'runtime_wrapper_started',
      detail: 'transport=qq_runtime_wrapper',
    });
  }

  /**
   * 停止 QQ 运行时。
   */
  async stop(): Promise<void> {
    if (this.client?.close) {
      await this.client.close();
    }
    this.client = null;
    await super.stop();
  }

  /**
   * 发送 QQ 消息。
   *
   * 语义对齐：
   * 1. group chat 走 `post_group_message`，私聊走 `post_c2c_message`。
   * 2. `msg_seq` 递增，避免 QQ API 将重复内容判重。
   */
  async send(message: OutboundMessage): Promise<void> {
    if (!this.client?.api) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.qq',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=client_not_initialized',
      });
      return;
    }

    const msgId = typeof message.metadata.message_id === 'string' ? message.metadata.message_id : undefined;
    this.msgSeq += 1;
    const chatType = this.chatTypeCache.get(message.chatId) ?? 'c2c';
    const useMarkdown = this.config.msgFormat === 'markdown';
    const payload: Record<string, unknown> = {
      msg_type: useMarkdown ? 2 : 0,
      msg_id: msgId,
      msg_seq: this.msgSeq,
    };
    if (useMarkdown) {
      payload.markdown = {
        content: message.content,
      };
    } else {
      payload.content = message.content;
    }

    if (chatType === 'group') {
      await this.client.api.post_group_message?.({
        group_openid: message.chatId,
        ...payload,
      });
    } else {
      await this.client.api.post_c2c_message?.({
        openid: message.chatId,
        ...payload,
      });
    }

    this.recordSentMessage(message);
    logInfo({
      module: 'channels.qq',
      action: 'send_message',
      chatId: message.chatId,
      detail: `transport=qq_api chatType=${chatType} msgSeq=${this.msgSeq}`,
    });
  }

  /**
   * 上游兼容入口：处理一条 QQ 入站消息。
   *
   * 为什么保留下划线命名：
   * 上游测试直接调用 `_on_message`，这里保留 `_onMessage` 便于 1:1 语义对照。
   */
  private async _onMessage(data: QQMessageLike, isGroup = false): Promise<void> {
    const messageId = typeof data.id === 'string' ? data.id : '';
    if (!messageId || this.hasProcessedId(messageId)) {
      return;
    }
    this.rememberProcessedId(messageId);

    const content = typeof data.content === 'string' ? data.content.trim() : '';
    if (!content) {
      return;
    }

    let chatId = '';
    let senderId = '';

    if (isGroup) {
      chatId =
        typeof data.group_openid === 'string'
          ? data.group_openid
          : typeof data.groupOpenid === 'string'
            ? data.groupOpenid
            : '';
      senderId =
        typeof data.author?.member_openid === 'string'
          ? data.author.member_openid
          : typeof data.author?.memberOpenid === 'string'
            ? data.author.memberOpenid
            : '';
      if (chatId) {
        this.chatTypeCache.set(chatId, 'group');
      }
    } else {
      chatId =
        typeof data.author?.id === 'string' || typeof data.author?.id === 'number'
          ? `${data.author.id}`
          : typeof data.author?.user_openid === 'string'
            ? data.author.user_openid
            : typeof data.author?.userOpenid === 'string'
              ? data.author.userOpenid
              : '';
      senderId = chatId;
      if (chatId) {
        this.chatTypeCache.set(chatId, 'c2c');
      }
    }

    if (!chatId || !senderId || !this.isAllowedSender(senderId)) {
      return;
    }

    await this.publishInbound({
      senderId,
      chatId,
      content,
      metadata: {
        messageId,
        chatType: isGroup ? 'group' : 'c2c',
      },
    });
  }

  /**
   * 记录已处理消息，避免 QQ WebSocket 重投导致重复入站。
   */
  private rememberProcessedId(messageId: string): void {
    this.processedIds.push(messageId);
    if (this.processedIds.length > 1000) {
      this.processedIds.shift();
    }
  }

  /**
   * 判断消息是否已处理。
   */
  private hasProcessedId(messageId: string): boolean {
    return this.processedIds.includes(messageId);
  }
}
