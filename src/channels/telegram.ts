import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson, withRequestDispatcher } from './http-client.js';
import { downloadMediaFile } from './media.js';
import { transcribeAudio } from './transcription.js';
import type { ChannelMediaItem, ChannelRuntimeContext, TelegramChannelConfig } from './types.js';

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

interface TelegramMessage {
  message_id: number;
  chat?: { id?: number | string; type?: string };
  from?: { id?: number | string; username?: string };
  message_thread_id?: number;
  text?: string;
  caption?: string;
  entities?: Array<{
    type?: string;
    offset?: number;
    length?: number;
    user?: { id?: number | string };
  }>;
  caption_entities?: Array<{
    type?: string;
    offset?: number;
    length?: number;
    user?: { id?: number | string };
  }>;
  reply_to_message?: {
    from?: { id?: number | string };
    from_user?: { id?: number | string };
  };
  photo?: Array<{ file_id: string; file_size?: number }>;
  voice?: { file_id: string; file_size?: number; mime_type?: string };
  audio?: { file_id: string; file_size?: number; mime_type?: string; file_name?: string };
  document?: { file_id: string; file_size?: number; file_name?: string; mime_type?: string };
}

/**
 * Telegram 通道实现：支持 HTTP 发送与长轮询入站。
 */
export class TelegramChannel extends BaseChannelAdapter<TelegramChannelConfig> {
  private updateOffset = 0;
  private botUserId: number | null = null;
  private botUsername: string | null = null;
  private readonly messageThreads = new Map<string, number>();

  constructor(config: TelegramChannelConfig) {
    super('telegram', config);
  }

  /**
   * 生成 Telegram 话题级 session key。
   *
   * 说明：
   * 1. 仅非私聊且存在 `message_thread_id` 时启用。
   * 2. 该 key 会通过 metadata 传给 manager，用于保持 forum topic 会话隔离。
   */
  static deriveTopicSessionKey(message: Pick<TelegramMessage, 'chat' | 'message_thread_id'> & { chat_id?: number | string }): string | null {
    const chatType = typeof message.chat?.type === 'string' ? message.chat.type : 'private';
    if (chatType === 'private' || typeof message.message_thread_id !== 'number') {
      return null;
    }
    const chatId = typeof message.chat?.id === 'number' || typeof message.chat?.id === 'string' ? `${message.chat.id}` : `${message.chat_id ?? ''}`;
    if (!chatId) {
      return null;
    }
    return `telegram:${chatId}:topic:${message.message_thread_id}`;
  }

  /**
   * 上游兼容别名：保留 `_derive_topic_session_key` 便于测试与语义映射。
   */
  static _deriveTopicSessionKey(message: Pick<TelegramMessage, 'chat' | 'message_thread_id'> & { chat_id?: number | string }): string | null {
    return TelegramChannel.deriveTopicSessionKey(message);
  }

  /**
   * Telegram allowFrom 兼容规则：
   * 1. 先走基类精确匹配（含 `*` 通配）。
   * 2. 对 `id|username` 复合 senderId 做受控拆分，仅允许 id/username 显式命中。
   */
  isAllowedSender(senderId: string): boolean {
    if (super.isAllowedSender(senderId)) {
      return true;
    }

    const parts = senderId.split('|');
    if (parts.length !== 2) {
      return false;
    }

    const [numericId, username] = parts;
    if (!numericId || !username || !/^\d+$/.test(numericId)) {
      return false;
    }

    return this.config.allowFrom.includes(numericId) || this.config.allowFrom.includes(username);
  }

