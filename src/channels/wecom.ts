import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { OutboundMessage } from '../bus/index.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, WecomChannelConfig } from './types.js';

const MESSAGE_TYPE_MARKERS: Record<string, string> = {
  image: '[image]',
  voice: '[voice]',
  file: '[file]',
  mixed: '[mixed content]',
};

/**
 * WeCom WebSocket frame 最小结构。
 */
export interface WecomFrameLike {
  body?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/**
 * WeCom SDK 客户端最小接口。
 */
export interface WecomClientLike {
  on?: (event: string, handler: (frame: unknown) => Promise<void> | void) => void;
  connectAsync?: () => Promise<void>;
  disconnect?: () => Promise<void>;
  replyWelcome?: (
    frame: unknown,
    payload: {
      msgtype: 'text';
      text: { content: string };
    },
  ) => Promise<void>;
  replyStream?: (frame: unknown, streamId: string, content: string, finish: boolean) => Promise<void>;
  downloadFile?: (
    fileUrl: string,
    aesKey: string,
  ) => Promise<
    | [Uint8Array | Buffer | string | null | undefined, string | null | undefined]
    | {
        data?: Uint8Array | Buffer | string | null | undefined;
        filename?: string | null | undefined;
      }
  >;
}

/**
 * WeCom 客户端工厂参数。
 */
export interface WecomClientFactoryOptions {
  botId: string;
  secret: string;
  reconnectIntervalMs: number;
  maxReconnectAttempts: number;
  heartbeatIntervalMs: number;
}

/**
 * WeCom 通道可注入依赖。
 */
export interface WecomChannelOptions {
  clientFactory?: (options: WecomClientFactoryOptions) => WecomClientLike;
  mediaDir?: string;
  generateReqId?: (prefix: string) => string;
}

function sanitizeFileName(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return 'file';
  }
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readNestedString(source: Record<string, unknown>, ...pathSegments: string[]): string {
  let current: unknown = source;
  for (const segment of pathSegments) {
    current = asRecord(current)[segment];
  }
  return typeof current === 'string' ? current : '';
}

/**
 * WeCom 通道运行时包装器。
 *
 * 设计说明：
 * 1. 对齐上游 WebSocket 事件模型与 reply-stream 回包语义。
 * 2. 通过可注入客户端工厂保持 TS 侧可测试、可替换，不把特定 SDK 硬编码进 agent 层。
 */
export class WecomChannel extends BaseChannelAdapter<WecomChannelConfig> {
  private readonly options: WecomChannelOptions;
  private client: WecomClientLike | null = null;
  private readonly processedMessageIds: string[] = [];
  private readonly chatFrames = new Map<string, unknown>();

  /**
   * 初始化 WeCom 通道。
   */
  constructor(config: WecomChannelConfig, options: WecomChannelOptions = {}) {
    super('wecom', config);
    this.options = options;
  }

  /**
   * 启动 WeCom 运行时。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);

    if (!this.config.botId || !this.config.secret) {
      logWarn({
        module: 'channels.wecom',
        action: 'config_missing',
        detail: 'botId_or_secret_empty',
      });
      return;
    }

    if (!this.options.clientFactory) {
      logWarn({
        module: 'channels.wecom',
        action: 'client_factory_missing',
        detail: 'transport=wecom_ws_runtime_wrapper',
      });
      return;
    }

    this.client = this.options.clientFactory({
      botId: this.config.botId,
      secret: this.config.secret,
      reconnectIntervalMs: 1000,
      maxReconnectAttempts: -1,
      heartbeatIntervalMs: 30_000,
    });

    this.client.on?.('connected', async (frame) => {
      await this.onConnected(frame);
    });
    this.client.on?.('authenticated', async (frame) => {
      await this.onAuthenticated(frame);
    });
    this.client.on?.('disconnected', async (frame) => {
      await this.onDisconnected(frame);
    });
    this.client.on?.('error', async (frame) => {
      await this.onError(frame);
    });
    this.client.on?.('message.text', async (frame) => {
      await this.processMessage(frame, 'text');
    });
    this.client.on?.('message.image', async (frame) => {
      await this.processMessage(frame, 'image');
    });
    this.client.on?.('message.voice', async (frame) => {
      await this.processMessage(frame, 'voice');
    });
    this.client.on?.('message.file', async (frame) => {
      await this.processMessage(frame, 'file');
    });
    this.client.on?.('message.mixed', async (frame) => {
      await this.processMessage(frame, 'mixed');
    });
    this.client.on?.('event.enter_chat', async (frame) => {
      await this.onEnterChat(frame);
    });

    if (this.client.connectAsync) {
      await this.client.connectAsync();
    }

    logInfo({
      module: 'channels.wecom',
      action: 'runtime_wrapper_started',
      detail: 'transport=wecom_ws_runtime_wrapper',
    });
  }

  /**
   * 停止 WeCom 运行时。
   */
  async stop(): Promise<void> {
    if (this.client?.disconnect) {
      await this.client.disconnect();
    }
    this.client = null;
    this.chatFrames.clear();
    await super.stop();
  }

