import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { OutboundMessage } from '../bus/index.js';
import { getDataDir, getMediaDir } from '../config/paths.js';
import { safeFilename } from '../utils/helpers.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelMediaItem, ChannelRuntimeContext, MatrixChannelConfig } from './types.js';

const ATTACH_MARKER_TEMPLATE = '[attachment: {}]';
const ATTACH_TOO_LARGE_TEMPLATE = '[attachment: {} - too large]';
const ATTACH_DOWNLOAD_FAILED_TEMPLATE = '[attachment: {} - download failed]';
const ATTACH_UPLOAD_FAILED_TEMPLATE = '[attachment: {} - upload failed]';
const DEFAULT_ATTACHMENT_NAME = 'attachment';
const MATRIX_AUTH_ERROR_CODES = new Set(['M_UNKNOWN_TOKEN', 'M_FORBIDDEN', 'M_UNAUTHORIZED']);
const MATRIX_ALLOWED_HTML_TAGS = new Set([
  'p',
  'a',
  'strong',
  'em',
  'del',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'br',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'caption',
  'sup',
  'sub',
  'img',
]);
const MATRIX_ALLOWED_HTML_ATTRIBUTES: Record<string, Set<string>> = {
  a: new Set(['href']),
  code: new Set(['class']),
  ol: new Set(['start']),
  img: new Set(['src', 'alt', 'title', 'width', 'height']),
};
const MATRIX_MSGTYPE_MAP: Record<string, ChannelMediaItem['type']> = {
  'm.image': 'image',
  'm.audio': 'audio',
  'm.video': 'file',
  'm.file': 'file',
};
const MIME_BY_EXTENSION: Record<string, string> = {
  '.aac': 'audio/aac',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.m4a': 'audio/mp4',
  '.md': 'text/markdown',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
};
const EXTENSION_BY_MIME: Record<string, string> = {
  'application/json': '.json',
  'application/pdf': '.pdf',
  'audio/aac': '.aac',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'image/gif': '.gif',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/svg+xml': '.svg',
  'image/webp': '.webp',
  'text/markdown': '.md',
  'text/plain': '.txt',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

/** Matrix typing 指示超时，需与上游保持一致。 */
export const TYPING_NOTICE_TIMEOUT_MS = 30_000;
/** Matrix typing 保活刷新间隔。 */
export const TYPING_KEEPALIVE_INTERVAL_MS = 20_000;
/** Matrix 自定义 HTML payload format。 */
export const MATRIX_HTML_FORMAT = 'org.matrix.custom.html';
/** Matrix 媒体事件基类过滤器。 */
export const MATRIX_MEDIA_EVENT_FILTER = ['RoomMessageMedia', 'RoomEncryptedMedia'] as const;

/**
 * Matrix 下载失败占位错误。
 */
export class DownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DownloadError';
  }
}

/**
 * Matrix 上传失败占位错误。
 */
export class UploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadError';
  }
}

/**
 * Matrix 解密失败占位错误。
 */
export class EncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EncryptionError';
  }
}

/**
 * Matrix 内存下载响应占位结构。
 */
export class MemoryDownloadResponse {
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly filename: string | null;

  constructor(options: { body: Uint8Array | string; contentType?: string; filename?: string | null }) {
    this.body = typeof options.body === 'string' ? Buffer.from(options.body) : options.body;
    this.contentType = options.contentType ?? 'application/octet-stream';
    this.filename = options.filename ?? null;
  }
}

/**
 * Matrix 房间最小接口。
 */
export interface MatrixRoomLike {
  roomId: string;
  displayName?: string;
  memberCount?: number;
  encrypted?: boolean;
}

/**
 * Matrix 消息事件最小接口。
 */
export interface MatrixMessageEventLike {
  sender: string;
  body?: string;
  eventId?: string;
  source?: Record<string, unknown>;
  url?: string;
  mimetype?: string;
  key?: Record<string, unknown>;
  hashes?: Record<string, unknown>;
  iv?: string;
}

/**
 * Matrix typing 调用参数。
 */
export interface MatrixTypingRequest {
  roomId: string;
  typingState: boolean;
  timeout: number;
}

/**
 * Matrix 发送调用参数。
 */
export interface MatrixRoomSendRequest {
  roomId: string;
  messageType: string;
  content: Record<string, unknown>;
  ignoreUnverifiedDevices?: boolean;
}

/**
 * Matrix 下载调用参数。
 */
export interface MatrixDownloadRequest {
  mxc: string;
}

/**
 * Matrix 上传调用参数。
 */
export interface MatrixUploadRequest {
  dataProvider: NodeJS.ReadableStream;
  contentType: string;
  filename: string;
  filesize: number;
  encrypt: boolean;
}

/**
 * Matrix 客户端抽象接口。
 */
export interface MatrixClientLike {
  userId?: string | null;
  accessToken?: string | null;
  deviceId?: string | null;
  rooms?: Record<string, MatrixRoomLike>;
  addEventCallback?: (callback: (...args: unknown[]) => Promise<void> | void, eventType: unknown) => void;
  addResponseCallback?: (callback: (...args: unknown[]) => Promise<void> | void, responseType: unknown) => void;
  loadStore?: () => void;
  stopSyncForever?: () => void;
  join?: (roomId: string) => Promise<void>;
  roomSend?: (request: MatrixRoomSendRequest) => Promise<void>;
  roomTyping?: (request: MatrixTypingRequest) => Promise<unknown>;
  download?: (request: MatrixDownloadRequest) => Promise<unknown>;
  upload?: (request: MatrixUploadRequest) => Promise<unknown>;
  contentRepositoryConfig?: () => Promise<unknown>;
  close?: () => Promise<void>;
  syncForever?: (options: { timeoutMs: number; fullState: boolean }) => Promise<void>;
}

/**
 * Matrix 客户端工厂输入。
 */
export interface MatrixClientFactoryOptions {
  homeserver: string;
  userId: string;
  storePath: string;
  config: {
    storeSyncTokens: boolean;
    encryptionEnabled: boolean;
  };
}

/**
 * Matrix 通道可注入依赖。
 */
