import path from 'node:path';
import { readdir, unlink } from 'node:fs/promises';

import { getLegacySessionsDir, getRuntimeSubdir } from '../config/paths.js';
import { ensureDir, pathExists, readUtf8File, writeUtf8File } from '../utils/fs.js';
import { logWarn } from '../utils/logger.js';
import { resolveSessionsDir, type PathResolveOptions } from '../utils/paths.js';
import type { SessionMessage, SessionMetadataLine, SessionSummary } from './types.js';

/**
 * 生成当前时间的 ISO 字符串。
 * 统一使用 ISO 格式可避免时区与序列化不一致问题。
 */
function nowIso(): string {
  return new Date().toISOString();
}

/**
 * 生成安全文件名。
 * 目的：避免不同系统下非法字符导致的写盘失败。
 */
function safeFilename(name: string): string {
  const unsafe = /[<>:"/\\|?*]/g;
  return name.replace(unsafe, '_').trim();
}

/**
 * 单个会话实体；负责维护消息历史与时间戳。
 *
 * 说明：
 * 1. Session 只负责内存态数据组织，不直接处理磁盘 IO。
 * 2. 持久化逻辑由 SessionManager 统一管理，便于后续替换存储后端。
 */
export class Session {
  key: string;
  messages: SessionMessage[];
  createdAt: Date;
  updatedAt: Date;
  metadata: Record<string, unknown>;
  lastConsolidated: number;

  /**
   * 创建会话对象。
   *
   * @param params 初始化参数（可传入历史消息和元数据）
   */
  constructor(params: {
    key: string;
    messages?: SessionMessage[];
    createdAt?: Date;
    updatedAt?: Date;
    metadata?: Record<string, unknown>;
    lastConsolidated?: number;
  }) {
    this.key = params.key;
    this.messages = params.messages ?? [];
    this.createdAt = params.createdAt ?? new Date();
    this.updatedAt = params.updatedAt ?? new Date();
    this.metadata = params.metadata ?? {};
    this.lastConsolidated = params.lastConsolidated ?? 0;
  }

  /**
   * 新增一条消息，并自动刷新更新时间。
   *
   * @param role 消息角色（user/assistant/tool/system）
   * @param content 消息文本内容
   * @param extra 额外字段（如工具调用信息、追踪字段）
   */
  addMessage(role: string, content: string, extra?: Record<string, unknown>): void {
    const message: SessionMessage = {
      role,
      content,
      timestamp: nowIso(),
      ...(extra ?? {}),
    };
    this.messages.push(message);
    this.updatedAt = new Date();
  }

  /**
   * 计算历史消息中第一个合法的 tool 回合起点。
   *
   * 为什么要这样做：
   * 1. 某些 provider 会拒绝“只有 tool 结果、没有对应 assistant tool_calls”的片段。
   * 2. 只有把不完整回合裁掉，才能保证后续 prompt 可重新送入模型。
   */
  static _findLegalStart(messages: SessionMessage[]): number {
    const declared = new Set<string>();
    let start = 0;

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]!;
      if (message.role === 'assistant') {
        for (const toolCall of (message.tool_calls as Array<Record<string, unknown>> | undefined) ?? []) {
          if (typeof toolCall.id === 'string' && toolCall.id.trim().length > 0) {
            declared.add(toolCall.id);
          }
        }
        continue;
      }

      if (message.role !== 'tool') {
        continue;
      }

      const toolCallId = typeof message.tool_call_id === 'string' ? message.tool_call_id : '';
      if (!toolCallId || declared.has(toolCallId)) {
        continue;
      }

      start = index + 1;
      declared.clear();
      for (const prev of messages.slice(start, index + 1)) {
        if (prev.role !== 'assistant') {
          continue;
        }
        for (const toolCall of (prev.tool_calls as Array<Record<string, unknown>> | undefined) ?? []) {
          if (typeof toolCall.id === 'string' && toolCall.id.trim().length > 0) {
            declared.add(toolCall.id);
          }
        }
      }
    }

    return start;
  }

  /**
   * 获取用于模型上下文的最近历史。
   *
   * @param maxMessages 最大返回条数；传入 `0` 表示返回全部未归档消息
   * @returns 对话所需历史；保留 tool_call 与 reasoning 字段，避免工具回合上下文断裂
   */
  getHistory(maxMessages = 500): Array<{
    role: string;
    content: string;
    name?: string;
    tool_call_id?: string;
    tool_calls?: unknown[];
    reasoning_content?: string;
    thinking_blocks?: Array<Record<string, unknown>>;
  }> {
    const unconsolidated = this.messages.slice(this.lastConsolidated);
    let recent =
      maxMessages > 0 && unconsolidated.length > maxMessages
        ? unconsolidated.slice(-maxMessages)
        : unconsolidated;

    // 对齐上游：若切片从 tool/assistant 开始，先裁掉前导非 user 消息，避免残缺工具回合。
    while (recent.length > 0 && recent[0]?.role !== 'user') {
      recent = recent.slice(1);
    }

    const legalStart = Session._findLegalStart(recent as SessionMessage[]);
    if (legalStart > 0) {
      recent = recent.slice(legalStart);
    }

    return recent.map((item) => {
      const historyItem: {
        role: string;
        content: string;
        name?: string;
        tool_call_id?: string;
        tool_calls?: unknown[];
        reasoning_content?: string;
        thinking_blocks?: Array<Record<string, unknown>>;
      } = {
        role: item.role,
        content: item.content,
      };

      if (typeof item.name === 'string' && item.name.trim().length > 0) {
        historyItem.name = item.name;
      }

      if (typeof item.tool_call_id === 'string' && item.tool_call_id.trim().length > 0) {
        historyItem.tool_call_id = item.tool_call_id;
      }

      if (Array.isArray(item.tool_calls)) {
        historyItem.tool_calls = item.tool_calls;
      }
      if (typeof item.reasoning_content === 'string') {
        historyItem.reasoning_content = item.reasoning_content;
      }
      if (Array.isArray(item.thinking_blocks)) {
        historyItem.thinking_blocks = item.thinking_blocks as Array<Record<string, unknown>>;
      }

      return historyItem;
    });
  }

  /**
   * 清空会话消息。
   * 常用于手动重置会话上下文。
   */
  clear(): void {
    this.messages = [];
    this.lastConsolidated = 0;
    this.updatedAt = new Date();
  }
}

