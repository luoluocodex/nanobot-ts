import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import { postJson } from './http-client.js';
import type { ChannelMediaItem, ChannelRuntimeContext, FeishuChannelConfig } from './types.js';

interface TenantTokenCache {
  value: string;
  expiresAtMs: number;
}

type FeishuPostElement = Record<string, unknown>;
type FeishuCardElement = Record<string, unknown>;
type FeishuMention = {
  id?: {
    open_id?: string;
    user_id?: string;
  };
};

/**
 * 提取 Feishu 富文本 post 消息中的文本和图片 key。
 *
 * 兼容形态：
 * 1. `{"title":"...","content":[...]}`
 * 2. `{"zh_cn":{"title":"...","content":[...]}}`
 * 3. `{"post":{"zh_cn":{"title":"...","content":[...]}}}`
 */
export function _extractPostContent(contentJson: unknown): { text: string; imageKeys: string[] } {
  const parseBlock = (block: unknown): { text: string; imageKeys: string[] } => {
    if (!block || typeof block !== 'object' || !Array.isArray((block as { content?: unknown }).content)) {
      return { text: '', imageKeys: [] };
    }

    const parts: string[] = [];
    const imageKeys: string[] = [];
    const record = block as { title?: unknown; content: unknown[] };
    if (typeof record.title === 'string' && record.title.trim()) {
      parts.push(record.title.trim());
    }

    for (const row of record.content) {
      if (!Array.isArray(row)) {
        continue;
      }
      for (const element of row) {
        if (!element || typeof element !== 'object') {
          continue;
        }
        const tag = (element as FeishuPostElement).tag;
        if ((tag === 'text' || tag === 'a') && typeof (element as FeishuPostElement).text === 'string') {
          parts.push(((element as FeishuPostElement).text as string).trim());
        } else if (tag === 'at') {
          const userName = typeof (element as FeishuPostElement).user_name === 'string' ? (element as FeishuPostElement).user_name : 'user';
          parts.push(`@${userName}`);
        } else if (tag === 'img' && typeof (element as FeishuPostElement).image_key === 'string') {
          imageKeys.push((element as FeishuPostElement).image_key as string);
        }
      }
    }

    return {
      text: parts.filter((item) => item.length > 0).join(' ').trim(),
      imageKeys,
    };
  };

  let root = contentJson;
  if (root && typeof root === 'object' && (root as { post?: unknown }).post && typeof (root as { post?: unknown }).post === 'object') {
    root = (root as { post: unknown }).post;
  }
  if (!root || typeof root !== 'object') {
    return { text: '', imageKeys: [] };
  }

  const record = root as Record<string, unknown>;
  if ('content' in record) {
    const direct = parseBlock(record);
    if (direct.text || direct.imageKeys.length > 0) {
      return direct;
    }
  }

  for (const locale of ['zh_cn', 'en_us', 'ja_jp']) {
    if (!(locale in record)) {
      continue;
    }
    const localized = parseBlock(record[locale]);
    if (localized.text || localized.imageKeys.length > 0) {
      return localized;
    }
  }

  for (const value of Object.values(record)) {
    const fallback = parseBlock(value);
    if (fallback.text || fallback.imageKeys.length > 0) {
      return fallback;
    }
  }

  return { text: '', imageKeys: [] };
}

/**
 * 将 Feishu card element 列表按“每张卡最多一个 table”分组。
 *
 * 说明：
 * 1. 飞书 card API 对 table 数量有限制，多 table 需要拆成多次发送。
 * 2. 非 table 元素会尽量跟随最近的 table，保持阅读顺序。
 */
export function _splitElementsByTableLimit(elements: FeishuCardElement[]): FeishuCardElement[][] {
  if (elements.length === 0) {
    return [[]];
  }

  const groups: FeishuCardElement[][] = [[]];
  let currentTableCount = 0;

  for (const element of elements) {
    const isTable = element?.tag === 'table';
    if (isTable && currentTableCount >= 1) {
      groups.push([]);
      currentTableCount = 0;
    }
    groups[groups.length - 1]?.push(element);
    if (isTable) {
      currentTableCount += 1;
    }
  }

  return groups.length > 0 ? groups : [[]];
}

/**
 * Feishu 通道实现：OpenAPI 出站 + 长连接入站。
 */