  /**
   * 发送 WeCom 出站消息。
   */
  async send(message: OutboundMessage): Promise<void> {
    const content = message.content.trim();
    if (!content) {
      return;
    }

    if (!this.client?.replyStream) {
      logWarn({
        module: 'channels.wecom',
        action: 'send_not_ready',
        chatId: message.chatId,
        detail: 'client_or_reply_stream_missing',
      });
      return;
    }

    const frame = this.chatFrames.get(message.chatId);
    if (!frame) {
      logWarn({
        module: 'channels.wecom',
        action: 'send_missing_chat_frame',
        chatId: message.chatId,
      });
      return;
    }

    await this.client.replyStream(frame, this.generateReqId('stream'), content, true);
    this.recordSentMessage(message);
    logInfo({
      module: 'channels.wecom',
      action: 'send_message',
      chatId: message.chatId,
      detail: 'transport=wecom_reply_stream',
    });
  }

  /**
   * 处理连接建立事件。
   */
  private async onConnected(_frame: unknown): Promise<void> {
    logInfo({
      module: 'channels.wecom',
      action: 'ws_connected',
    });
  }

  /**
   * 处理鉴权成功事件。
   */
  private async onAuthenticated(_frame: unknown): Promise<void> {
    logInfo({
      module: 'channels.wecom',
      action: 'ws_authenticated',
    });
  }

  /**
   * 处理断线事件。
   */
  private async onDisconnected(frame: unknown): Promise<void> {
    const body = this.extractFrameBody(frame);
    logWarn({
      module: 'channels.wecom',
      action: 'ws_disconnected',
      detail: JSON.stringify(body).slice(0, 200),
    });
  }

  /**
   * 处理 SDK 错误事件。
   */
  private async onError(frame: unknown): Promise<void> {
    logError({
      module: 'channels.wecom',
      action: 'ws_error',
      detail: JSON.stringify(this.extractFrameBody(frame)).slice(0, 200),
    });
  }