/**
 * 会话持久化管理器；与上游 Python 的 JSONL 结构兼容。
 *
 * 文件格式约定：
 * 1. 第一行固定 metadata。
 * 2. 后续每行一条消息，按时间顺序追加。
 */
export class SessionManager {
  private readonly sessionsDir: string;
  private readonly legacySessionsDir: string | null;
  private readonly cache = new Map<string, Session>();

  /**
   * 初始化会话管理器。
   *
   * @param _workspacePath 预留参数，用于兼容历史构造签名
   * @param options 路径解析参数（可覆盖默认 ~/.nanobot 目录）
   */
  constructor(_workspacePath: string, options?: PathResolveOptions) {
    if (options) {
      this.sessionsDir = resolveSessionsDir(options);
      this.legacySessionsDir = null;
      return;
    }

    this.sessionsDir = getRuntimeSubdir('sessions');
    const legacy = getLegacySessionsDir();
    this.legacySessionsDir = legacy === this.sessionsDir ? null : legacy;
  }

  /**
   * 确保存储目录存在。
   */
  private async ensureSessionsDir(): Promise<void> {
    await ensureDir(this.sessionsDir);
  }

  /**
   * 从内存缓存中移除指定会话。
   *
   * 为什么要这样做：
   * 1. `/new` 语义要求重新从磁盘读取，而不是复用旧对象。
   * 2. 这样可以避免同一进程内的 Session 实例与磁盘内容不同步。
   */
  invalidate(key: string): void {
    this.cache.delete(key);
  }

  /**
   * 将业务 session key 映射为磁盘文件路径。
   * 示例：telegram:123 -> telegram_123.jsonl
   */
  private getSessionPath(key: string): string {
    const safeKey = safeFilename(key.replace(':', '_'));
    return path.join(this.sessionsDir, `${safeKey}.jsonl`);
  }

  /**
   * 获取历史全局会话文件路径（若启用迁移兜底）。
   */
  private getLegacySessionPath(key: string): string | null {
    if (!this.legacySessionsDir) {
      return null;
    }
    const safeKey = safeFilename(key.replace(':', '_'));
    return path.join(this.legacySessionsDir, `${safeKey}.jsonl`);
  }