export class FeishuChannel extends BaseChannelAdapter<FeishuChannelConfig> {
  private static readonly REPLY_CONTEXT_MAX_LEN = 200;
  private tokenCache: TenantTokenCache | null = null;
  private wsClient: any = null;

  constructor(config: FeishuChannelConfig) {
    super('feishu', config);
  }

  /**
   * 上游兼容入口：仅当 SDK builder 暴露目标方法时才注册事件。
   */
  static _registerOptionalEvent<TBuilder extends object>(builder: TBuilder, methodName: string, handler: unknown): TBuilder {
    const method = (builder as Record<string, unknown>)[methodName];
    if (typeof method !== 'function') {
      return builder;
    }
    const result = (method as (handler: unknown) => unknown).call(builder, handler);
    return (result as TBuilder) ?? builder;
  }

  /**
   * 上游兼容别名：暴露富文本 post 提取 helper。
   */
  static _extractPostContent(contentJson: unknown): { text: string; imageKeys: string[] } {
    return _extractPostContent(contentJson);
  }

  /**
   * 上游兼容别名：暴露 table 拆分 helper。
   */
  static _splitElementsByTableLimit(elements: FeishuCardElement[]): FeishuCardElement[][] {
    return _splitElementsByTableLimit(elements);
  }

  /**
   * 判断消息是否提及机器人。
   */
  private isBotMentioned(rawContent: string, mentions: FeishuMention[]): boolean {
    if (rawContent.includes('@_all')) {
      return true;
    }

    for (const mention of mentions) {
      const mentionId = mention.id;
      if (!mentionId) {
        continue;
      }
      // 飞书机器人被 @ 时通常没有 user_id，但会带 bot 自身 open_id。
      if (!mentionId.user_id && typeof mentionId.open_id === 'string' && mentionId.open_id.startsWith('ou_')) {
        return true;
      }
    }

    return false;
  }