export interface MatrixChannelOptions {
  clientFactory?: (options: MatrixClientFactoryOptions) => MatrixClientLike;
  dataDir?: string;
  mediaDir?: string;
  restrictToWorkspace?: boolean;
  workspace?: string;
  typingKeepaliveIntervalMs?: number;
  decryptAttachment?: (ciphertext: Uint8Array, key: string, sha256: string, iv: string) => Uint8Array;
  markdownRenderer?: (text: string) => string | null;
  sleep?: (ms: number) => Promise<void>;
}

interface MatrixTypingTask {
  cancelled: boolean;
  timer: NodeJS.Timeout | null;
  resolve: (() => void) | null;
  promise: Promise<void>;
}

interface MatrixHandledMessage {
  senderId: string;
  chatId: string;
  content: string;
  media?: string[];
  metadata: Record<string, unknown>;
}

interface MatrixAttachmentMetadata {
  type: ChannelMediaItem['type'];
  mime?: string;
  filename: string;
  event_id: string;
  encrypted: boolean;
  size_bytes: number;
  path: string;
  mxc_url: string;
}

interface MatrixUploadSuccess {
  contentUri: string;
  encryptionInfo?: Record<string, unknown>;
}

/**
 * Matrix HTML 清洗器接口。
 */
export interface MatrixHtmlCleaner {
  clean: (html: string) => string;
}

/**
 * Matrix HTML 清洗器实现。
 */
export const MATRIX_HTML_CLEANER: MatrixHtmlCleaner = {
  clean(html: string): string {
    return sanitizeMatrixHtml(html);
  },
};

/**
 * 将 Markdown 渲染为 Matrix 兼容 HTML。
 */
export function renderMatrixMarkdownHtml(text: string): string | null {
  const rendered = renderMarkdownBlocks(text).trim();
  if (!rendered) {
    return null;
  }
  const cleaned = MATRIX_HTML_CLEANER.clean(rendered).trim();
  if (!cleaned) {
    return null;
  }
  const paragraphMatch = cleaned.match(/^<p>([\s\S]*)<\/p>$/);
  if (paragraphMatch && !/<[a-z][^>]*>/i.test(paragraphMatch[1] ?? '')) {
    return null;
  }
  return cleaned;
}

/**
 * Matrix 通道实现：在 TS 侧补齐上游 message/media/typing/markdown 语义。
 *
 * 说明：
 * 1. 真实 Matrix SDK 仍通过 `clientFactory` 注入，避免在默认安装里硬绑额外依赖。
 * 2. 即使运行时没有注入客户端，核心协议语义仍可在 compat tests 中稳定验证。
 */
export class MatrixChannel extends BaseChannelAdapter<MatrixChannelConfig> {
  client: MatrixClientLike | null = null;
  private readonly clientFactory: MatrixChannelOptions['clientFactory'];
  private readonly dataDir: string;
  private readonly mediaDir: string;
  private readonly restrictToWorkspace: boolean;
  private readonly workspacePath: string | null;
  private readonly typingKeepaliveIntervalMs: number;
  private readonly decryptAttachmentImpl: MatrixChannelOptions['decryptAttachment'];
  private readonly markdownRenderer: (text: string) => string | null;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private syncTask: Promise<void> | null = null;
  private readonly typingTasks = new Map<string, MatrixTypingTask>();
  private serverUploadLimitBytes: number | null = null;
  private serverUploadLimitChecked = false;

  /**
   * 创建 Matrix 通道实例。
   */
  constructor(config: MatrixChannelConfig, options: MatrixChannelOptions = {}) {
    super('matrix', config);
    this.clientFactory = options.clientFactory;
    this.dataDir = options.dataDir ?? getDataDir();
    this.mediaDir = options.mediaDir ?? getMediaDir('matrix');
    this.restrictToWorkspace = options.restrictToWorkspace ?? false;
    this.workspacePath = options.workspace ? path.resolve(options.workspace) : null;
    this.typingKeepaliveIntervalMs = options.typingKeepaliveIntervalMs ?? TYPING_KEEPALIVE_INTERVAL_MS;
    this.decryptAttachmentImpl = options.decryptAttachment;
    this.markdownRenderer = options.markdownRenderer ?? renderMatrixMarkdownHtml;
    this.sleepImpl = options.sleep ?? defaultSleep;
  }

  /**
   * 启动 Matrix 通道。
   *
   * 说明：
   * 1. 默认安装不强依赖 Matrix SDK；无 `clientFactory` 时保留 wrapper 行为并打清晰日志。
   * 2. 有注入客户端工厂时，会补齐上游的 store/config/callback 初始化语义。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    await mkdir(this.mediaDir, { recursive: true });

    if (!this.clientFactory) {
      logInfo({
        module: 'channels.matrix',
        action: 'runtime_wrapper_started',
        detail: `homeserver=${this.config.homeserver} e2ee=${this.config.e2eeEnabled ? 'on' : 'off'}`,
      });
      return;
    }

    const storePath = path.join(this.dataDir, 'matrix-store');
    await mkdir(storePath, { recursive: true });
    this.client = this.clientFactory({
      homeserver: this.config.homeserver,
      userId: this.config.userId,
      storePath,
      config: {
        storeSyncTokens: true,
        encryptionEnabled: this.config.e2eeEnabled,
      },
    });
    this.client.userId = this.config.userId;
    this.client.accessToken = this.config.accessToken;
    this.client.deviceId = this.config.deviceId;

    this.registerEventCallbacks();
    this.registerResponseCallbacks();

    if (!this.config.e2eeEnabled) {
      logWarn({
        module: 'channels.matrix',
        action: 'e2ee_disabled',
        detail: 'encrypted rooms may be undecryptable',
      });
    }

    if (this.config.deviceId.trim()) {
      try {
        this.client.loadStore?.();
      } catch (error) {
        logWarn({
          module: 'channels.matrix',
          action: 'load_store_failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    } else {
      logWarn({
        module: 'channels.matrix',
        action: 'device_id_empty',
        detail: 'restart may replay recent messages',
      });
    }

    this.syncTask = this.runSyncLoop();
    void this.syncTask.catch((error) => {
      logWarn({
        module: 'channels.matrix',
        action: 'sync_loop_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }

  /**
   * 停止 Matrix 通道。
   */
  async stop(): Promise<void> {
    for (const roomId of [...this.typingTasks.keys()]) {
      await this.stopTypingKeepalive(roomId, { clearTyping: false });
    }

    this.client?.stopSyncForever?.();

    if (this.syncTask) {
      const graceMs = Math.max(0, this.config.syncStopGraceSeconds) * 1000;
      await Promise.race([this.syncTask.catch(() => undefined), this.sleepImpl(graceMs)]);
      this.syncTask = null;
    }

    await this.client?.close?.();
    this.client = null;
    this.serverUploadLimitBytes = null;
    this.serverUploadLimitChecked = false;
    await super.stop();
  }

