import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson } from './http-client.js';
import type { ChannelMediaItem, ChannelRuntimeContext, FeishuChannelConfig } from './types.js';

interface TenantTokenCache {
  value: string;
  expiresAtMs: number;
}

/**
 * Feishu 通道实现：OpenAPI 出站 + 长连接入站。
 */
export class FeishuChannel extends BaseChannelAdapter<FeishuChannelConfig> {
  private tokenCache: TenantTokenCache | null = null;
  private wsClient: any = null;

  constructor(config: FeishuChannelConfig) {
    super('feishu', config);
  }

  /**
   * 启动 Feishu 长连接入站。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);

    const appId = this.config.appId.trim();
    const appSecret = this.config.appSecret.trim();
    if (!appId || !appSecret) {
      logWarn({
        module: 'channels.feishu',
        action: 'runtime_not_started',
        detail: 'reason=missing_app_credentials',
      });
      await super.stop();
      return;
    }

    try {
      const lark = await import('@larksuiteoapi/node-sdk');
      const dispatcherParams: {
        encryptKey?: string;
        verificationToken?: string;
      } = {};
      if (this.config.encryptKey) {
        dispatcherParams.encryptKey = this.config.encryptKey;
      }
      if (this.config.verificationToken) {
        dispatcherParams.verificationToken = this.config.verificationToken;
      }
      const dispatcher = new lark.EventDispatcher(dispatcherParams);
      dispatcher.register({
        'im.message.receive_v1': async (event: unknown) => {
          await this.handleInboundEvent(event);
        },
      });

      const client = new lark.WSClient({
        appId,
        appSecret,
        autoReconnect: true,
        loggerLevel: lark.LoggerLevel.info,
      });
      this.wsClient = client;
      await client.start({
        eventDispatcher: dispatcher,
      });

      while (this.isRunning()) {
        await new Promise((resolve) => {
          setTimeout(resolve, 1000);
        });
      }
    } catch (error) {
      logWarn({
        module: 'channels.feishu',
        action: 'runtime_start_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  /**
   * 停止 Feishu 长连接。
   */
  async stop(): Promise<void> {
    if (this.wsClient) {
      this.wsClient.close({ force: true });
      this.wsClient = null;
    }
    await super.stop();
  }

  /**
   * 发送 Feishu 消息；优先直连 API，失败时回退本地记录。
   */
  async send(message: OutboundMessage): Promise<void> {
    const appId = this.config.appId.trim();
    const appSecret = this.config.appSecret.trim();
    if (!appId || !appSecret) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.feishu',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=missing_app_credentials',
      });
      return;
    }

    const tenantToken = await this.resolveTenantToken(appId, appSecret);
    if (!tenantToken) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.feishu',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=tenant_token_unavailable',
      });
      return;
    }

    const receiveIdType = message.chatId.startsWith('oc_') ? 'chat_id' : 'open_id';
    const result = await postJson({
      url: `https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
      headers: {
        authorization: `Bearer ${tenantToken}`,
      },
      body: {
        receive_id: message.chatId,
        msg_type: 'text',
        content: JSON.stringify({ text: message.content }),
      },
    });

    const code =
      typeof result.body === 'object' && result.body !== null
        ? Number((result.body as { code?: unknown }).code ?? -1)
        : -1;
    if (result.ok && code === 0) {
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.feishu',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=feishu_openapi',
      });
      return;
    }

    this.recordSentMessage(message);
    logWarn({
      module: 'channels.feishu',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: `reason=delivery_failed status=${result.status} code=${code}`,
    });
  }

  /**
   * 处理长连接接收到的 im.message.receive_v1 事件。
   */
  private async handleInboundEvent(event: unknown): Promise<void> {
    if (!event || typeof event !== 'object') {
      return;
    }
    const payload = event as {
      sender?: { sender_id?: { open_id?: string; user_id?: string }; sender_type?: string };
      message?: {
        message_id?: string;
        chat_id?: string;
        chat_type?: string;
        message_type?: string;
        content?: string;
      };
    };
    const sender = payload.sender;
    const message = payload.message;
    if (!sender || !message) {
      return;
    }
    if (sender.sender_type === 'bot') {
      return;
    }

    const senderId = sender.sender_id?.open_id || sender.sender_id?.user_id || '';
    if (!senderId || !message.chat_id) {
      return;
    }

    const chatType = message.chat_type || '';
    const chatId = chatType === 'group' ? message.chat_id : senderId;

    if (!this.isAllowedSender(senderId)) {
      return;
    }

    let content = '';
    if (message.message_type === 'text' && typeof message.content === 'string') {
      try {
        const parsed = JSON.parse(message.content) as { text?: unknown };
        content = typeof parsed.text === 'string' ? parsed.text : '';
      } catch {
        content = '';
      }
    }

    if (!content) {
      const messageType = message.message_type || 'unknown';
      content = `[${messageType}]`;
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
      content,
      metadata: {
        messageId: message.message_id ?? '',
        chatType,
        msgType: message.message_type ?? 'unknown',
      },
    };

    await this.publishInbound(inboundPayload);
  }

  /**
   * 获取租户访问令牌，带内存缓存减少重复请求。
   */
  private async resolveTenantToken(appId: string, appSecret: string): Promise<string | null> {
    const now = Date.now();
    if (this.tokenCache && this.tokenCache.expiresAtMs - 10000 > now) {
      return this.tokenCache.value;
    }

    const tokenResponse = await postJson({
      url: 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
      body: {
        app_id: appId,
        app_secret: appSecret,
      },
    });

    if (!tokenResponse.ok || typeof tokenResponse.body !== 'object' || tokenResponse.body === null) {
      return null;
    }

    const payload = tokenResponse.body as {
      code?: unknown;
      tenant_access_token?: unknown;
      expire?: unknown;
    };

    if (Number(payload.code ?? -1) !== 0 || typeof payload.tenant_access_token !== 'string') {
      return null;
    }

    const expiresSec = Number(payload.expire ?? 3600);
    this.tokenCache = {
      value: payload.tenant_access_token,
      expiresAtMs: now + (Number.isFinite(expiresSec) ? expiresSec * 1000 : 3600 * 1000),
    };
    return this.tokenCache.value;
  }
}