  /**
   * 判断群消息是否应当继续交给机器人处理。
   */
  private isGroupMessageForBot(rawContent: string, mentions: FeishuMention[]): boolean {
    if (this.config.groupPolicy === 'open') {
      return true;
    }
    return this.isBotMentioned(rawContent, mentions);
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
      const eventBuilder = FeishuChannel._registerOptionalEvent(dispatcher, 'register', {
        'im.message.receive_v1': async (event: unknown) => {
          await this.handleInboundEvent(event);
        },
      });
      const normalizedDispatcher = FeishuChannel._registerOptionalEvent(
        eventBuilder,
        'registerEventHandler',
        {
          'im.message.receive_v1': async (event: unknown) => {
            await this.handleInboundEvent(event);
          },
        },
      );

      const client = new lark.WSClient({
        appId,
        appSecret,
        autoReconnect: true,
        loggerLevel: lark.LoggerLevel.info,
      });
      this.wsClient = client;
      await client.start({
        eventDispatcher: normalizedDispatcher,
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
    const replyMessageId =
      typeof message.metadata.messageId === 'string'
        ? message.metadata.messageId
        : typeof message.metadata.message_id === 'string'
          ? message.metadata.message_id
          : '';
    let result;
    if (message.metadata._tool_hint === true && message.content.trim()) {
      result = await this.sendToolHintCard(tenantToken, receiveIdType, message.chatId, message.content.trim());
    } else if (
      this.config.replyToMessage &&
      message.metadata._progress !== true &&
      replyMessageId.trim()
    ) {
      result = await postJson({
        url: `https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(replyMessageId)}/reply`,
        headers: {
          authorization: `Bearer ${tenantToken}`,
        },
        body: {
          msg_type: 'text',
          content: JSON.stringify({ text: message.content }),
        },
      });
    } else {
      result = await postJson({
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
    }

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
      mentions?: FeishuMention[];
      message?: {
        message_id?: string;
        chat_id?: string;
        chat_type?: string;
        message_type?: string;
        content?: string;
        parent_id?: string;
        root_id?: string;
        mentions?: FeishuMention[];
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
    const mentions =
      Array.isArray(message.mentions) ? message.mentions : (Array.isArray(payload.mentions) ? payload.mentions : []);

    if (!this.isAllowedSender(senderId)) {
      return;
    }
    if (chatType === 'group' && !this.isGroupMessageForBot(message.content ?? '', mentions)) {
      return;
    }

    let content = '';
    if ((message.message_type === 'text' || message.message_type === 'post') && typeof message.content === 'string') {
      try {
        const parsed = JSON.parse(message.content) as { text?: unknown };
        if (message.message_type === 'post') {
          content = FeishuChannel._extractPostContent(parsed).text;
        } else {
          content = typeof parsed.text === 'string' ? parsed.text : '';
        }
      } catch {
        content = '';
      }
    }

    const parentId = typeof message.parent_id === 'string' ? message.parent_id : '';
    const rootId = typeof message.root_id === 'string' ? message.root_id : '';
    if (parentId) {
      const appId = this.config.appId.trim();
      const appSecret = this.config.appSecret.trim();
      if (appId && appSecret) {
        const tenantToken = await this.resolveTenantToken(appId, appSecret);
        if (tenantToken) {
          const replyContext = await this.fetchReplyContext(tenantToken, parentId);
          if (replyContext) {
            content = content ? `${replyContext}\n${content}` : replyContext;
          }
        }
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
        parentId,
        rootId,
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

  /**
   * 把 tool hint 拆成逐行代码块，避免逗号出现在参数内部时被误切分。
   */
  static _formatToolHintLines(toolHint: string): string {
    const parts: string[] = [];
    let buffer = '';
    let depth = 0;
    let inString = false;
    let quoteChar = '';
    let escaped = false;

    for (let index = 0; index < toolHint.length; index += 1) {
      const char = toolHint[index]!;
      buffer += char;

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === '\\') {
          escaped = true;
        } else if (char === quoteChar) {
          inString = false;
        }
        continue;
      }

      if (char === '"' || char === "'") {
        inString = true;
        quoteChar = char;
        continue;
      }
      if (char === '(') {
        depth += 1;
        continue;
      }
      if (char === ')' && depth > 0) {
        depth -= 1;
        continue;
      }
      if (char === ',' && depth === 0 && toolHint[index + 1] === ' ') {
        parts.push(buffer.slice(0, -1).trimEnd());
        buffer = '';
      }
    }

    if (buffer.trim()) {
      parts.push(buffer.trim());
    }
    return parts.join('\n');
  }

  /**
   * 发送 Feishu tool hint 卡片。
   */
  private async sendToolHintCard(
    tenantToken: string,
    receiveIdType: 'chat_id' | 'open_id',
    receiveId: string,
    toolHint: string,
  ) {
    const formatted = FeishuChannel._formatToolHintLines(toolHint);
    return await postJson({
      url: `https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
      headers: {
        authorization: `Bearer ${tenantToken}`,
      },
      body: {
        receive_id: receiveId,
        msg_type: 'interactive',
        content: JSON.stringify({
          config: { wide_screen_mode: true },
          elements: [
            {
              tag: 'markdown',
              content: `**Tool Calls**\n\n\`\`\`text\n${formatted}\n\`\`\``,
            },
          ],
        }),
      },
    });
  }

  /**
   * 获取被回复消息的文本片段，便于把引用上下文注入到当前入站文本中。
   */
  private async fetchReplyContext(tenantToken: string, messageId: string): Promise<string | null> {
    try {
      const response = await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${tenantToken}`,
        },
      });
      if (!response.ok) {
        return null;
      }

      const payload = (await response.json()) as {
        code?: unknown;
        data?: {
          items?: Array<{
            body?: { content?: string };
            msg_type?: string;
          }>;
          message?: {
            body?: { content?: string };
            msg_type?: string;
          };
        };
      };
      if (Number(payload.code ?? 0) !== 0) {
        return null;
      }

      const messagePayload = Array.isArray(payload.data?.items)
        ? payload.data?.items[0]
        : payload.data?.message;
      const rawContent = messagePayload?.body?.content;
      if (typeof rawContent !== 'string') {
        return null;
      }

      let text = '';
      const parsed = JSON.parse(rawContent) as Record<string, unknown>;
      if (messagePayload?.msg_type === 'post') {
        text = _extractPostContent(parsed).text;
      } else {
        text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      }
      if (!text) {
        return null;
      }
      const clipped =
        text.length > FeishuChannel.REPLY_CONTEXT_MAX_LEN
          ? `${text.slice(0, FeishuChannel.REPLY_CONTEXT_MAX_LEN)}...`
          : text;
      return `[Reply to: ${clipped}]`;
    } catch {
      return null;
    }
  }
}