  /**
   * 发送 Matrix 出站消息。
   */
  async send(message: OutboundMessage): Promise<void> {
    if (!this.client?.roomSend) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.matrix',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=missing_client',
      });
      return;
    }

    let text = message.content ?? '';
    const mediaCandidates = this.collectOutboundMediaCandidates(message.media ?? []);
    const relatesTo = this.buildThreadRelatesTo(message.metadata);
    const isProgress = message.metadata._progress === true;

    try {
      const failures: string[] = [];
      if (mediaCandidates.length > 0) {
        const limitBytes = await this.effectiveMediaLimitBytes();
        for (const mediaPath of mediaCandidates) {
          const failure = await this.uploadAndSendAttachment({
            roomId: message.chatId,
            path: mediaPath,
            limitBytes,
            relatesTo,
          });
          if (failure) {
            failures.push(failure);
          }
        }
      }

      if (failures.length > 0) {
        text = text.trim() ? `${text.trimEnd()}\n${failures.join('\n')}` : failures.join('\n');
      }

      if (text || mediaCandidates.length === 0) {
        const content = this.buildTextContent(text);
        if (relatesTo) {
          content['m.relates_to'] = relatesTo;
        }
        await this.sendRoomContent(message.chatId, content);
      }

      this.recordSentMessage(message);
    } finally {
      if (!isProgress) {
        await this.stopTypingKeepalive(message.chatId, { clearTyping: true });
      }
    }
  }

  /**
   * 注册 Matrix 事件回调。
   */
  registerEventCallbacks(): void {
    this.client?.addEventCallback?.(
      async (...args: unknown[]) => this.onMessage(args[0] as MatrixRoomLike, args[1] as MatrixMessageEventLike),
      'RoomMessageText',
    );
    this.client?.addEventCallback?.(
      async (...args: unknown[]) => this.onMediaMessage(args[0] as MatrixRoomLike, args[1] as MatrixMessageEventLike),
      MATRIX_MEDIA_EVENT_FILTER,
    );
    this.client?.addEventCallback?.(
      async (...args: unknown[]) => this.onRoomInvite(args[0] as MatrixRoomLike, args[1] as Pick<MatrixMessageEventLike, 'sender'>),
      'InviteEvent',
    );
  }

  /**
   * 注册 Matrix 响应错误回调。
   */
  registerResponseCallbacks(): void {
    this.client?.addResponseCallback?.(this.onSyncError.bind(this), 'SyncError');
    this.client?.addResponseCallback?.(this.onJoinError.bind(this), 'JoinError');
    this.client?.addResponseCallback?.(this.onSendError.bind(this), 'RoomSendError');
  }

  /**
   * 处理房间邀请。
   */
  async onRoomInvite(room: MatrixRoomLike, event: Pick<MatrixMessageEventLike, 'sender'>): Promise<void> {
    if (!this.client?.join || !this.isAllowedSender(event.sender)) {
      return;
    }
    await this.client.join(room.roomId);
  }

  /**
   * 处理文本消息事件。
   */
  async onMessage(room: MatrixRoomLike, event: MatrixMessageEventLike): Promise<void> {
    if (event.sender === this.config.userId || !this.shouldProcessMessage(room, event)) {
      return;
    }

    await this.startTypingKeepalive(room.roomId);
    try {
      await this.handleMessage({
        senderId: event.sender,
        chatId: room.roomId,
        content: typeof event.body === 'string' ? event.body : '',
        metadata: this.baseMetadata(room, event),
      });
    } catch (error) {
      await this.stopTypingKeepalive(room.roomId, { clearTyping: true });
      throw error;
    }
  }

  /**
   * 处理媒体消息事件。
   */
  async onMediaMessage(room: MatrixRoomLike, event: MatrixMessageEventLike): Promise<void> {
    if (event.sender === this.config.userId || !this.shouldProcessMessage(room, event)) {
      return;
    }

    const { attachment, marker } = await this.fetchMediaAttachment(event);
    const parts: string[] = [];
    if (typeof event.body === 'string' && event.body.trim()) {
      parts.push(event.body.trim());
    }
    if (marker) {
      parts.push(marker);
    }

    await this.startTypingKeepalive(room.roomId);
    try {
      const metadata = this.baseMetadata(room, event);
      metadata.attachments = attachment ? [attachment] : [];
      await this.handleMessage({
        senderId: event.sender,
        chatId: room.roomId,
        content: parts.join('\n'),
        media: attachment ? [attachment.path] : [],
        metadata,
      });
    } catch (error) {
      await this.stopTypingKeepalive(room.roomId, { clearTyping: true });
      throw error;
    }
  }

  /**
   * 处理 Sync 错误响应。
   */
  async onSyncError(response: unknown): Promise<void> {
    this.logResponseError('sync', response);
  }

  /**
   * 处理 Join 错误响应。
   */
  async onJoinError(response: unknown): Promise<void> {
    this.logResponseError('join', response);
  }

  /**
   * 处理 Send 错误响应。
   */
  async onSendError(response: unknown): Promise<void> {
    this.logResponseError('send', response);
  }

  /**
   * 最佳努力设置 typing 状态。
   */
  async setTyping(roomId: string, typing: boolean): Promise<void> {
    if (!this.client?.roomTyping) {
      return;
    }

    try {
      await this.client.roomTyping({
        roomId,
        typingState: typing,
        timeout: TYPING_NOTICE_TIMEOUT_MS,
      });
    } catch {
      // typing 失败不应打断主链路，否则普通消息也会被平台瞬态错误放大。
    }
  }

  /**
   * 启动 typing 保活。
   */
  async startTypingKeepalive(roomId: string): Promise<void> {
    await this.stopTypingKeepalive(roomId, { clearTyping: false });
    await this.setTyping(roomId, true);
    if (!this.isRunning()) {
      return;
    }

    const task: MatrixTypingTask = {
      cancelled: false,
      timer: null,
      resolve: null,
      promise: Promise.resolve(),
    };
    task.promise = new Promise<void>((resolve) => {
      task.resolve = resolve;
      const schedule = (): void => {
        if (task.cancelled || !this.isRunning()) {
          resolve();
          return;
        }
        task.timer = setTimeout(async () => {
          if (task.cancelled || !this.isRunning()) {
            resolve();
            return;
          }
          try {
            await this.setTyping(roomId, true);
          } catch {
            // keepalive 失败只影响指示灯，不应影响业务消息。
          }
          schedule();
        }, this.typingKeepaliveIntervalMs);
      };
      schedule();
    });
    this.typingTasks.set(roomId, task);
  }

  /**
   * 停止 typing 保活。
   */
  async stopTypingKeepalive(roomId: string, options: { clearTyping: boolean }): Promise<void> {
    const task = this.typingTasks.get(roomId);
    if (task) {
      task.cancelled = true;
      if (task.timer) {
        clearTimeout(task.timer);
      }
      task.resolve?.();
      this.typingTasks.delete(roomId);
      await task.promise;
    }
    if (options.clearTyping) {
      await this.setTyping(roomId, false);
    }
  }

  /**
   * 将 Matrix 入站事件转为统一 bus payload。
   */
  protected async handleMessage(message: MatrixHandledMessage): Promise<void> {
    const mediaItems = this.toChannelMediaItems(message.media, message.metadata.attachments);
    const payload = {
      senderId: message.senderId,
      chatId: message.chatId,
      content: message.content,
      metadata: message.metadata,
    };
    if (mediaItems.length > 0) {
      Object.assign(payload, { media: mediaItems });
    }
    await this.publishInbound(payload);
  }

  /**
   * 构建文本消息内容，并按需附加 `formatted_body`。
   */
  protected buildTextContent(text: string): Record<string, unknown> {
    const content: Record<string, unknown> = {
      msgtype: 'm.text',
      body: text,
      'm.mentions': {},
    };
    try {
      const html = this.markdownRenderer(text);
      if (html) {
        content.format = MATRIX_HTML_FORMAT;
        content.formatted_body = html;
      }
    } catch {
      // markdown 渲染失败时回退纯文本，保持上游容错语义。
    }
    return content;
  }

  /**
   * 发送 Matrix 房间消息内容。
   */
  protected async sendRoomContent(roomId: string, content: Record<string, unknown>): Promise<void> {
    if (!this.client?.roomSend) {
      throw new Error('matrix client not initialized');
    }
    const request: MatrixRoomSendRequest = {
      roomId,
      messageType: 'm.room.message',
      content,
    };
    if (this.config.e2eeEnabled) {
      request.ignoreUnverifiedDevices = true;
    }
    await this.client.roomSend(request);
  }

  /**
   * 上传并发送单个附件。
   */
  protected async uploadAndSendAttachment(options: {
    roomId: string;
    path: string;
    limitBytes: number;
    relatesTo: Record<string, unknown> | null;
  }): Promise<string | null> {
    if (!this.client?.upload) {
      return formatTemplate(ATTACH_UPLOAD_FAILED_TEMPLATE, path.basename(options.path) || DEFAULT_ATTACHMENT_NAME);
    }

    const resolved = path.resolve(options.path);
    const filename = safeFilename(path.basename(resolved)) || DEFAULT_ATTACHMENT_NAME;
    const uploadFailedMarker = formatTemplate(ATTACH_UPLOAD_FAILED_TEMPLATE, filename);

    if (!(await this.isFileAllowed(resolved))) {
      return uploadFailedMarker;
    }

    let fileSize = 0;
    try {
      fileSize = (await stat(resolved)).size;
    } catch {
      return uploadFailedMarker;
    }
    if (options.limitBytes <= 0 || fileSize > options.limitBytes) {
      return formatTemplate(ATTACH_TOO_LARGE_TEMPLATE, filename);
    }

    const mime = guessMimeType(filename);
    let uploadResult: unknown;
    try {
      uploadResult = await this.client.upload({
        dataProvider: createReadStream(resolved),
        contentType: mime,
        filename,
        filesize: fileSize,
        encrypt: this.config.e2eeEnabled && this.isEncryptedRoom(options.roomId),
      });
    } catch {
      return uploadFailedMarker;
    }

    const normalized = normalizeUploadResult(uploadResult);
    if (!normalized) {
      return uploadFailedMarker;
    }

    const content = buildOutboundAttachmentContent({
      filename,
      mime,
      sizeBytes: fileSize,
      contentUri: normalized.contentUri,
      ...(normalized.encryptionInfo ? { encryptionInfo: normalized.encryptionInfo } : {}),
    });
    if (options.relatesTo) {
      content['m.relates_to'] = options.relatesTo;
    }

    try {
      await this.sendRoomContent(options.roomId, content);
    } catch {
      return uploadFailedMarker;
    }
    return null;
  }

  /**
   * 解析上游 thread metadata 并转换为 Matrix `m.relates_to`。
   */
  protected buildThreadRelatesTo(metadata: Record<string, unknown>): Record<string, unknown> | null {
    const rootId = metadata.thread_root_event_id;
    const replyTo = metadata.thread_reply_to_event_id ?? metadata.event_id;
    if (typeof rootId !== 'string' || !rootId || typeof replyTo !== 'string' || !replyTo) {
      return null;
    }
    return {
      rel_type: 'm.thread',
      event_id: rootId,
      'm.in_reply_to': {
        event_id: replyTo,
      },
      is_falling_back: true,
    };
  }

  /**
   * 收集可上传的出站媒体路径，并做去重。
   */
  protected collectOutboundMediaCandidates(media: string[]): string[] {
    const seen = new Set<string>();
    const candidates: string[] = [];
    for (const item of media) {
      if (typeof item !== 'string' || !item.trim()) {
        continue;
      }
      const resolved = path.resolve(item.trim());
      if (seen.has(resolved)) {
        continue;
      }
      seen.add(resolved);
      candidates.push(resolved);
    }
    return candidates;
  }

  /**
   * 判断当前房间是否为 E2EE 房间。
   */
  protected isEncryptedRoom(roomId: string): boolean {
    return Boolean(this.client?.rooms?.[roomId]?.encrypted);
  }

  /**
   * 统一记录 Matrix 错误响应。
   */
  protected logResponseError(label: string, response: unknown): void {
    const record = asRecord(response);
    const code = typeof record.status_code === 'string' ? record.status_code : undefined;
    const softLogout = record.soft_logout === true;
    const log = code && MATRIX_AUTH_ERROR_CODES.has(code) || softLogout ? logError : logWarn;
    log({
      module: 'channels.matrix',
      action: `${label}_failed`,
      errorType: typeof response === 'object' && response !== null && 'name' in response ? String((response as { name: unknown }).name) : 'MatrixError',
      detail: stringifyForLog(response),
    });
  }

  /**
   * 执行 Matrix sync 循环。
   */
  protected async runSyncLoop(): Promise<void> {
    if (!this.client?.syncForever) {
      return;
    }
    while (this.isRunning()) {
      try {
        await this.client.syncForever({
          timeoutMs: 30_000,
          fullState: true,
        });
        // 真实 Matrix sync 通常会阻塞；测试桩若立即返回，这里让出事件循环避免忙等。
        await this.sleepImpl(50);
      } catch {
        if (!this.isRunning()) {
          break;
        }
        await this.sleepImpl(2000);
      }
    }
  }

  /**
   * 判断消息是否来自私聊房间。
   */
  protected isDirectRoom(room: MatrixRoomLike): boolean {
    return typeof room.memberCount === 'number' && room.memberCount <= 2;
  }

  /**
   * 判断 bot 是否被 @ 或 room mention 命中。
   */
  protected isBotMentioned(event: MatrixMessageEventLike): boolean {
    const content = this.eventSourceContent(event);
    const mentions = asRecord(content['m.mentions']);
    const rawUserIds = mentions.user_ids;
    if (Array.isArray(rawUserIds) && rawUserIds.some((item) => item === this.config.userId)) {
      return true;
    }
    return this.config.allowRoomMentions && mentions.room === true;
  }

  /**
   * 应用 Matrix 群组策略。
   */
  protected shouldProcessMessage(room: MatrixRoomLike, event: MatrixMessageEventLike): boolean {
    if (!this.isAllowedSender(event.sender)) {
      return false;
    }
    if (this.isDirectRoom(room)) {
      return true;
    }
    if (this.config.groupPolicy === 'open') {
      return true;
    }
    if (this.config.groupPolicy === 'allowlist') {
      return this.config.groupAllowFrom.includes(room.roomId);
    }
    if (this.config.groupPolicy === 'mention') {
      return this.isBotMentioned(event);
    }
    return false;
  }

  /**
   * 提取通用 metadata。
   */
  protected baseMetadata(room: MatrixRoomLike, event: MatrixMessageEventLike): Record<string, unknown> {
    const metadata: Record<string, unknown> = {
      room: room.displayName ?? room.roomId,
    };
    if (typeof event.eventId === 'string' && event.eventId) {
      metadata.event_id = event.eventId;
    }
    const threadMetadata = this.threadMetadata(event);
    if (threadMetadata) {
      Object.assign(metadata, threadMetadata);
    }
    return metadata;
  }

  /**
   * 下载并持久化 Matrix 附件。
   */
  protected async fetchMediaAttachment(event: MatrixMessageEventLike): Promise<{
    attachment: MatrixAttachmentMetadata | null;
    marker: string;
  }> {
    const attachmentType = this.eventAttachmentType(event);
    const mime = this.eventMime(event);
    const filename = this.eventFilename(event, attachmentType);
    const mxcUrl = typeof event.url === 'string' ? event.url : '';
    const failedMarker = formatTemplate(ATTACH_DOWNLOAD_FAILED_TEMPLATE, filename);
    if (!mxcUrl.startsWith('mxc://')) {
      return { attachment: null, marker: failedMarker };
    }

    const limitBytes = await this.effectiveMediaLimitBytes();
    const declaredSize = this.eventDeclaredSizeBytes(event);
    if (declaredSize !== null && (limitBytes <= 0 || declaredSize > limitBytes)) {
      return { attachment: null, marker: formatTemplate(ATTACH_TOO_LARGE_TEMPLATE, filename) };
    }

    const downloaded = await this.downloadMediaBytes(mxcUrl);
    if (!downloaded) {
      return { attachment: null, marker: failedMarker };
    }

    let data: Uint8Array | null = downloaded;
    const encrypted = this.isEncryptedMediaEvent(event);
    if (encrypted) {
      data = this.decryptMediaBytes(event, downloaded);
      if (!data) {
        return { attachment: null, marker: failedMarker };
      }
    }

    if (limitBytes <= 0 || data.byteLength > limitBytes) {
      return { attachment: null, marker: formatTemplate(ATTACH_TOO_LARGE_TEMPLATE, filename) };
    }

    const targetPath = this.buildAttachmentPath(event, attachmentType, filename, mime);
    try {
      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, data);
    } catch {
      return { attachment: null, marker: failedMarker };
    }

    const attachment: MatrixAttachmentMetadata = {
      type: attachmentType,
      filename,
      event_id: typeof event.eventId === 'string' ? event.eventId : '',
      encrypted,
      size_bytes: data.byteLength,
      path: targetPath,
      mxc_url: mxcUrl,
    };
    if (mime) {
      attachment.mime = mime;
    }
    return {
      attachment,
      marker: formatTemplate(ATTACH_MARKER_TEMPLATE, targetPath),
    };
  }

  /**
   * 读取附件字节内容。
   */
  protected async downloadMediaBytes(mxcUrl: string): Promise<Uint8Array | null> {
    const response = await this.client?.download?.({ mxc: mxcUrl });
    if (!response || response instanceof DownloadError) {
      return null;
    }
    if (response instanceof MemoryDownloadResponse) {
      return response.body;
    }
    if (response instanceof Uint8Array) {
      return response;
    }
    if (Buffer.isBuffer(response)) {
      return response;
    }

    const record = asRecord(response);
    const body = record.body;
    if (body instanceof Uint8Array) {
      return body;
    }
    if (Buffer.isBuffer(body)) {
      return body;
    }
    if (typeof body === 'string') {
      try {
        return await readFile(body);
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * 解密 E2EE 附件字节内容。
   */
  protected decryptMediaBytes(event: MatrixMessageEventLike, ciphertext: Uint8Array): Uint8Array | null {
    if (!this.decryptAttachmentImpl) {
      return null;
    }

    const key = asRecord(event.key).k;
    const sha256 = asRecord(event.hashes).sha256;
    const iv = event.iv;
    if (typeof key !== 'string' || typeof sha256 !== 'string' || typeof iv !== 'string') {
      return null;
    }

    try {
      return this.decryptAttachmentImpl(ciphertext, key, sha256, iv);
    } catch {
      return null;
    }
  }

  /**
   * 计算有效媒体大小限制。
   */
  protected async effectiveMediaLimitBytes(): Promise<number> {
    const localLimit = Math.max(0, this.config.maxMediaBytes);
    const serverLimit = await this.resolveServerUploadLimitBytes();
    if (serverLimit === null) {
      return localLimit;
    }
    if (localLimit === 0) {
      return 0;
    }
    return Math.min(localLimit, serverLimit);
  }

  /**
   * 查询 homeserver 上传限制，生命周期内只查一次。
   */
  protected async resolveServerUploadLimitBytes(): Promise<number | null> {
    if (this.serverUploadLimitChecked) {
      return this.serverUploadLimitBytes;
    }
    this.serverUploadLimitChecked = true;

    const response = await this.client?.contentRepositoryConfig?.();
    const record = asRecord(response);
    const uploadSize = record.upload_size;
    if (typeof uploadSize === 'number' && Number.isFinite(uploadSize) && uploadSize > 0) {
      this.serverUploadLimitBytes = uploadSize;
      return uploadSize;
    }
    return null;
  }

  /**
   * 判断路径是否可从当前进程读取并允许上传。
   */
  protected async isFileAllowed(filePath: string): Promise<boolean> {
    if (this.restrictToWorkspace && this.workspacePath) {
      const relativePath = path.relative(this.workspacePath, filePath);
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        return false;
      }
    }

    try {
      return (await stat(filePath)).isFile();
    } catch {
      return false;
    }
  }

  /**
   * 将附件路径与 metadata 对齐为统一媒体项。
   */
  protected toChannelMediaItems(mediaPaths: string[] | undefined, attachments: unknown): ChannelMediaItem[] {
    if (!mediaPaths || mediaPaths.length === 0) {
      return [];
    }
    const attachmentList = Array.isArray(attachments) ? attachments.map((item) => asRecord(item)) : [];
    return mediaPaths.map((mediaPath, index) => {
      const attachment = attachmentList[index] ?? {};
      const type = attachment.type;
      const sizeBytes = attachment.size_bytes;
      const item: ChannelMediaItem = {
        type: type === 'image' || type === 'audio' || type === 'file' ? type : 'attachment',
        path: mediaPath,
        name: typeof attachment.filename === 'string' ? attachment.filename : path.basename(mediaPath),
      };
      if (typeof sizeBytes === 'number') {
        item.sizeBytes = sizeBytes;
      }
      return item;
    });
  }

  /**
   * 解析事件里的线程信息。
   */
  protected threadMetadata(event: MatrixMessageEventLike): Record<string, string> | null {
    const rootId = this.eventThreadRootId(event);
    if (!rootId) {
      return null;
    }
    const metadata: Record<string, string> = {
      thread_root_event_id: rootId,
    };
    if (typeof event.eventId === 'string' && event.eventId) {
      metadata.thread_reply_to_event_id = event.eventId;
    }
    return metadata;
  }

  /**
   * 获取事件 `source.content`。
   */
  protected eventSourceContent(event: MatrixMessageEventLike): Record<string, unknown> {
    return asRecord(asRecord(event.source).content);
  }

  /**
   * 提取线程根消息 ID。
   */
  protected eventThreadRootId(event: MatrixMessageEventLike): string | null {
    const relatesTo = asRecord(this.eventSourceContent(event)['m.relates_to']);
    if (relatesTo.rel_type !== 'm.thread') {
      return null;
    }
    return typeof relatesTo.event_id === 'string' && relatesTo.event_id ? relatesTo.event_id : null;
  }

  /**
   * 判断事件是否是加密附件事件。
   */
  protected isEncryptedMediaEvent(event: MatrixMessageEventLike): boolean {
    return typeof event.iv === 'string' && isRecord(event.key) && isRecord(event.hashes);
  }

  /**
   * 获取事件声明的媒体类型。
   */
  protected eventAttachmentType(event: MatrixMessageEventLike): ChannelMediaItem['type'] {
    const msgtype = this.eventSourceContent(event).msgtype;
    if (typeof msgtype === 'string' && msgtype in MATRIX_MSGTYPE_MAP) {
      return MATRIX_MSGTYPE_MAP[msgtype] ?? 'file';
    }
    return 'file';
  }

  /**
   * 获取事件声明的媒体大小。
   */
  protected eventDeclaredSizeBytes(event: MatrixMessageEventLike): number | null {
    const info = asRecord(this.eventSourceContent(event).info);
    return typeof info.size === 'number' && Number.isFinite(info.size) && info.size >= 0 ? info.size : null;
  }

  /**
   * 获取事件声明的 MIME。
   */
  protected eventMime(event: MatrixMessageEventLike): string | null {
    const info = asRecord(this.eventSourceContent(event).info);
    if (typeof info.mimetype === 'string' && info.mimetype) {
      return info.mimetype;
    }
    return typeof event.mimetype === 'string' && event.mimetype ? event.mimetype : null;
  }

  /**
   * 生成附件文件名。
   */
  protected eventFilename(event: MatrixMessageEventLike, fallbackType: ChannelMediaItem['type']): string {
    if (typeof event.body === 'string' && event.body.trim()) {
      const candidate = safeFilename(path.basename(event.body.trim()));
      if (candidate) {
        return candidate;
      }
    }
    return fallbackType === 'file' ? DEFAULT_ATTACHMENT_NAME : fallbackType;
  }

  /**
   * 生成落盘附件路径。
   */
  protected buildAttachmentPath(
    event: MatrixMessageEventLike,
    attachmentType: ChannelMediaItem['type'],
    filename: string,
    mime: string | null,
  ): string {
    let safeName = safeFilename(path.basename(filename)) || DEFAULT_ATTACHMENT_NAME;
    let extension = path.extname(safeName);
    if (!extension && mime && EXTENSION_BY_MIME[mime]) {
      extension = EXTENSION_BY_MIME[mime];
      safeName = `${safeName}${extension}`;
    }

    const stem = path.basename(safeName, extension).slice(0, 72) || attachmentType;
    const eventPrefix = safeFilename((event.eventId ?? 'evt').replace(/^\$+/, '')).slice(0, 24) || 'evt';
    return path.join(this.mediaDir, `${eventPrefix}_${stem}${extension.slice(0, 16)}`);
  }
}

/**
 * 构建 Matrix 文本消息内容。
 */
function buildOutboundAttachmentContent(options: {
  filename: string;
  mime: string;
  sizeBytes: number;
  contentUri: string;
  encryptionInfo?: Record<string, unknown>;
}): Record<string, unknown> {
  const prefix = options.mime.split('/')[0] ?? 'application';
  const msgtype = prefix === 'image' ? 'm.image' : prefix === 'audio' ? 'm.audio' : prefix === 'video' ? 'm.video' : 'm.file';
  const content: Record<string, unknown> = {
    msgtype,
    body: options.filename,
    filename: options.filename,
    info: {
      mimetype: options.mime,
      size: options.sizeBytes,
    },
    'm.mentions': {},
  };
  if (options.encryptionInfo) {
    content.file = {
      ...options.encryptionInfo,
      url: options.contentUri,
    };
  } else {
    content.url = options.contentUri;
  }
  return content;
}

/**
 * 将上传结果归一化为统一结构。
 */
function normalizeUploadResult(result: unknown): MatrixUploadSuccess | null {
  if (result instanceof UploadError) {
    return null;
  }

  if (Array.isArray(result)) {
    const response = asRecord(result[0]);
    const contentUri = response.content_uri ?? response.contentUri;
    if (typeof contentUri !== 'string' || !contentUri.startsWith('mxc://')) {
      return null;
    }
    const encryptionInfo = isRecord(result[1]) ? result[1] : undefined;
    return encryptionInfo
      ? {
          contentUri,
          encryptionInfo,
        }
      : {
          contentUri,
        };
  }

  const record = asRecord(result);
  const contentUri = record.content_uri ?? record.contentUri;
  if (typeof contentUri !== 'string' || !contentUri.startsWith('mxc://')) {
    return null;
  }
  return {
    contentUri,
  };
}

/**
 * 将 Markdown block 结构渲染为基础 HTML。
 */
function renderMarkdownBlocks(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const htmlParts: string[] = [];

  for (let index = 0; index < lines.length; ) {
    const currentLine = lines[index] ?? '';
    const trimmed = currentLine.trim();
    if (!trimmed) {
      index += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 1;
      htmlParts.push(`<h${level}>${renderInlineMarkdown(headingMatch[2] ?? '')}</h${level}>`);
      index += 1;
      continue;
    }

    if (isTableHeaderLine(trimmed) && isTableDividerLine((lines[index + 1] ?? '').trim())) {
      const headerCells = splitTableRow(trimmed);
      const bodyRows: string[][] = [];
      index += 2;
      while (index < lines.length && isTableBodyLine((lines[index] ?? '').trim())) {
        bodyRows.push(splitTableRow((lines[index] ?? '').trim()));
        index += 1;
      }
      htmlParts.push(renderTable(headerCells, bodyRows));
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const listItems: string[] = [];
      while (index < lines.length) {
        const candidate = (lines[index] ?? '').trim();
        const listMatch = candidate.match(/^[-*]\s+(.+)$/);
        if (!listMatch) {
          break;
        }
        listItems.push(`<li>${renderInlineMarkdown(listMatch[1] ?? '')}</li>`);
        index += 1;
      }
      htmlParts.push(`<ul>${listItems.join('')}</ul>`);
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const candidate = (lines[index] ?? '').trim();
      if (!candidate) {
        break;
      }
      if (/^(#{1,6})\s+/.test(candidate)) {
        break;
      }
      if (/^[-*]\s+/.test(candidate)) {
        break;
      }
      if (isTableHeaderLine(candidate) && isTableDividerLine((lines[index + 1] ?? '').trim())) {
        break;
      }
      paragraphLines.push(candidate);
      index += 1;
    }
    htmlParts.push(`<p>${renderInlineMarkdown(paragraphLines.join(' '))}</p>`);
  }

  return htmlParts.join('');
}

/**
 * 渲染 Markdown 行内语法。
 */
function renderInlineMarkdown(input: string): string {
  let text = escapeHtml(input);
  const tokens: Array<{ key: string; html: string }> = [];
  const stash = (html: string): string => {
    const key = `__MATRIX_TOKEN_${tokens.length}__`;
    tokens.push({ key, html });
    return key;
  };

  text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, url: string) => {
    return stash(`<img src="${escapeAttribute(url)}" alt="${escapeAttribute(alt)}" />`);
  });
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, url: string) => {
    return stash(buildAnchorHtml(label, url));
  });
  text = text.replace(/\b((?:https?:\/\/|matrix:|mailto:)[^\s<]+)/g, (url: string) => {
    return stash(buildAnchorHtml(url, url));
  });
  text = text.replace(/([A-Za-z0-9])\^([^\^\n]+)\^/g, (_match, prefix: string, value: string) => {
    return `${prefix}${stash(`<sup>${escapeHtml(value)}</sup>`)}`;
  });
  text = text.replace(/([A-Za-z0-9])~([^~\n]+)~/g, (_match, prefix: string, value: string) => {
    return `${prefix}${stash(`<sub>${escapeHtml(value)}</sub>`)}`;
  });

  for (const token of tokens) {
    text = text.replaceAll(token.key, token.html);
  }
  return text;
}

