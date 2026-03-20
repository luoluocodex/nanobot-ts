import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { pathExists } from '../utils/fs.js';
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
  private static readonly _TABLE_RE =
    /((?:^[ \t]*\|.+\|[ \t]*\n)(?:^[ \t]*\|[-:\s|]+\|[ \t]*\n)(?:^[ \t]*\|.+\|[ \t]*\n?)+)/gm;
  private static readonly _CODE_BLOCK_RE = /(```[\s\S]*?```)/g;
  private static readonly _COMPLEX_MD_RE =
    /```|^\|.+\|.*\n\s*\|[-:\s|]+\||^#{1,6}\s+/m;
  private static readonly _MD_BOLD_RE = /\*\*(.+?)\*\*/g;
  private static readonly _MD_BOLD_UNDERSCORE_RE = /__(.+?)__/g;
  private static readonly _MD_ITALIC_RE = /(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g;
  private static readonly _MD_STRIKE_RE = /~~(.+?)~~/g;
  private static readonly _MD_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g;
  private static readonly _LIST_RE = /^[\s]*[-*+]\s+/m;
  private static readonly _OLIST_RE = /^[\s]*\d+\.\s+/m;
  private static readonly _TEXT_MAX_LEN = 200;
  private static readonly _POST_MAX_LEN = 2000;
  private static readonly _IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico', '.tiff', '.tif']);
  private static readonly _AUDIO_EXTS = new Set(['.opus']);
  private static readonly _VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi']);
  private static readonly _FILE_TYPE_MAP = new Map<string, string>([
    ['.opus', 'opus'],
    ['.mp4', 'mp4'],
    ['.mov', 'stream'],
    ['.avi', 'stream'],
    ['.pdf', 'pdf'],
    ['.doc', 'doc'],
    ['.docx', 'doc'],
    ['.xls', 'xls'],
    ['.xlsx', 'xls'],
    ['.ppt', 'ppt'],
    ['.pptx', 'ppt'],
  ]);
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
   * 剥离 markdown 基础格式标记，供表格和标题显示使用。
   */
  private static _stripMdFormatting(text: string): string {
    return text
      .replace(FeishuChannel._MD_BOLD_RE, '$1')
      .replace(FeishuChannel._MD_BOLD_UNDERSCORE_RE, '$1')
      .replace(FeishuChannel._MD_ITALIC_RE, '$1')
      .replace(FeishuChannel._MD_STRIKE_RE, '$1');
  }

  /**
   * 判断 Feishu 消息应采用的发送格式。
   *
   * 规则对齐上游：
   * 1. 复杂 markdown 直接走 interactive card。
   * 2. 含简单格式但无复杂结构时，优先 post 或 interactive。
   * 3. 简短纯文本走 text，较长纯文本走 post。
   */
  private static _detectMsgFormat(content: string): 'text' | 'post' | 'interactive' {
    const stripped = content.trim();
    if (!stripped) {
      return 'text';
    }
    FeishuChannel._COMPLEX_MD_RE.lastIndex = 0;
    if (FeishuChannel._COMPLEX_MD_RE.test(stripped)) {
      return 'interactive';
    }
    if (stripped.length > FeishuChannel._POST_MAX_LEN) {
      return 'interactive';
    }
    FeishuChannel._MD_BOLD_RE.lastIndex = 0;
    FeishuChannel._MD_BOLD_UNDERSCORE_RE.lastIndex = 0;
    FeishuChannel._MD_ITALIC_RE.lastIndex = 0;
    FeishuChannel._MD_STRIKE_RE.lastIndex = 0;
    if (
      FeishuChannel._MD_BOLD_RE.test(stripped) ||
      FeishuChannel._MD_BOLD_UNDERSCORE_RE.test(stripped) ||
      FeishuChannel._MD_ITALIC_RE.test(stripped) ||
      FeishuChannel._MD_STRIKE_RE.test(stripped)
    ) {
      return 'interactive';
    }
    FeishuChannel._LIST_RE.lastIndex = 0;
    FeishuChannel._OLIST_RE.lastIndex = 0;
    if (FeishuChannel._LIST_RE.test(stripped) || FeishuChannel._OLIST_RE.test(stripped)) {
      return 'interactive';
    }
    FeishuChannel._MD_LINK_RE.lastIndex = 0;
    if (FeishuChannel._MD_LINK_RE.test(stripped)) {
      return 'post';
    }
    if (stripped.length <= FeishuChannel._TEXT_MAX_LEN) {
      return 'text';
    }
    return 'post';
  }

  /**
   * 将 markdown 转为 Feishu post JSON。
   *
   * 仅保留链接为 `a` 标签，其他内容按文本段落输出。
   */
  private static _markdownToPost(content: string): string {
    const lines = content.trim().split('\n');
    const paragraphs: Array<Array<Record<string, unknown>>> = [];

    for (const line of lines) {
      const elements: Array<Record<string, unknown>> = [];
      let lastEnd = 0;
      FeishuChannel._MD_LINK_RE.lastIndex = 0;

      for (const match of line.matchAll(FeishuChannel._MD_LINK_RE)) {
        const before = line.slice(lastEnd, match.index ?? lastEnd);
        if (before) {
          elements.push({ tag: 'text', text: before });
        }
        elements.push({
          tag: 'a',
          text: match[1] ?? '',
          href: match[2] ?? '',
        });
        lastEnd = (match.index ?? 0) + (match[0]?.length ?? 0);
      }

      const remaining = line.slice(lastEnd);
      if (remaining) {
        elements.push({ tag: 'text', text: remaining });
      }

      if (elements.length === 0) {
        elements.push({ tag: 'text', text: '' });
      }

      paragraphs.push(elements);
    }

    return JSON.stringify(
      {
        zh_cn: {
          content: paragraphs,
        },
      },
      null,
      0,
    );
  }

  /**
   * 将 markdown 文本切分成 Feishu card 元素。
   *
   * 说明：
   * 1. 表格单独转换为 table 元素。
   * 2. 其他内容交给 `_splitHeadings()`，保持标题和代码块语义。
   */
  private _buildCardElements(content: string): Array<Record<string, unknown>> {
    const elements: Array<Record<string, unknown>> = [];
    let lastEnd = 0;
    FeishuChannel._TABLE_RE.lastIndex = 0;

    for (const match of content.matchAll(FeishuChannel._TABLE_RE)) {
      const tableText = match[1] ?? '';
      const matchIndex = match.index ?? 0;
      const before = content.slice(lastEnd, matchIndex);
      if (before.trim()) {
        elements.push(...this._splitHeadings(before));
      }

      const table = FeishuChannel._parseMdTable(tableText);
      elements.push(table ?? { tag: 'markdown', content: tableText });
      lastEnd = matchIndex + tableText.length;
    }

    const remaining = content.slice(lastEnd);
    if (remaining.trim()) {
      elements.push(...this._splitHeadings(remaining));
    }

    return elements.length > 0 ? elements : [{ tag: 'markdown', content }];
  }

  /**
   * 将 markdown 表格转换为 Feishu table 元素。
   */
  static _parseMdTable(tableText: string): Record<string, unknown> | null {
    const lines = tableText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length < 3) {
      return null;
    }
    if (!/^[:|\-\s]+$/.test(lines[1] ?? '')) {
      return null;
    }

    const split = (line: string): string[] =>
      line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim());

    const headers = split(lines[0] ?? '').map((cell) => FeishuChannel._stripMdFormatting(cell));
    const rows = lines.slice(2).map((line) => split(line).map((cell) => FeishuChannel._stripMdFormatting(cell)));
    const columns = headers.map((header, index) => ({
      tag: 'column',
      name: `c${index}`,
      display_name: header,
      width: 'auto',
    }));

    return {
      tag: 'table',
      columns,
      rows: rows.map((row) => Object.fromEntries(row.map((cell, index) => [`c${index}`, cell]))),
      page_size: rows.length,
    };
  }

  /**
   * 将标题与正文拆成适合 Feishu 渲染的元素。
   */
  public _splitHeadings(content: string): Array<Record<string, unknown>> {
    const elements: Array<Record<string, unknown>> = [];
    const blocks = content.split(FeishuChannel._CODE_BLOCK_RE);

    for (const block of blocks) {
      if (!block) {
        continue;
      }
      if (block.startsWith('```')) {
        elements.push({
          tag: 'markdown',
          content: block,
        });
        continue;
      }

      const lines = block.split('\n');
      const buffer: string[] = [];

      const flushBuffer = () => {
        const text = buffer.join('\n').trim();
        buffer.length = 0;
        if (!text) {
          return;
        }

        const table = FeishuChannel._parseMdTable(text);
        if (table) {
          elements.push(table);
          return;
        }

        elements.push({
          tag: 'markdown',
          content: text,
        });
      };

      for (const line of lines) {
        const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
        if (!headingMatch) {
          buffer.push(line);
          continue;
        }

        flushBuffer();
        const text = FeishuChannel._stripMdFormatting(headingMatch[1]?.trim() ?? '');
        elements.push({
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: text ? `**${text}**` : '',
          },
        });
      }

      flushBuffer();
    }

    return elements;
  }

  /**
   * 通过 Feishu OpenAPI 创建普通消息。
   */
  private async createMessage(
    tenantToken: string,
    receiveIdType: 'chat_id' | 'open_id',
    receiveId: string,
    msgType: string,
    content: string,
  ): Promise<boolean> {
    const result = await postJson({
      url: `https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
      headers: {
        authorization: `Bearer ${tenantToken}`,
      },
      body: {
        receive_id: receiveId,
        msg_type: msgType,
        content,
      },
    });

    const code =
      typeof result.body === 'object' && result.body !== null
        ? Number((result.body as { code?: unknown }).code ?? -1)
        : -1;
    return result.ok && code === 0;
  }

  /**
   * 通过 Feishu OpenAPI 回复指定消息。
   */
  private async replyMessage(parentMessageId: string, tenantToken: string, msgType: string, content: string): Promise<boolean> {
    const result = await postJson({
      url: `https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(parentMessageId)}/reply`,
      headers: {
        authorization: `Bearer ${tenantToken}`,
      },
      body: {
        msg_type: msgType,
        content,
      },
    });

    const code =
      typeof result.body === 'object' && result.body !== null
        ? Number((result.body as { code?: unknown }).code ?? -1)
        : -1;
    return result.ok && code === 0;
  }

  /**
   * 上传图片并返回 Feishu image_key。
   */
  private async uploadImage(filePath: string, tenantToken: string): Promise<string | null> {
    if (!(await pathExists(filePath))) {
      logWarn({
        module: 'channels.feishu',
        action: 'media_file_missing',
        detail: `path=${filePath}`,
      });
      return null;
    }

    try {
      const data = await readFile(filePath);
      const form = new FormData();
      form.append('image_type', 'message');
      form.append('image', new File([data], path.basename(filePath)));

      const response = await fetch('https://open.feishu.cn/open-apis/im/v1/images', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tenantToken}`,
        },
        body: form,
      });

      const payload = (await response.json().catch(() => null)) as { code?: unknown; data?: { image_key?: unknown } } | null;
      if (response.ok && payload && Number(payload.code ?? -1) === 0 && typeof payload.data?.image_key === 'string') {
        return payload.data.image_key;
      }

      logWarn({
        module: 'channels.feishu',
        action: 'media_upload_failed',
        detail: `type=image path=${filePath}`,
      });
      return null;
    } catch (error) {
      logWarn({
        module: 'channels.feishu',
        action: 'media_upload_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `type=image path=${filePath}`,
      });
      return null;
    }
  }

  /**
   * 上传普通文件并返回 Feishu file_key。
   */
  private async uploadFile(filePath: string, tenantToken: string): Promise<string | null> {
    if (!(await pathExists(filePath))) {
      logWarn({
        module: 'channels.feishu',
        action: 'media_file_missing',
        detail: `path=${filePath}`,
      });
      return null;
    }

    try {
      const data = await readFile(filePath);
      const fileExt = path.extname(filePath).toLowerCase();
      const fileType = FeishuChannel._FILE_TYPE_MAP.get(fileExt) ?? 'stream';
      const form = new FormData();
      form.append('file_type', fileType);
      form.append('file_name', path.basename(filePath));
      form.append('file', new File([data], path.basename(filePath)));

      const response = await fetch('https://open.feishu.cn/open-apis/im/v1/files', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tenantToken}`,
        },
        body: form,
      });

      const payload = (await response.json().catch(() => null)) as { code?: unknown; data?: { file_key?: unknown } } | null;
      if (response.ok && payload && Number(payload.code ?? -1) === 0 && typeof payload.data?.file_key === 'string') {
        return payload.data.file_key;
      }

      logWarn({
        module: 'channels.feishu',
        action: 'media_upload_failed',
        detail: `type=file path=${filePath}`,
      });
      return null;
    } catch (error) {
      logWarn({
        module: 'channels.feishu',
        action: 'media_upload_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `type=file path=${filePath}`,
      });
      return null;
    }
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
    const content = message.content.trim();
    const media = message.media ?? [];

    if (message.metadata._tool_hint === true && content) {
      await this.sendToolHintCard(tenantToken, receiveIdType, message.chatId, content);
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.feishu',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=feishu_openapi format=interactive_tool_hint',
      });
      return;
    }

    let firstSend = true;
    let anySend = false;
    let allOk = true;

    const doSend = async (msgType: string, bodyContent: string): Promise<void> => {
      if (firstSend && this.config.replyToMessage && message.metadata._progress !== true && replyMessageId.trim()) {
        firstSend = false;
        const replied = await this.replyMessage(replyMessageId.trim(), tenantToken, msgType, bodyContent);
        if (replied) {
          anySend = true;
          return;
        }
      }

      firstSend = false;
      const ok = await this.createMessage(tenantToken, receiveIdType, message.chatId, msgType, bodyContent);
      anySend = anySend || ok;
      allOk = allOk && ok;
    };

    for (const mediaPath of media) {
      const ext = path.extname(mediaPath).toLowerCase();
      if (FeishuChannel._IMAGE_EXTS.has(ext)) {
        const key = await this.uploadImage(mediaPath, tenantToken);
        if (key) {
          await doSend('image', JSON.stringify({ image_key: key }));
        } else {
          allOk = false;
        }
        continue;
      }

      const key = await this.uploadFile(mediaPath, tenantToken);
      if (!key) {
        allOk = false;
        continue;
      }

      let msgType: 'audio' | 'video' | 'file' = 'file';
      if (FeishuChannel._AUDIO_EXTS.has(ext)) {
        msgType = 'audio';
      } else if (FeishuChannel._VIDEO_EXTS.has(ext)) {
        msgType = 'video';
      }
      await doSend(msgType, JSON.stringify({ file_key: key }));
    }

    if (content) {
      const format = FeishuChannel._detectMsgFormat(content);
      if (format === 'text') {
        await doSend('text', JSON.stringify({ text: content }));
      } else if (format === 'post') {
        await doSend('post', FeishuChannel._markdownToPost(content));
      } else {
        for (const chunk of _splitElementsByTableLimit(this._buildCardElements(content))) {
          await doSend(
            'interactive',
            JSON.stringify(
              {
                config: { wide_screen_mode: true },
                elements: chunk,
              },
              null,
              0,
            ),
          );
        }
      }
    }

    if (anySend) {
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.feishu',
        action: 'send_message',
        chatId: message.chatId,
        detail: `transport=feishu_openapi format=${content ? FeishuChannel._detectMsgFormat(content) : 'media_only'} media=${media.length}`,
      });
      return;
    }

    this.recordSentMessage(message);
    logWarn({
      module: 'channels.feishu',
      action: 'send_fallback_recorded',
      chatId: message.chatId,
      detail: `reason=delivery_failed allOk=${allOk}`,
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
