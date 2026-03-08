import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson } from './http-client.js';
import { downloadMediaFile } from './media.js';
import { transcribeAudio } from './transcription.js';
import type { ChannelMediaItem, ChannelRuntimeContext, TelegramChannelConfig } from './types.js';

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

interface TelegramMessage {
  message_id: number;
  chat?: { id?: number | string };
  from?: { id?: number | string; username?: string };
  text?: string;
  caption?: string;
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

  constructor(config: TelegramChannelConfig) {
    super('telegram', config);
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
    const result = await postJson({
      url,
      body: {
        chat_id: message.chatId,
        text: message.content,
      },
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
    const response = await fetch(url);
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

    if (!this.isAllowedSender(senderId)) {
      logWarn({
        module: 'channels.telegram',
        action: 'reject_sender',
        chatId,
        detail: `senderId=${senderId}`,
      });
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
        senderId: senderBase,
        username,
      },
    };
    if (media.length > 0) {
      payload.media = media;
    }

    await this.publishInbound(payload);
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
    const response = await fetch(url);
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
