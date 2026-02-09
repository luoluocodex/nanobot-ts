import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson } from './http-client.js';
import type { FeishuChannelConfig } from './types.js';

interface TenantTokenCache {
  value: string;
  expiresAtMs: number;
}

/**
 * Feishu 通道实现：使用 app_id/app_secret 直连开放平台发送消息。
 */
export class FeishuChannel extends BaseChannelAdapter<FeishuChannelConfig> {
  private tokenCache: TenantTokenCache | null = null;

  constructor(config: FeishuChannelConfig) {
    super('feishu', config);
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
