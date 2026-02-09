import path from 'node:path';
import { readdir, unlink } from 'node:fs/promises';

import { ensureDir, pathExists, readUtf8File, writeUtf8File } from '../utils/fs.js';
import { logWarn } from '../utils/logger.js';
import { resolveSessionsDir, type PathResolveOptions } from '../utils/paths.js';
import type { SessionMessage, SessionMetadataLine, SessionSummary } from './types.js';

function nowIso(): string {
  return new Date().toISOString();
}

function safeFilename(name: string): string {
  const unsafe = /[<>:"/\\|?*]/g;
  return name.replace(unsafe, '_').trim();
}

/**
 * 单个会话实体；负责维护消息历史与时间戳。
 */
export class Session {
  key: string;
  messages: SessionMessage[];
  createdAt: Date;
  updatedAt: Date;
  metadata: Record<string, unknown>;

  /**
   * 创建会话对象。
   */
  constructor(params: {
    key: string;
    messages?: SessionMessage[];
    createdAt?: Date;
    updatedAt?: Date;
    metadata?: Record<string, unknown>;
  }) {
    this.key = params.key;
    this.messages = params.messages ?? [];
    this.createdAt = params.createdAt ?? new Date();
    this.updatedAt = params.updatedAt ?? new Date();
    this.metadata = params.metadata ?? {};
  }

  /**
   * 新增一条消息，并自动刷新更新时间。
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
   * 获取用于模型上下文的最近历史。
   */
  getHistory(maxMessages = 50): Array<{ role: string; content: string }> {
    const recent = this.messages.length > maxMessages ? this.messages.slice(-maxMessages) : this.messages;
    return recent.map((item) => ({ role: item.role, content: item.content }));
  }

  /**
   * 清空会话消息。
   */
  clear(): void {
    this.messages = [];
    this.updatedAt = new Date();
  }
}

/**
 * 会话持久化管理器；与上游 Python 的 JSONL 结构兼容。
 */
export class SessionManager {
  private readonly sessionsDir: string;
  private readonly cache = new Map<string, Session>();

  /**
   * 初始化会话管理器。
   */
  constructor(_workspacePath: string, options?: PathResolveOptions) {
    this.sessionsDir = resolveSessionsDir(options);
  }

  private async ensureSessionsDir(): Promise<void> {
    await ensureDir(this.sessionsDir);
  }

  private getSessionPath(key: string): string {
    const safeKey = safeFilename(key.replace(':', '_'));
    return path.join(this.sessionsDir, `${safeKey}.jsonl`);
  }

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
   */
  async load(key: string): Promise<Session | null> {
    await this.ensureSessionsDir();
    const sessionPath = this.getSessionPath(key);
    if (!(await pathExists(sessionPath))) {
      return null;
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
      const messages: SessionMessage[] = [];

      for (const line of lines) {
        const metaLine = this.parseMetadataLine(line);
        if (metaLine) {
          metadata = metaLine.metadata ?? {};
          createdAt = metaLine.created_at ? new Date(metaLine.created_at) : new Date();
          updatedAt = metaLine.updated_at ? new Date(metaLine.updated_at) : createdAt;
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
   */
  async save(session: Session): Promise<void> {
    await this.ensureSessionsDir();
    const sessionPath = this.getSessionPath(session.key);

    const metadataLine: SessionMetadataLine = {
      _type: 'metadata',
      created_at: session.createdAt.toISOString(),
      updated_at: session.updatedAt.toISOString(),
      metadata: session.metadata,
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
        const parsed = JSON.parse(firstLine) as { _type?: string; created_at?: string; updated_at?: string };
        if (parsed._type !== 'metadata') {
          continue;
        }
        summaries.push({
          key: entry.name.replace(/\.jsonl$/, '').replaceAll('_', ':'),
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