/**
 * 生成表格 HTML。
 */
function renderTable(headerCells: string[], bodyRows: string[][]): string {
  const thead = `<thead><tr>${headerCells.map((cell) => `<th>${renderInlineMarkdown(cell)}</th>`).join('')}</tr></thead>`;
  const tbodyRows = bodyRows
    .map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdown(cell)}</td>`).join('')}</tr>`)
    .join('');
  return `<table>${thead}<tbody>${tbodyRows}</tbody></table>`;
}

/**
 * 构建锚点 HTML。
 */
function buildAnchorHtml(label: string, rawUrl: string): string {
  const href = escapeAttribute(rawUrl);
  const safeLabel = escapeHtml(label);
  return `<a href="${href}" rel="noopener noreferrer">${safeLabel}</a>`;
}

/**
 * 清洗 Matrix HTML，过滤危险标签与属性。
 */
function sanitizeMatrixHtml(input: string): string {
  let html = input
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\s+on[a-zA-Z-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/g, '');

  html = html.replace(/<([a-zA-Z0-9]+)([^>]*)>/g, (match, rawTag: string, rawAttributes: string) => {
    const tag = rawTag.toLowerCase();
    if (!MATRIX_ALLOWED_HTML_TAGS.has(tag)) {
      return '';
    }
    const attributes = sanitizeHtmlAttributes(tag, rawAttributes ?? '');
    const selfClosing = /\/>$/.test(match) || tag === 'img' || tag === 'br' || tag === 'hr';
    return selfClosing ? `<${tag}${attributes} />` : `<${tag}${attributes}>`;
  });
  html = html.replace(/<\/([a-zA-Z0-9]+)\s*>/g, (_match, rawTag: string) => {
    const tag = rawTag.toLowerCase();
    return MATRIX_ALLOWED_HTML_TAGS.has(tag) ? `</${tag}>` : '';
  });
  return html;
}

