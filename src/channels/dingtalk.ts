import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, DingTalkChannelConfig } from './types.js';

interface DingTalkTokenCache {
  value: string;
  expiresAtMs: number;
}

interface DingTalkRichTextItem {
  type?: unknown;
  text?: unknown;
  downloadCode?: unknown;
  fileName?: unknown;
}

/**
 * DingTalk 通道实现：Stream Mode 入站 + OpenAPI 出站。
 */
export class DingTalkChannel extends BaseChannelAdapter<DingTalkChannelConfig> {
  private streamClient: { connect: () => Promise<void>; disconnect?: () => void; registerCallbackListener: (topic: string, callback: (message: unknown) => Promise<void>) => unknown } | null = null;
  private tokenCache: DingTalkTokenCache | null = null;

  constructor(config: DingTalkChannelConfig) {
    super('dingtalk', config);
  }

  /**
   * 启动 DingTalk Stream 连接。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    const clientId = this.config.clientId.trim();
    const clientSecret = this.config.clientSecret.trim();
    if (!clientId || !clientSecret) {
      logWarn({
        module: 'channels.dingtalk',
        action: 'runtime_not_started',
        detail: 'reason=missing_client_credentials',
      });
      await super.stop();
      return;
    }

    try {
      const sdk = await import('dingtalk-stream-sdk-nodejs');
      const DWClient = sdk.DWClient;
      const client = new DWClient({
        clientId,
        clientSecret,
      });

      client.registerCallbackListener('/v1.0/im/bot/messages/get', async (message: unknown) => {
        await this.handleStreamMessage(message);
      });
      await client.connect();
      this.streamClient = client;

      while (this.isRunning()) {
        await new Promise((resolve) => {
          setTimeout(resolve, 1000);
        });
      }
    } catch (error) {
      logWarn({
        module: 'channels.dingtalk',
        action: 'runtime_start_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  /**
   * 停止 DingTalk Stream 连接。
   */
  async stop(): Promise<void> {
    if (this.streamClient?.disconnect) {
      this.streamClient.disconnect();
    }
    this.streamClient = null;
    await super.stop();
  }