  /**
   * 处理用户进入会话事件。
   */
  private async onEnterChat(frame: unknown): Promise<void> {
    if (!this.config.welcomeMessage.trim() || !this.client?.replyWelcome) {
      return;
    }

    try {
      await this.client.replyWelcome(frame, {
        msgtype: 'text',
        text: {
          content: this.config.welcomeMessage,
        },
      });
    } catch (error) {
      logError({
        module: 'channels.wecom',
        action: 'welcome_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  /**
   * 处理一条 WeCom 入站消息。
   */
  private async processMessage(frame: unknown, msgType: string): Promise<void> {
    try {
      const body = this.extractFrameBody(frame);
      const messageId = this.extractMessageId(body);
      if (!messageId || this.hasProcessedMessage(messageId)) {
        return;
      }
      this.rememberProcessedMessage(messageId);

      const from = asRecord(body.from);
      const senderId = typeof from.userid === 'string' && from.userid.trim().length > 0 ? from.userid : 'unknown';
      const chatType = typeof body.chattype === 'string' ? body.chattype : 'single';
      const chatId =
        typeof body.chatid === 'string' && body.chatid.trim().length > 0 ? body.chatid : senderId;
      const content = await this.buildContent(body, msgType);

      if (!content || !this.isAllowedSender(senderId)) {
        return;
      }

      this.chatFrames.set(chatId, frame);
      await this.publishInbound({
        senderId,
        chatId,
        content,
        metadata: {
          messageId,
          msgType,
          chatType,
        },
      });
    } catch (error) {
      logError({
        module: 'channels.wecom',
        action: 'process_message_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  /**
   * 构建统一文本内容。
   */
  private async buildContent(body: Record<string, unknown>, msgType: string): Promise<string> {
    const contentParts: string[] = [];

    if (msgType === 'text') {
      const text = readNestedString(body, 'text', 'content').trim();
      if (text) {
        contentParts.push(text);
      }
    } else if (msgType === 'image') {
      const url = readNestedString(body, 'image', 'url');
      const aesKey = readNestedString(body, 'image', 'aeskey');
      const filePath = await this.downloadAndSaveMedia(url, aesKey, 'image');
      if (filePath) {
        const filename = path.basename(filePath);
        contentParts.push(`[image: ${filename}]\n[Image: source: ${filePath}]`);
      } else {
        contentParts.push('[image: download failed]');
      }
    } else if (msgType === 'voice') {
      const voiceContent = readNestedString(body, 'voice', 'content').trim();
      contentParts.push(voiceContent ? `[voice] ${voiceContent}` : '[voice]');
    } else if (msgType === 'file') {
      const url = readNestedString(body, 'file', 'url');
      const aesKey = readNestedString(body, 'file', 'aeskey');
      const fileName = readNestedString(body, 'file', 'name') || 'unknown';
      const filePath = await this.downloadAndSaveMedia(url, aesKey, 'file', fileName);
      if (filePath) {
        contentParts.push(`[file: ${fileName}]\n[File: source: ${filePath}]`);
      } else {
        contentParts.push(`[file: ${fileName}: download failed]`);
      }
    } else if (msgType === 'mixed') {
      const items = asRecord(body.mixed).item;
      if (Array.isArray(items)) {
        for (const rawItem of items) {
          const item = asRecord(rawItem);
          const itemType = typeof item.type === 'string' ? item.type : '';
          if (itemType === 'text') {
            const text = readNestedString(item, 'text', 'content').trim();
            if (text) {
              contentParts.push(text);
            }
          } else if (itemType) {
            contentParts.push(MESSAGE_TYPE_MARKERS[itemType] ?? `[${itemType}]`);
          }
        }
      }
    } else {
      contentParts.push(MESSAGE_TYPE_MARKERS[msgType] ?? `[${msgType}]`);
    }

    return contentParts.join('\n').trim();
  }

  /**
   * 下载并保存媒体文件。
   */
  private async downloadAndSaveMedia(
    fileUrl: string,
    aesKey: string,
    mediaType: string,
    filename?: string,
  ): Promise<string | null> {
    if (!fileUrl || !aesKey || !this.client?.downloadFile) {
      return null;
    }

    try {
      const result = await this.client.downloadFile(fileUrl, aesKey);
      const data = Array.isArray(result) ? result[0] : result.data;
      const suggestedName = Array.isArray(result) ? result[1] : result.filename;
      if (!data) {
        return null;
      }

      const dir = path.join(this.options.mediaDir ?? this.getMediaRootDir(), 'wecom');
      await mkdir(dir, { recursive: true });

      const safeName = sanitizeFileName(filename ?? suggestedName ?? `${mediaType}_${Date.now()}`);
      const filePath = path.join(dir, safeName);
      const bytes =
        typeof data === 'string' ? Buffer.from(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      await writeFile(filePath, bytes);
      return filePath;
    } catch (error) {
      logWarn({
        module: 'channels.wecom',
        action: 'download_media_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `mediaType=${mediaType}`,
      });
      return null;
    }
  }

  /**
   * 解析 frame.body。
   */
  private extractFrameBody(frame: unknown): Record<string, unknown> {
    if (frame && typeof frame === 'object' && 'body' in frame) {
      return asRecord((frame as WecomFrameLike).body);
    }
    return asRecord(frame);
  }

  /**
   * 提取消息 ID。
   */
  private extractMessageId(body: Record<string, unknown>): string {
    if (typeof body.msgid === 'string' && body.msgid.trim().length > 0) {
      return body.msgid;
    }
    const chatId = typeof body.chatid === 'string' ? body.chatid : '';
    const senderTime = typeof body.sendertime === 'string' ? body.sendertime : `${body.sendertime ?? ''}`;
    return chatId || senderTime ? `${chatId}_${senderTime}` : '';
  }

  /**
   * 判断消息是否已处理。
   */
  private hasProcessedMessage(messageId: string): boolean {
    return this.processedMessageIds.includes(messageId);
  }

  /**
   * 记录已处理消息，避免重复投递。
   */
  private rememberProcessedMessage(messageId: string): void {
    this.processedMessageIds.push(messageId);
    if (this.processedMessageIds.length > 1000) {
      this.processedMessageIds.shift();
    }
  }

  /**
   * 生成流式回包请求 ID。
   */
  private generateReqId(prefix: string): string {
    if (this.options.generateReqId) {
      return this.options.generateReqId(prefix);
    }
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
  }
}