/**
 * 过滤单个标签的属性。
 */
function sanitizeHtmlAttributes(tag: string, rawAttributes: string): string {
  const allowed = MATRIX_ALLOWED_HTML_ATTRIBUTES[tag] ?? new Set<string>();
  const output: string[] = [];
  const attributePattern = /([a-zA-Z_:][a-zA-Z0-9_:\-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  let hasAnchorHref = false;

  while ((match = attributePattern.exec(rawAttributes)) !== null) {
    const name = (match[1] ?? '').toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!allowed.has(name) || name.startsWith('on')) {
      continue;
    }

    if (tag === 'a' && name === 'href') {
      if (!isAllowedAnchorHref(value)) {
        continue;
      }
      output.push(`href="${escapeAttribute(value)}"`);
      hasAnchorHref = true;
      continue;
    }

    if (tag === 'img' && name === 'src') {
      if (!value.toLowerCase().startsWith('mxc://')) {
        continue;
      }
      output.push(`src="${escapeAttribute(value)}"`);
      continue;
    }

    if (tag === 'code' && name === 'class') {
      const classes = value
        .split(/\s+/)
        .filter((item) => item.startsWith('language-') && !item.startsWith('language-_'));
      if (classes.length === 0) {
        continue;
      }
      output.push(`class="${escapeAttribute(classes.join(' '))}"`);
      continue;
    }

    output.push(`${name}="${escapeAttribute(value)}"`);
  }

  if (tag === 'a' && hasAnchorHref) {
    output.push('rel="noopener noreferrer"');
  }
  return output.length > 0 ? ` ${output.join(' ')}` : '';
}

/**
 * 判断链接 scheme 是否允许。
 */
function isAllowedAnchorHref(value: string): boolean {
  const normalized = value.toLowerCase();
  return (
    normalized.startsWith('https://') ||
    normalized.startsWith('http://') ||
    normalized.startsWith('matrix:') ||
    normalized.startsWith('mailto:')
  );
}

/**
 * 判断是否是表格头。
 */
function isTableHeaderLine(line: string): boolean {
  return line.includes('|');
}

/**
 * 判断是否是 Markdown 表格分隔行。
 */
function isTableDividerLine(line: string): boolean {
  if (!line || !line.includes('|')) {
    return false;
  }
  return splitTableRow(line).every((cell) => /^:?-{1,}:?$/.test(cell));
}

/**
 * 判断是否是表格数据行。
 */
function isTableBodyLine(line: string): boolean {
  return Boolean(line) && line.includes('|');
}

/**
 * 拆分 Markdown 表格行。
 */
function splitTableRow(line: string): string[] {
  return line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/**
 * 转义 HTML 文本。
 */
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * 转义 HTML 属性值。
 */
function escapeAttribute(value: string): string {
  return escapeHtml(value).replaceAll('`', '&#96;');
}

/**
 * 猜测文件 MIME。
 */
function guessMimeType(filename: string): string {
  const extension = path.extname(filename).toLowerCase();
  return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream';
}

/**
 * 判断未知值是否是普通对象。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 将未知值转为对象，避免到处写重复守卫。
 */
function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * 统一格式化日志 detail，避免出现 `[object Object]`。
 */
function stringifyForLog(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 套用简单模板字符串。
 */
function formatTemplate(template: string, value: string): string {
  return template.replace('{}', value);
}

/**
 * 默认 sleep 实现。
 */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