  /**
   * 发送 DingTalk 消息。
   */
  async send(message: OutboundMessage): Promise<void> {
    const token = await this.resolveAccessToken();
    if (!token) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.dingtalk',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=access_token_unavailable',
      });
      return;
    }

    const ok = await this.sendBatchMessage(token, message.chatId, 'sampleMarkdown', {
      text: message.content,
      title: 'Nanobot Reply',
    });

    this.recordSentMessage(message);
    if (ok) {
      logInfo({
        module: 'channels.dingtalk',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=dingtalk_openapi',
      });
      return;
    }

    logWarn({
      module: 'channels.dingtalk',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: 'reason=delivery_failed',
    });
  }

  /**
   * 处理 Stream SDK 回调事件。
   */
  private async handleStreamMessage(message: unknown): Promise<void> {
    if (!message || typeof message !== 'object') {
      return;
    }
    const payload = message as {
      data?: unknown;
      headers?: Record<string, unknown>;
    };

    const rawData = payload.data;
    let data: Record<string, unknown> | null = null;
    if (typeof rawData === 'string') {
      try {
        data = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        data = null;
      }
    } else if (rawData && typeof rawData === 'object') {
      data = rawData as Record<string, unknown>;
    }
    if (!data) {
      return;
    }

    const senderId = typeof data.senderStaffId === 'string' ? data.senderStaffId : typeof data.senderId === 'string' ? data.senderId : '';
    if (!senderId) {
      return;
    }
    if (!this.isAllowedSender(senderId)) {
      return;
    }

    let content = '';
    const text = data.text;
    if (text && typeof text === 'object' && typeof (text as Record<string, unknown>).content === 'string') {
      content = (text as Record<string, unknown>).content as string;
    }
    if (!content && typeof data.content === 'string') {
      content = data.content;
    }
    if (!content) {
      const extensions = data.extensions;
      if (extensions && typeof extensions === 'object') {
        const contentMeta = (extensions as Record<string, unknown>).content;
        if (contentMeta && typeof contentMeta === 'object') {
          const recognition = (contentMeta as Record<string, unknown>).recognition;
          if (typeof recognition === 'string') {
            content = recognition.trim();
          }
        }
      }
    }
    const messageType =
      typeof data.messageType === 'string'
        ? data.messageType
        : typeof data.message_type === 'string'
          ? data.message_type
          : '';
    const downloadedPaths: string[] = [];
    const senderForPath = senderId;

    if (messageType === 'picture' || messageType === 'image') {
      const imageContent = data.imageContent;
      const downloadCode =
        imageContent && typeof imageContent === 'object' && typeof (imageContent as Record<string, unknown>).downloadCode === 'string'
          ? ((imageContent as Record<string, unknown>).downloadCode as string)
          : typeof data.downloadCode === 'string'
            ? data.downloadCode
            : '';
      if (downloadCode) {
        const savedPath = await this.downloadDingtalkFile(downloadCode, 'image.jpg', senderForPath);
        if (savedPath) {
          downloadedPaths.push(savedPath);
          content = content || '[Image]';
        }
      }
    } else if (messageType === 'file') {
      const contentRecord = data.content && typeof data.content === 'object' ? (data.content as Record<string, unknown>) : null;
      const downloadCode =
        typeof contentRecord?.downloadCode === 'string'
          ? contentRecord.downloadCode
          : typeof data.downloadCode === 'string'
            ? data.downloadCode
            : '';
      const fileName =
        typeof contentRecord?.fileName === 'string'
          ? contentRecord.fileName
          : typeof data.fileName === 'string'
            ? data.fileName
            : 'file';
      if (downloadCode) {
        const savedPath = await this.downloadDingtalkFile(downloadCode, fileName, senderForPath);
        if (savedPath) {
          downloadedPaths.push(savedPath);
          content = content || '[File]';
        }
      }
    } else if (messageType === 'richText') {
      const richTextContent =
        data.richTextContent && typeof data.richTextContent === 'object'
          ? (data.richTextContent as Record<string, unknown>)
          : null;
      const richTextList = Array.isArray(richTextContent?.richTextList)
        ? (richTextContent.richTextList as DingTalkRichTextItem[])
        : Array.isArray(richTextContent?.rich_text_list)
          ? (richTextContent.rich_text_list as DingTalkRichTextItem[])
          : [];
      for (const item of richTextList) {
        if (item.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
          content = content ? `${content} ${item.text.trim()}` : item.text.trim();
          continue;
        }
        const downloadCode = typeof item.downloadCode === 'string' ? item.downloadCode : '';
        if (!downloadCode) {
          continue;
        }
        const fileName = typeof item.fileName === 'string' && item.fileName.trim() ? item.fileName : 'file';
        const savedPath = await this.downloadDingtalkFile(downloadCode, fileName, senderForPath);
        if (savedPath) {
          downloadedPaths.push(savedPath);
          content = content || '[File]';
        }
      }
    }

    if (downloadedPaths.length > 0) {
      const fileList = downloadedPaths.map((item) => `- ${item}`).join('\n');
      content = `${content}\n\nReceived files:\n${fileList}`.trim();
    }

    if (!content) {
      return;
    }

    const conversationType =
      typeof data.conversationType === 'string'
        ? data.conversationType
        : typeof data.conversation_type === 'string'
          ? data.conversation_type
          : '';
    const conversationId =
      typeof data.conversationId === 'string'
        ? data.conversationId
        : typeof data.conversation_id === 'string'
          ? data.conversation_id
          : '';
    const chatId = conversationType === '2' && conversationId ? `group:${conversationId}` : senderId;

    await this.publishInbound({
      senderId,
      chatId,
      content,
      metadata: {
        senderName: typeof data.senderNick === 'string' ? data.senderNick : '',
        messageId: payload.headers?.messageId,
        sessionWebhook: data.sessionWebhook,
        conversationType,
        conversationId,
        platform: 'dingtalk',
      },
    });
  }

  /**
   * 下载钉钉文件并保存到实例级媒体目录。
   */
  private async downloadDingtalkFile(downloadCode: string, filename: string, senderId: string): Promise<string | null> {
    const token = await this.resolveAccessToken();
    if (!token) {
      return null;
    }

    try {
      const exchangeResponse = await fetch('https://api.dingtalk.com/v1.0/robot/messageFiles/download', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-acs-dingtalk-access-token': token,
        },
        body: JSON.stringify({
          downloadCode,
          robotCode: this.config.clientId,
        }),
      });
      if (!exchangeResponse.ok) {
        return null;
      }

      const exchangePayload = (await exchangeResponse.json()) as {
        downloadUrl?: unknown;
      };
      if (typeof exchangePayload.downloadUrl !== 'string' || !exchangePayload.downloadUrl) {
        return null;
      }

      const fileResponse = await fetch(exchangePayload.downloadUrl, {
        method: 'GET',
        redirect: 'follow',
      });
      if (!fileResponse.ok) {
        return null;
      }

      const buffer = Buffer.from(await fileResponse.arrayBuffer());
      const targetDir = path.join(this.getMediaRootDir(), 'dingtalk', senderId);
      await mkdir(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, filename);
      await writeFile(targetPath, buffer);
      return targetPath;
    } catch {
      return null;
    }
  }

  /**
   * 发送 DingTalk 批量消息，兼容私聊与群聊两条 API 路由。
   */
  private async sendBatchMessage(
    token: string,
    chatId: string,
    msgKey: string,
    msgParam: Record<string, unknown>,
  ): Promise<boolean> {
    const headers = {
      'content-type': 'application/json',
      'x-acs-dingtalk-access-token': token,
    };
    const isGroup = chatId.startsWith('group:');
    const url = isGroup
      ? 'https://api.dingtalk.com/v1.0/robot/groupMessages/send'
      : 'https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend';
    const body = isGroup
      ? {
          robotCode: this.config.clientId,
          openConversationId: chatId.slice('group:'.length),
          msgKey,
          msgParam: JSON.stringify(msgParam),
        }
      : {
          robotCode: this.config.clientId,
          userIds: [chatId],
          msgKey,
          msgParam: JSON.stringify(msgParam),
        };

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      return false;
    }

    try {
      const payload = (await response.json()) as { errcode?: unknown };
      return payload.errcode === undefined || payload.errcode === 0;
    } catch {
      return true;
    }
  }

  /**
   * 获取 DingTalk Access Token。
   */
  private async resolveAccessToken(): Promise<string | null> {
    const now = Date.now();
    if (this.tokenCache && this.tokenCache.expiresAtMs - 10000 > now) {
      return this.tokenCache.value;
    }

    const clientId = this.config.clientId.trim();
    const clientSecret = this.config.clientSecret.trim();
    if (!clientId || !clientSecret) {
      return null;
    }

    const tokenUrl = `https://oapi.dingtalk.com/gettoken?appkey=${encodeURIComponent(clientId)}&appsecret=${encodeURIComponent(clientSecret)}`;
    const response = await fetch(tokenUrl, {
      method: 'GET',
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as {
      access_token?: unknown;
      expires_in?: unknown;
    };
    if (typeof payload.access_token !== 'string') {
      return null;
    }
    const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : 7200;
    this.tokenCache = {
      value: payload.access_token,
      expiresAtMs: now + expiresIn * 1000,
    };
    return this.tokenCache.value;
  }
}