  /**
   * 启动 Telegram 长轮询。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    const token = this.config.token.trim();
    if (!token) {
      logWarn({
        module: 'channels.telegram',
        action: 'runtime_not_started',
        detail: 'reason=missing_token',
      });
      await super.stop();
      return;
    }

    await this.ensureBotIdentity(token);

    while (this.isRunning()) {
      try {
        await this.pollOnce(token);
      } catch (error) {
        logWarn({
          module: 'channels.telegram',
          action: 'poll_failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
        await new Promise((resolve) => {
          setTimeout(resolve, 1000);
        });
      }
    }
  }

  /**
   * 发送 Telegram 消息；凭据缺失时回退为本地记录，避免中断链路。
   */
  async send(message: OutboundMessage): Promise<void> {
    const token = this.config.token.trim();
    if (!token) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.telegram',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=missing_token',
      });
      return;
    }

    const apiBase = 'https://api.telegram.org';
    const url = `${apiBase}/bot${token}/sendMessage`;
    const replyToMessageId = this.getNumericMetadata(message.metadata, ['messageId', 'message_id']);
    let messageThreadId = this.getNumericMetadata(message.metadata, ['messageThreadId', 'message_thread_id']);
    if (messageThreadId === null && replyToMessageId !== null) {
      messageThreadId = this.messageThreads.get(this.toMessageThreadCacheKey(message.chatId, replyToMessageId)) ?? null;
    }
    const body: Record<string, unknown> = {
      chat_id: message.chatId,
      text: message.content,
    };
    if (messageThreadId !== null) {
      body.message_thread_id = messageThreadId;
    }
    if (this.config.replyToMessage && replyToMessageId !== null) {
      body.reply_parameters = {
        message_id: replyToMessageId,
        allow_sending_without_reply: true,
      };
    }
    const result = await postJson({
      url,
      body,
      proxy: this.config.proxy,
    });

    const success =
      result.ok &&
      typeof result.body === 'object' &&
      result.body !== null &&
      'ok' in result.body &&
      (result.body as { ok?: unknown }).ok === true;

    if (success) {
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.telegram',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=telegram_http',
      });
      return;
    }

    this.recordSentMessage(message);
    logWarn({
      module: 'channels.telegram',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: `reason=delivery_failed status=${result.status}`,
    });
  }

  /**
   * 执行一次 Telegram getUpdates 轮询。
   */
  private async pollOnce(token: string): Promise<void> {
    const allowedUpdates = encodeURIComponent(JSON.stringify(['message']));
    const url = `https://api.telegram.org/bot${token}/getUpdates?timeout=20&offset=${this.updateOffset}&allowed_updates=${allowedUpdates}`;
    const response = await fetch(url, withRequestDispatcher({}, this.config.proxy));
    if (!response.ok) {
      logWarn({
        module: 'channels.telegram',
        action: 'get_updates_failed',
        detail: `status=${response.status}`,
      });
      return;
    }

    const payload = (await response.json()) as {
      ok?: unknown;
      result?: unknown;
    };

    if (payload.ok !== true || !Array.isArray(payload.result)) {
      return;
    }

    for (const item of payload.result) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const update = item as TelegramUpdate;
      if (typeof update.update_id === 'number' && update.update_id >= this.updateOffset) {
        this.updateOffset = update.update_id + 1;
      }
      if (!update.message) {
        continue;
      }
      await this.handleMessage(token, update.message);
    }
  }

  /**
   * 处理 Telegram 入站消息并写入 bus。
   */
  private async handleMessage(token: string, message: TelegramMessage): Promise<void> {
    const chatIdRaw = message.chat?.id;
    const senderIdRaw = message.from?.id;
    if ((typeof chatIdRaw !== 'number' && typeof chatIdRaw !== 'string') || (typeof senderIdRaw !== 'number' && typeof senderIdRaw !== 'string')) {
      return;
    }

    const senderBase = `${senderIdRaw}`;
    const username = typeof message.from?.username === 'string' ? message.from.username.trim() : '';
    const senderId = username ? `${senderBase}|${username}` : senderBase;
    const chatId = `${chatIdRaw}`;
    const chatType = typeof message.chat?.type === 'string' ? message.chat.type : 'private';
    this.rememberThreadContext(chatId, message);

    if (!this.isAllowedSender(senderId)) {
      logWarn({
        module: 'channels.telegram',
        action: 'reject_sender',
        chatId,
        detail: `senderId=${senderId}`,
      });
      return;
    }
    if (!(await this.isGroupMessageForBot(token, message, chatType))) {
      return;
    }

    const contentLines: string[] = [];
    if (typeof message.text === 'string' && message.text.trim().length > 0) {
      contentLines.push(message.text.trim());
    }
    if (typeof message.caption === 'string' && message.caption.trim().length > 0) {
      contentLines.push(message.caption.trim());
    }

    const media: ChannelMediaItem[] = [];

    if (Array.isArray(message.photo) && message.photo.length > 0) {
      const photo = message.photo[message.photo.length - 1];
      if (photo && typeof photo.file_id === 'string') {
        const mediaOptions: {
          token: string;
          fileId: string;
          media: ChannelMediaItem[];
          contentLines: string[];
          type: ChannelMediaItem['type'];
          fileHint: string;
          sizeBytes?: number;
        } = {
          token,
          fileId: photo.file_id,
          media,
          contentLines,
          type: 'image',
          fileHint: `photo_${photo.file_id}`,
        };
        if (typeof photo.file_size === 'number') {
          mediaOptions.sizeBytes = photo.file_size;
        }
        await this.appendTelegramMedia(mediaOptions);
      }
    }

    if (message.voice?.file_id) {
      const mediaOptions: {
        token: string;
        fileId: string;
        media: ChannelMediaItem[];
        contentLines: string[];
        type: ChannelMediaItem['type'];
        fileHint: string;
        sizeBytes?: number;
      } = {
        token,
        fileId: message.voice.file_id,
        media,
        contentLines,
        type: 'voice',
        fileHint: `voice_${message.voice.file_id}`,
      };
      if (typeof message.voice.file_size === 'number') {
        mediaOptions.sizeBytes = message.voice.file_size;
      }
      await this.appendTelegramMedia(mediaOptions);
    }

    if (message.audio?.file_id) {
      const mediaOptions: {
        token: string;
        fileId: string;
        media: ChannelMediaItem[];
        contentLines: string[];
        type: ChannelMediaItem['type'];
        fileHint: string;
        sizeBytes?: number;
      } = {
        token,
        fileId: message.audio.file_id,
        media,
        contentLines,
        type: 'audio',
        fileHint: message.audio.file_name ?? `audio_${message.audio.file_id}`,
      };
      if (typeof message.audio.file_size === 'number') {
        mediaOptions.sizeBytes = message.audio.file_size;
      }
      await this.appendTelegramMedia(mediaOptions);
    }

    if (message.document?.file_id) {
      const mediaOptions: {
        token: string;
        fileId: string;
        media: ChannelMediaItem[];
        contentLines: string[];
        type: ChannelMediaItem['type'];
        fileHint: string;
        sizeBytes?: number;
      } = {
        token,
        fileId: message.document.file_id,
        media,
        contentLines,
        type: 'attachment',
        fileHint: message.document.file_name ?? `file_${message.document.file_id}`,
      };
      if (typeof message.document.file_size === 'number') {
        mediaOptions.sizeBytes = message.document.file_size;
      }
      await this.appendTelegramMedia(mediaOptions);
    }

    const payload: {
      senderId: string;
      chatId: string;
      content: string;
      media?: ChannelMediaItem[];
      metadata: Record<string, unknown>;
    } = {
      senderId,
      chatId,
      content: contentLines.length > 0 ? contentLines.join('\n') : '[empty message]',
      metadata: {
        messageId: message.message_id,
        messageThreadId: typeof message.message_thread_id === 'number' ? message.message_thread_id : null,
        senderId: senderBase,
        username,
        chatType,
      },
    };
    const topicSessionKey = TelegramChannel.deriveTopicSessionKey(message);
    if (topicSessionKey) {
      payload.metadata.sessionKey = topicSessionKey;
    }
    if (media.length > 0) {
      payload.media = media;
    }

    await this.publishInbound(payload);
  }

  /**
   * 加载并缓存 bot 身份，供群聊 mention/reply 判定复用。
   */
  private async ensureBotIdentity(token: string): Promise<{ botUserId: number | null; botUsername: string | null }> {
    if (this.botUserId !== null || this.botUsername !== null) {
      return {
        botUserId: this.botUserId,
        botUsername: this.botUsername,
      };
    }

    const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, withRequestDispatcher({}, this.config.proxy));
    if (!response.ok) {
      return { botUserId: null, botUsername: null };
    }

    const payload = (await response.json()) as {
      ok?: unknown;
      result?: {
        id?: number;
        username?: string;
      };
    };
    if (payload.ok === true && payload.result) {
      this.botUserId = typeof payload.result.id === 'number' ? payload.result.id : null;
      this.botUsername = typeof payload.result.username === 'string' ? payload.result.username : null;
    }

    return {
      botUserId: this.botUserId,
      botUsername: this.botUsername,
    };
  }

  /**
   * 获取文件扩展名，优先复用原始文件名后缀。
   *
   * 说明：
   * 1. 上游会优先保留 `.tar.gz` 这类复合扩展名，便于后续工具和用户识别真实类型。
   * 2. MIME 只作为原始文件名缺失时的兜底。
   */
  private getExtension(type: ChannelMediaItem['type'], mimeType?: string, originalFilename?: string): string {
    if (typeof originalFilename === 'string') {
      const trimmed = originalFilename.trim();
      const dotIndex = trimmed.indexOf('.');
      if (dotIndex > 0 && dotIndex < trimmed.length - 1) {
        return trimmed.slice(dotIndex);
      }
    }

    if (typeof mimeType === 'string' && mimeType.includes('/')) {
      const subtype = mimeType.split('/')[1]?.trim().toLowerCase();
      if (subtype) {
        return `.${subtype === 'jpeg' ? 'jpg' : subtype}`;
      }
    }

    if (type === 'voice') {
      return '.ogg';
    }
    if (type === 'audio') {
      return '.mp3';
    }
    if (type === 'image') {
      return '.jpg';
    }
    return '';
  }

  /**
   * 上游兼容别名：保留 `_get_extension` 便于测试与迁移比对。
   */
  private _getExtension(type: ChannelMediaItem['type'], mimeType?: string, originalFilename?: string): string {
    return this.getExtension(type, mimeType, originalFilename);
  }

  /**
   * 判断实体数组中是否显式 @ 提及了当前 bot。
   */
  private hasMentionEntity(
    text: string,
    entities: TelegramMessage['entities'] | TelegramMessage['caption_entities'],
    botUsername: string,
    botUserId: number | null,
  ): boolean {
    const normalizedHandle = `@${botUsername}`.toLowerCase();

    for (const entity of entities ?? []) {
      if (!entity) {
        continue;
      }

      if (entity.type === 'text_mention') {
        if (botUserId !== null && `${entity.user?.id ?? ''}` === `${botUserId}`) {
          return true;
        }
        continue;
      }

      if (entity.type !== 'mention') {
        continue;
      }

      const offset = typeof entity.offset === 'number' ? entity.offset : -1;
      const length = typeof entity.length === 'number' ? entity.length : -1;
      if (offset < 0 || length <= 0) {
        continue;
      }

      if (text.slice(offset, offset + length).toLowerCase() === normalizedHandle) {
        return true;
      }
    }

    return text.toLowerCase().includes(normalizedHandle);
  }

  /**
   * 群聊仅在 `groupPolicy=open`、被 @ 提及或回复 bot 时放行。
   */
  private async isGroupMessageForBot(
    token: string,
    message: TelegramMessage,
    chatType: string,
  ): Promise<boolean> {
    if (chatType === 'private' || this.config.groupPolicy === 'open') {
      return true;
    }

    const { botUserId, botUsername } = await this.ensureBotIdentity(token);
    if (botUsername) {
      const text = typeof message.text === 'string' ? message.text : '';
      const caption = typeof message.caption === 'string' ? message.caption : '';
      if (this.hasMentionEntity(text, message.entities, botUsername, botUserId)) {
        return true;
      }
      if (this.hasMentionEntity(caption, message.caption_entities, botUsername, botUserId)) {
        return true;
      }
    }

    const replyUserId = message.reply_to_message?.from?.id ?? message.reply_to_message?.from_user?.id;
    return botUserId !== null && `${replyUserId ?? ''}` === `${botUserId}`;
  }

  /**
   * 记住消息与 topic 的映射，用于回复时回推到正确话题。
   */
  private rememberThreadContext(chatId: string, message: TelegramMessage): void {
    if (typeof message.message_thread_id !== 'number') {
      return;
    }
    this.messageThreads.set(this.toMessageThreadCacheKey(chatId, message.message_id), message.message_thread_id);
    if (this.messageThreads.size > 1000) {
      const oldestKey = this.messageThreads.keys().next().value;
      if (oldestKey) {
        this.messageThreads.delete(oldestKey);
      }
    }
  }

  /**
   * 生成消息 thread 缓存 key。
   */
  private toMessageThreadCacheKey(chatId: string, messageId: number): string {
    return `${chatId}:${messageId}`;
  }

  /**
   * 从 metadata 中读取 number 值，兼容 camelCase/snake_case 双写法。
   */
  private getNumericMetadata(metadata: Record<string, unknown>, keys: string[]): number | null {
    for (const key of keys) {
      const value = metadata[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
      if (typeof value === 'string' && /^\d+$/.test(value)) {
        return Number(value);
      }
    }
    return null;
  }

  /**
   * 下载 Telegram 附件并拼接到入站消息。
   */
  private async appendTelegramMedia(options: {
    token: string;
    fileId: string;
    media: ChannelMediaItem[];
    contentLines: string[];
    type: ChannelMediaItem['type'];
    fileHint: string;
    sizeBytes?: number;
  }): Promise<void> {
    if (typeof options.sizeBytes === 'number' && options.sizeBytes > 20 * 1024 * 1024) {
      const tooLargeItem: ChannelMediaItem = {
        type: 'attachment',
        name: options.fileHint,
      };
      tooLargeItem.sizeBytes = options.sizeBytes;
      options.media.push(tooLargeItem);
      options.contentLines.push(`[attachment: ${options.fileHint} - too large]`);
      return;
    }

    const filePath = await this.resolveTelegramFilePath(options.token, options.fileId);
    if (!filePath) {
      options.contentLines.push(`[${options.type}: download failed]`);
      return;
    }

    const fileUrl = `https://api.telegram.org/file/bot${options.token}/${filePath}`;
    const downloaded = await downloadMediaFile({
      url: fileUrl,
      channel: 'telegram',
      mediaRootDir: this.getMediaRootDir(),
      fileHint: options.fileHint,
      maxBytes: 20 * 1024 * 1024,
      proxy: this.config.proxy,
    });

    if (!downloaded.ok) {
      if (downloaded.reason === 'file_too_large') {
        const tooLargeItem: ChannelMediaItem = {
          type: 'attachment',
          name: options.fileHint,
        };
        if (typeof options.sizeBytes === 'number') {
          tooLargeItem.sizeBytes = options.sizeBytes;
        }
        options.media.push(tooLargeItem);
        options.contentLines.push(`[attachment: ${options.fileHint} - too large]`);
        return;
      }
      options.contentLines.push(`[${options.type}: download failed]`);
      return;
    }

    const mediaItem: ChannelMediaItem = {
      type: options.type,
      path: downloaded.path,
      name: options.fileHint,
      sizeBytes: downloaded.sizeBytes,
    };

    if ((options.type === 'voice' || options.type === 'audio') && this.getGroqApiKey()) {
      const transcription = await transcribeAudio({
        filePath: downloaded.path,
        apiKey: this.getGroqApiKey(),
      });
      if (transcription) {
        mediaItem.transcription = transcription;
        options.contentLines.push(`[transcription: ${transcription}]`);
      } else {
        options.contentLines.push(`[${options.type}: ${downloaded.path}]`);
      }
    } else {
      options.contentLines.push(`[${options.type}: ${downloaded.path}]`);
    }

    options.media.push(mediaItem);
  }

  /**
   * 调用 Telegram getFile 获取可下载路径。
   */
  private async resolveTelegramFilePath(token: string, fileId: string): Promise<string | null> {
    const url = `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`;
    const response = await fetch(url, withRequestDispatcher({}, this.config.proxy));
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as {
      ok?: unknown;
      result?: { file_path?: unknown };
    };
    if (payload.ok !== true || !payload.result || typeof payload.result.file_path !== 'string') {
      return null;
    }
    return payload.result.file_path;
  }
}