  /**
   * 尝试解析 metadata 行。
   * 解析失败时返回 null，由上层继续按普通消息行处理。
   */
  private parseMetadataLine(line: string): SessionMetadataLine | null {
    try {
      const parsed = JSON.parse(line) as SessionMetadataLine;
      if (parsed && parsed._type === 'metadata') {
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  }

  /**
   * 按 key 获取会话；不存在时创建新会话。
   *
   * 该方法会优先命中进程内缓存，避免频繁读盘。
   */
  async getOrCreate(key: string): Promise<Session> {
    if (this.cache.has(key)) {
      return this.cache.get(key)!;
    }

    const loaded = await this.load(key);
    const session = loaded ?? new Session({ key });
    this.cache.set(key, session);
    return session;
  }

  /**
   * 从磁盘加载会话文件。
   *
   * 异常策略：
   * 1. 读取或解析失败时记录告警并返回 null。
   * 2. 由调用方决定是否创建空会话继续执行。
   */
  async load(key: string): Promise<Session | null> {
    await this.ensureSessionsDir();
    let sessionPath = this.getSessionPath(key);
    if (!(await pathExists(sessionPath))) {
      const legacyPath = this.getLegacySessionPath(key);
      if (!legacyPath || !(await pathExists(legacyPath))) {
        return null;
      }
      sessionPath = legacyPath;
    }

    try {
      const content = await readUtf8File(sessionPath);
      const lines = content
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

      let metadata: Record<string, unknown> = {};
      let createdAt = new Date();
      let updatedAt = new Date();
      let lastConsolidated = 0;
      const messages: SessionMessage[] = [];

      for (const line of lines) {
        const metaLine = this.parseMetadataLine(line);
        if (metaLine) {
          metadata = metaLine.metadata ?? {};
          createdAt = metaLine.created_at ? new Date(metaLine.created_at) : new Date();
          updatedAt = metaLine.updated_at ? new Date(metaLine.updated_at) : createdAt;
          lastConsolidated =
            typeof metaLine.last_consolidated === 'number' ? metaLine.last_consolidated : 0;
          continue;
        }
        const parsed = JSON.parse(line) as SessionMessage;
        messages.push(parsed);
      }

      return new Session({
        key,
        messages,
        metadata,
        createdAt,
        updatedAt,
        lastConsolidated,
      });
    } catch (error) {
      logWarn({
        module: 'session.manager',
        action: 'load_session_failed',
        sessionId: key,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      return null;
    }
  }

  /**
   * 将会话写回 JSONL 文件。
   *
   * 写入策略：
   * 1. 全量重写（metadata + messages），保证文件内容一致性。
   * 2. 写入后同步刷新内存缓存。
   */
  async save(session: Session): Promise<void> {
    await this.ensureSessionsDir();
    const sessionPath = this.getSessionPath(session.key);

    const metadataLine: SessionMetadataLine = {
      _type: 'metadata',
      key: session.key,
      created_at: session.createdAt.toISOString(),
      updated_at: session.updatedAt.toISOString(),
      metadata: session.metadata,
      last_consolidated: session.lastConsolidated,
    };

    const lines: string[] = [JSON.stringify(metadataLine)];
    for (const message of session.messages) {
      lines.push(JSON.stringify(message));
    }

    await writeUtf8File(sessionPath, `${lines.join('\n')}\n`);
    this.cache.set(session.key, session);
  }

  /**
   * 删除指定会话。
   *
   * @returns true 表示磁盘文件存在且已删除；false 表示文件本来不存在
   */
  async delete(key: string): Promise<boolean> {
    await this.ensureSessionsDir();
    const sessionPath = this.getSessionPath(key);
    this.cache.delete(key);

    if (!(await pathExists(sessionPath))) {
      return false;
    }
    await unlink(sessionPath);
    return true;
  }

  /**
   * 列出会话摘要并按更新时间倒序排序。
   *
   * 仅解析 metadata 行，避免读取全量历史造成性能浪费。
   */
  async listSessions(): Promise<SessionSummary[]> {
    await this.ensureSessionsDir();
    const entries = await readdir(this.sessionsDir, { withFileTypes: true });
    const summaries: SessionSummary[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) {
        continue;
      }
      const fullPath = path.join(this.sessionsDir, entry.name);
      try {
        const content = await readUtf8File(fullPath);
        const firstLine = content.split('\n')[0]?.trim();
        if (!firstLine) {
          continue;
        }
        const parsed = JSON.parse(firstLine) as SessionMetadataLine;
        if (parsed._type !== 'metadata') {
          continue;
        }
        summaries.push({
          key:
            typeof parsed.key === 'string' && parsed.key.trim().length > 0
              ? parsed.key
              : entry.name.replace(/\.jsonl$/, '').replaceAll('_', ':'),
          created_at: parsed.created_at,
          updated_at: parsed.updated_at,
          path: fullPath,
        });
      } catch {
        continue;
      }
    }

    return summaries.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  }
}
