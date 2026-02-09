import WebSocket from 'ws';

import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson } from './http-client.js';
import { downloadMediaFile } from './media.js';
import { transcribeAudio } from './transcription.js';
import type { ChannelMediaItem, ChannelRuntimeContext, DiscordChannelConfig } from './types.js';

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/**
 * Discord 通道实现：支持 Gateway 入站与 REST 出站。
 */
export class DiscordChannel extends BaseChannelAdapter<DiscordChannelConfig> {
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private sequence: number | null = null;

  constructor(config: DiscordChannelConfig) {
    super('discord', config);
  }

  /**
   * 启动 Discord Gateway 长连接。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    const token = this.config.token.trim();
    if (!token) {
      logWarn({
        module: 'channels.discord',
        action: 'runtime_not_started',
        detail: 'reason=missing_token',
      });
      await super.stop();
      return;
    }

    while (this.isRunning()) {
      try {
        await this.runGatewaySession(token);
      } catch (error) {
        logWarn({
          module: 'channels.discord',
          action: 'gateway_session_failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
      if (!this.isRunning()) {
        break;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 5000);
      });
    }
  }

  /**
   * 停止 Discord 运行时连接。
   */
  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.sequence = null;
    await super.stop();
  }

  /**
   * 发送 Discord 消息；遇到限流时按 retry_after 进行一次重试。
   */
  async send(message: OutboundMessage): Promise<void> {
    const token = this.config.token.trim();
    if (!token) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.discord',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=missing_token',
      });
      return;
    }

    const url = `${DISCORD_API_BASE}/channels/${message.chatId}/messages`;
    let result = await postJson({
      url,
      headers: {
        authorization: `Bot ${token}`,
      },
      body: {
        content: message.content,
      },
    });

    if (!result.ok && result.status === 429 && typeof result.body === 'object' && result.body !== null) {
      const retryAfter = Number((result.body as { retry_after?: unknown }).retry_after ?? 1);
      const waitMs = Number.isFinite(retryAfter) ? Math.max(200, retryAfter * 1000) : 1000;
      await new Promise((resolve) => {
        setTimeout(resolve, waitMs);
      });
      result = await postJson({
        url,
        headers: {
          authorization: `Bot ${token}`,
        },
        body: {
          content: message.content,
        },
      });
    }

    if (result.ok) {
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.discord',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=discord_rest',
      });
      return;
    }

    this.recordSentMessage(message);
    logWarn({
      module: 'channels.discord',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: `reason=delivery_failed status=${result.status}`,
    });
  }

  /**
   * 建立单次 Gateway 会话。
   */
  private async runGatewaySession(token: string): Promise<void> {
    const gatewayUrl = this.config.gatewayUrl || 'wss://gateway.discord.gg/?v=10&encoding=json';
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(gatewayUrl);
      this.ws = ws;

      const clearHeartbeat = (): void => {
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
      };

      ws.on('open', () => {
        logInfo({
          module: 'channels.discord',
          action: 'gateway_connected',
        });
      });

      ws.on('message', async (raw) => {
        const text = raw.toString();
        let payload: unknown;
        try {
          payload = JSON.parse(text) as unknown;
        } catch {
          return;
        }
        if (!payload || typeof payload !== 'object') {
          return;
        }
        const frame = payload as {
          op?: unknown;
          t?: unknown;
          s?: unknown;
          d?: unknown;
        };

        if (typeof frame.s === 'number') {
          this.sequence = frame.s;
        }

        if (frame.op === 10 && frame.d && typeof frame.d === 'object') {
          const hello = frame.d as { heartbeat_interval?: unknown };
          const intervalMs = typeof hello.heartbeat_interval === 'number' ? hello.heartbeat_interval : 45000;
          this.startHeartbeatLoop(intervalMs);
          ws.send(
            JSON.stringify({
              op: 2,
              d: {
                token,
                intents: this.config.intents,
                properties: {
                  os: 'linux',
                  browser: 'nanobot-ts',
                  device: 'nanobot-ts',
                },
              },
            }),
          );
          return;
        }

        if (frame.op === 7 || frame.op === 9) {
          ws.close();
          return;
        }

        if (frame.op === 0 && frame.t === 'MESSAGE_CREATE' && frame.d && typeof frame.d === 'object') {
          await this.handleInboundMessage(frame.d as Record<string, unknown>);
        }
      });

      ws.on('close', () => {
        clearHeartbeat();
        this.ws = null;
        resolve();
      });

      ws.on('error', (error) => {
        clearHeartbeat();
        this.ws = null;
        reject(error);
      });
    });
  }

  /**
   * 启动心跳循环。
   */
  private startHeartbeatLoop(intervalMs: number): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      this.ws.send(
        JSON.stringify({
          op: 1,
          d: this.sequence,
        }),
      );
    }, intervalMs);
  }

  /**
   * 处理 Discord MESSAGE_CREATE 事件。
   */
  private async handleInboundMessage(payload: Record<string, unknown>): Promise<void> {
    const author = payload.author;
    const authorRecord = author && typeof author === 'object' ? (author as Record<string, unknown>) : null;
    if (!authorRecord) {
      return;
    }
    if (authorRecord.bot === true) {
      return;
    }

    const senderIdValue = authorRecord.id;
    const chatIdValue = payload.channel_id;
    if ((typeof senderIdValue !== 'string' && typeof senderIdValue !== 'number') || (typeof chatIdValue !== 'string' && typeof chatIdValue !== 'number')) {
      return;
    }

    const senderId = `${senderIdValue}`;
    const chatId = `${chatIdValue}`;
    if (!this.isAllowedSender(senderId)) {
      return;
    }

    const contentLines: string[] = [];
    if (typeof payload.content === 'string' && payload.content.trim().length > 0) {
      contentLines.push(payload.content.trim());
    }

    const media: ChannelMediaItem[] = [];
    if (Array.isArray(payload.attachments)) {
      for (const attachment of payload.attachments) {
        if (!attachment || typeof attachment !== 'object') {
          continue;
        }
        await this.appendAttachment(attachment as Record<string, unknown>, contentLines, media);
      }
    }

    const metadata: Record<string, unknown> = {
      messageId: typeof payload.id === 'string' ? payload.id : undefined,
      guildId: typeof payload.guild_id === 'string' ? payload.guild_id : undefined,
    };
    const referenced = payload.referenced_message;
    if (referenced && typeof referenced === 'object') {
      const refId = (referenced as Record<string, unknown>).id;
      if (typeof refId === 'string') {
        metadata.replyTo = refId;
      }
    }

    const inboundPayload: {
      senderId: string;
      chatId: string;
      content: string;
      media?: ChannelMediaItem[];
      metadata: Record<string, unknown>;
    } = {
      senderId,
      chatId,
      content: contentLines.length > 0 ? contentLines.join('\n') : '[empty message]',
      metadata,
    };
    if (media.length > 0) {
      inboundPayload.media = media;
    }

    await this.publishInbound(inboundPayload);
  }

  /**
   * 下载 Discord 附件并追加到媒体链路。
   */
  private async appendAttachment(
    attachment: Record<string, unknown>,
    contentLines: string[],
    media: ChannelMediaItem[],
  ): Promise<void> {
    const url = typeof attachment.url === 'string' ? attachment.url : '';
    if (!url) {
      return;
    }
    const filename = typeof attachment.filename === 'string' ? attachment.filename : 'attachment';
    const sizeBytes = typeof attachment.size === 'number' ? attachment.size : undefined;
    if (typeof sizeBytes === 'number' && sizeBytes > MAX_ATTACHMENT_BYTES) {
      const tooLargeItem: ChannelMediaItem = {
        type: 'attachment',
        name: filename,
      };
      tooLargeItem.sizeBytes = sizeBytes;
      media.push(tooLargeItem);
      contentLines.push(`[attachment: ${filename} - too large]`);
      return;
    }

    const downloaded = await downloadMediaFile({
      url,
      channel: 'discord',
      mediaRootDir: this.getMediaRootDir(),
      fileHint: filename,
      maxBytes: MAX_ATTACHMENT_BYTES,
    });

    if (!downloaded.ok) {
      if (downloaded.reason === 'file_too_large') {
        const tooLargeItem: ChannelMediaItem = {
          type: 'attachment',
          name: filename,
        };
        if (typeof sizeBytes === 'number') {
          tooLargeItem.sizeBytes = sizeBytes;
        }
        media.push(tooLargeItem);
        contentLines.push(`[attachment: ${filename} - too large]`);
        return;
      }
      contentLines.push(`[attachment: ${filename} - download failed]`);
      return;
    }

    const contentType = typeof attachment.content_type === 'string' ? attachment.content_type : downloaded.contentType;
    const mediaType: ChannelMediaItem['type'] =
      contentType.includes('image') ? 'image' : contentType.includes('audio') ? 'audio' : 'attachment';

    const item: ChannelMediaItem = {
      type: mediaType,
      path: downloaded.path,
      name: filename,
      sizeBytes: downloaded.sizeBytes,
    };

    if (mediaType === 'audio' && this.getGroqApiKey()) {
      const transcription = await transcribeAudio({
        filePath: downloaded.path,
        apiKey: this.getGroqApiKey(),
      });
      if (transcription) {
        item.transcription = transcription;
        contentLines.push(`[transcription: ${transcription}]`);
      } else {
        contentLines.push(`[${mediaType}: ${downloaded.path}]`);
      }
    } else {
      contentLines.push(`[${mediaType}: ${downloaded.path}]`);
    }

    media.push(item);
  }
}
