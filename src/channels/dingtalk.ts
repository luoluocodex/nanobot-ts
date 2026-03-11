import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, DingTalkChannelConfig } from './types.js';

interface DingTalkTokenCache {
  value: string;
  expiresAtMs: number;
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

    const response = await fetch('https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-acs-dingtalk-access-token': token,
      },
      body: JSON.stringify({
        robotCode: this.config.clientId,
        userIds: [message.chatId],
        msgKey: 'sampleMarkdown',
        msgParam: JSON.stringify({
          text: message.content,
          title: 'Nanobot Reply',
        }),
      }),
    });

    this.recordSentMessage(message);
    if (response.ok) {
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
      detail: `reason=delivery_failed status=${response.status}`,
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
    if (!content) {
      return;
    }

    await this.publishInbound({
      senderId,
      chatId: senderId,
      content,
      metadata: {
        senderName: typeof data.senderNick === 'string' ? data.senderNick : '',
        messageId: payload.headers?.messageId,
        sessionWebhook: data.sessionWebhook,
      },
    });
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
