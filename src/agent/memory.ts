import path from 'node:path';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

import type { LiteLLMProvider } from '../providers/litellm-provider.js';
import type { OpenAICompatMessage, OpenAICompatTool } from '../providers/types.js';
import { ensureDir, pathExists } from '../utils/fs.js';
import { estimateMessageTokens, estimatePromptTokensChain } from '../utils/helpers.js';
import { logInfo, logWarn } from '../utils/logger.js';
import type { Session, SessionManager } from '../session/manager.js';

interface SaveMemoryArgs {
  history_entry?: unknown;
  memory_update?: unknown;
}

interface BuildMessagesInput {
  history: Array<{
    role: string;
    content: string;
    name?: string;
    tool_call_id?: string;
    tool_calls?: unknown[];
    reasoning_content?: string;
    thinking_blocks?: Array<Record<string, unknown>>;
  }>;
  sessionKey: string;
}

/**
 * save_memory 工具定义。
 *
 * 说明：
 * 1. 该工具不暴露给用户侧普通工具集，只用于记忆归档内部回合。
 * 2. 与上游保持同名，便于不同 provider 的 tool-call 结构复用。
 */
const SAVE_MEMORY_TOOL: OpenAICompatTool[] = [
  {
    type: 'function',
    function: {
      name: 'save_memory',
      description: 'Persist conversation consolidation into long-term memory and history log.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          history_entry: {
            type: 'string',
            description:
              'A paragraph summarizing key events, decisions, or topics. Start with [YYYY-MM-DD HH:MM].',
          },
          memory_update: {
            type: 'string',
            description: 'The updated MEMORY.md content after incorporating new durable facts.',
          },
        },
      },
    },
  },
];

const TOOL_CHOICE_UNSUPPORTED_MARKERS = [
  'tool_choice',
  'toolchoice',
  'does not support',
  'should be ["none", "auto"]',
] as const;

/**
 * 将任意 save_memory 参数归一化为对象。
 */
function normalizeSaveMemoryArgs(raw: unknown): SaveMemoryArgs | null {
  let value = raw;

  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }

  if (Array.isArray(value)) {
    const first = value[0];
    return first && typeof first === 'object' && !Array.isArray(first) ? (first as SaveMemoryArgs) : null;
  }

  return value && typeof value === 'object' && !Array.isArray(value) ? (value as SaveMemoryArgs) : null;
}

/**
 * 判断 provider 错误是否由“强制 tool_choice 不被支持”导致。
 */
function isToolChoiceUnsupportedError(content: string | null | undefined): boolean {
  const normalized = (content ?? '').toLowerCase();
  return TOOL_CHOICE_UNSUPPORTED_MARKERS.some((marker) => normalized.includes(marker));
}

/**
 * 将任意值收敛为可写入文本文件的字符串。
 */
function ensureText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Agent 持久化记忆存储。
 *
 * 设计目标：
 * 1. 保留现有 `MEMORY.md` + 每日记忆接口，兼容已存在的 TS 测试与教学场景。
 * 2. 补齐上游 `HISTORY.md` 归档语义，为 token-based consolidation 提供落盘目标。
 */
export class MemoryStore {
  private static readonly MAX_FAILURES_BEFORE_RAW_ARCHIVE = 3;

  private readonly workspacePath: string;
  private readonly memoryDir: string;
  private readonly memoryFile: string;
  private readonly historyFile: string;
  private consecutiveFailures = 0;

  /**
   * 初始化记忆存储。
   */
  constructor(workspacePath: string) {
    this.workspacePath = workspacePath;
    this.memoryDir = path.join(this.workspacePath, 'memory');
    this.memoryFile = path.join(this.memoryDir, 'MEMORY.md');
    this.historyFile = path.join(this.memoryDir, 'HISTORY.md');
  }

  /**
   * 获取今天日期（YYYY-MM-DD）。
   */
  private todayDate(): string {
    return new Date().toISOString().slice(0, 10);
  }

  /**
   * 获取某一天对应的记忆文件路径。
   */
  getDayFile(date = this.todayDate()): string {
    return path.join(this.memoryDir, `${date}.md`);
  }

  /**
   * 读取当天记忆内容。
   */
  async readToday(): Promise<string> {
    await ensureDir(this.memoryDir);
    const todayFile = this.getDayFile();
    if (!(await pathExists(todayFile))) {
      return '';
    }
    return readFileSync(todayFile, 'utf8');
  }

  /**
   * 追加写入当天记忆。
   */
  async appendToday(content: string): Promise<void> {
    await ensureDir(this.memoryDir);
    const todayFile = this.getDayFile();
    if (!(await pathExists(todayFile))) {
      const normalized = `# ${this.todayDate()}\n\n${content}`.trimEnd() + '\n';
      writeFileSync(todayFile, normalized, 'utf8');
      return;
    }
    const existing = readFileSync(todayFile, 'utf8').trimEnd();
    const merged = `${existing}\n\n${content}`.trimEnd() + '\n';
    writeFileSync(todayFile, merged, 'utf8');
  }

  /**
   * 读取长期记忆（MEMORY.md）。
   */
  async readLongTerm(): Promise<string> {
    await ensureDir(this.memoryDir);
    if (!(await pathExists(this.memoryFile))) {
      return '';
    }
    return readFileSync(this.memoryFile, 'utf8');
  }

  /**
   * 覆写长期记忆（MEMORY.md）。
   */
  async writeLongTerm(content: string): Promise<void> {
    await ensureDir(this.memoryDir);
    writeFileSync(this.memoryFile, content, 'utf8');
  }

  /**
   * 读取归档历史（HISTORY.md）。
   */
  async readHistory(): Promise<string> {
    await ensureDir(this.memoryDir);
    if (!(await pathExists(this.historyFile))) {
      return '';
    }
    return readFileSync(this.historyFile, 'utf8');
  }

  /**
   * 追加写入 HISTORY.md。
   */
  async appendHistory(entry: string): Promise<void> {
    await ensureDir(this.memoryDir);
    const existing = (await this.readHistory()).trimEnd();
    const next = existing ? `${existing}\n${entry.trim()}` : entry.trim();
    writeFileSync(this.historyFile, `${next}\n`, 'utf8');
  }

  /**
   * 获取最近 N 天记忆内容拼接结果（按日期倒序）。
   */
  async getRecentMemories(days = 7): Promise<string> {
    await ensureDir(this.memoryDir);
    const pieces: string[] = [];

    for (let i = 0; i < days; i += 1) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const dateKey = date.toISOString().slice(0, 10);
      const filePath = this.getDayFile(dateKey);
      if (await pathExists(filePath)) {
        pieces.push(readFileSync(filePath, 'utf8'));
      }
    }

    return pieces.join('\n\n---\n\n');
  }

  /**
   * 列出全部日记记忆文件（按日期倒序）。
   */
  async listMemoryFiles(): Promise<string[]> {
    await ensureDir(this.memoryDir);
    const files = readdirSync(this.memoryDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^\d{4}-\d{2}-\d{2}\.md$/.test(entry.name))
      .map((entry) => path.join(this.memoryDir, entry.name));
    files.sort((a, b) => b.localeCompare(a));
    return files;
  }

  /**
   * 生成可注入 system prompt 的记忆上下文。
   */
  async getMemoryContext(): Promise<string> {
    const blocks: string[] = [];
    const longTerm = (await this.readLongTerm()).trim();
    if (longTerm.length > 0) {
      blocks.push(`## Long-term Memory\n${longTerm}`);
    }
    const today = (await this.readToday()).trim();
    if (today.length > 0) {
      blocks.push(`## Today's Notes\n${today}`);
    }
    return blocks.join('\n\n');
  }

  /**
   * 将一组会话消息格式化为归档提示文本。
   */
  private formatMessages(messages: Array<Record<string, unknown>>): string {
    const lines: string[] = [];
    for (const message of messages) {
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (!content) {
        continue;
      }
      lines.push(`[${String(message.timestamp ?? '?').slice(0, 16)}] ${String(message.role ?? 'unknown').toUpperCase()}: ${content}`);
    }
    return lines.join('\n');
  }

  /**
   * 生成原始归档使用的本地时间戳。
   */
  private formatArchiveTimestamp(date = new Date()): string {
    const year = date.getFullYear();
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');
    const hours = `${date.getHours()}`.padStart(2, '0');
    const minutes = `${date.getMinutes()}`.padStart(2, '0');
    return `${year}-${month}-${day} ${hours}:${minutes}`;
  }

  /**
   * 连续失败达到阈值后，直接把原始消息归档到 HISTORY.md。
   *
   * 为什么需要兜底：
   * 1. 某些 provider 会持续返回无效 tool 调用或残缺 payload。
   * 2. 若一直返回 false，旧对话会永久卡在上下文窗口里，导致会话无法继续收缩。
   */
  private async failOrRawArchive(messages: Array<Record<string, unknown>>): Promise<boolean> {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures < MemoryStore.MAX_FAILURES_BEFORE_RAW_ARCHIVE) {
      return false;
    }

    const timestamp = this.formatArchiveTimestamp();
    await this.appendHistory(`[${timestamp}] [RAW] ${messages.length} messages\n${this.formatMessages(messages)}`);
    this.consecutiveFailures = 0;
    logWarn({
      module: 'agent.memory',
      action: 'consolidation_raw_archive',
      detail: `messages=${messages.length}`,
    });
    return true;
  }

  /**
   * 将旧消息片段归档进 `MEMORY.md` 与 `HISTORY.md`。
   */
  async consolidate(
    messages: Array<Record<string, unknown>>,
    provider: LiteLLMProvider,
    model: string,
  ): Promise<boolean> {
    if (messages.length === 0) {
      return true;
    }

    const currentMemory = await this.readLongTerm();
    const prompt = [
      'Process this conversation and call the save_memory tool with your consolidation.',
      '',
      '## Current MEMORY.md',
      currentMemory || '(empty)',
      '',
      '## Conversation to Process',
      this.formatMessages(messages),
    ].join('\n');

    try {
      const forcedToolChoice = {
        type: 'function' as const,
        function: {
          name: 'save_memory',
        },
      };
      let response = await provider.chatWithRetry({
        model,
        messages: [
          {
            role: 'system',
            content:
              'You are a memory consolidation agent. Call the save_memory tool with your consolidation of the conversation.',
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
        tools: SAVE_MEMORY_TOOL,
        toolChoice: forcedToolChoice,
      });

      // 某些 provider 还不支持“强制调用指定工具”，需要退回 auto 才能继续完成归档。
      if (response.finishReason === 'error' && isToolChoiceUnsupportedError(response.content)) {
        logWarn({
          module: 'agent.memory',
          action: 'consolidation_tool_choice_fallback',
          detail: 'toolChoice=function:save_memory fallback=auto',
        });
        response = await provider.chatWithRetry({
          model,
          messages: [
            {
              role: 'system',
              content:
                'You are a memory consolidation agent. Call the save_memory tool with your consolidation of the conversation.',
            },
            {
              role: 'user',
              content: prompt,
            },
          ],
          tools: SAVE_MEMORY_TOOL,
          toolChoice: 'auto',
        });
      }

      const saveMemoryCall = response.toolCalls.find((item) => item.name === 'save_memory');
      if (!saveMemoryCall) {
        const preview = (response.content ?? '').replace(/\s+/g, ' ').slice(0, 200);
        logWarn({
          module: 'agent.memory',
          action: 'consolidation_missing_tool_call',
          detail: `finishReason=${response.finishReason ?? 'unknown'} contentLength=${response.content.length} preview=${preview}`,
        });
        return await this.failOrRawArchive(messages);
      }

      const args = normalizeSaveMemoryArgs(saveMemoryCall.arguments);
      if (!args) {
        logWarn({
          module: 'agent.memory',
          action: 'consolidation_invalid_args',
        });
        return await this.failOrRawArchive(messages);
      }

      if (!Object.prototype.hasOwnProperty.call(args, 'history_entry') || !Object.prototype.hasOwnProperty.call(args, 'memory_update')) {
        logWarn({
          module: 'agent.memory',
          action: 'consolidation_missing_required_fields',
        });
        return await this.failOrRawArchive(messages);
      }

      if (args.history_entry == null || args.memory_update == null) {
        logWarn({
          module: 'agent.memory',
          action: 'consolidation_null_required_fields',
        });
        return await this.failOrRawArchive(messages);
      }

      const normalizedHistoryEntry = ensureText(args.history_entry).trim();
      if (!normalizedHistoryEntry) {
        logWarn({
          module: 'agent.memory',
          action: 'consolidation_empty_history_entry',
        });
        return await this.failOrRawArchive(messages);
      }

      await this.appendHistory(normalizedHistoryEntry);

      const updatedMemory = ensureText(args.memory_update);
      if (updatedMemory !== currentMemory) {
        await this.writeLongTerm(updatedMemory);
      }

      this.consecutiveFailures = 0;

      logInfo({
        module: 'agent.memory',
        action: 'consolidation_completed',
        detail: `messages=${messages.length}`,
      });
      return true;
    } catch (error) {
      logWarn({
        module: 'agent.memory',
        action: 'consolidation_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      return await this.failOrRawArchive(messages);
    }
  }
}

/**
 * Token 窗口驱动的会话归档器。
 *
 * 说明：
 * 1. 仅在 prompt 估算超出 `contextWindowTokens` 时触发。
 * 2. 归档边界必须落在 user turn 上，避免截断不完整的 tool 回合。
 */
export class MemoryConsolidator {
  private static readonly MAX_CONSOLIDATION_ROUNDS = 5;
  private static readonly MAX_ARCHIVE_ATTEMPTS = 3;

  private readonly memoryStore: MemoryStore;
  private readonly provider: LiteLLMProvider;
  private readonly model: string;
  private readonly sessions: SessionManager;
  private readonly contextWindowTokens: number;
  private readonly buildMessages: (input: BuildMessagesInput) => Promise<OpenAICompatMessage[]>;
  private readonly getToolDefinitions: () => OpenAICompatTool[];
  private readonly locks = new Map<string, Promise<void>>();

  /**
   * 创建 MemoryConsolidator。
   */
  constructor(options: {
    workspacePath: string;
    provider: LiteLLMProvider;
    model: string;
    sessions: SessionManager;
    contextWindowTokens: number;
    buildMessages: (input: BuildMessagesInput) => Promise<OpenAICompatMessage[]>;
    getToolDefinitions: () => OpenAICompatTool[];
  }) {
    this.memoryStore = new MemoryStore(options.workspacePath);
    this.provider = options.provider;
    this.model = options.model;
    this.sessions = options.sessions;
    this.contextWindowTokens = options.contextWindowTokens;
    this.buildMessages = options.buildMessages;
    this.getToolDefinitions = options.getToolDefinitions;
  }

  /**
   * 使用串行锁避免同一 session 重复归档。
   */
  private async withSessionLock<T>(sessionKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(sessionKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => current);
    this.locks.set(sessionKey, queued);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(sessionKey) === queued) {
        this.locks.delete(sessionKey);
      }
    }
  }

  /**
   * 估算当前会话进入模型前的 prompt token 数。
   */
  private async estimateSessionPromptTokens(session: Session): Promise<{ tokens: number; source: string }> {
    const messages = await this.buildMessages({
      history: session.getHistory(0),
      sessionKey: session.key,
    });
    return estimatePromptTokensChain(this.provider, messages, this.getToolDefinitions(), this.model);
  }

  /**
   * 选择一个安全的归档切分点。
   */
  private pickConsolidationBoundary(session: Session, tokensToRemove: number): { endIndex: number; removedTokens: number } | null {
    const start = session.lastConsolidated;
    if (start >= session.messages.length || tokensToRemove <= 0) {
      return null;
    }

    let removedTokens = 0;
    let lastBoundary: { endIndex: number; removedTokens: number } | null = null;

    for (let index = start; index < session.messages.length; index += 1) {
      const message = session.messages[index] as Record<string, unknown>;
      if (index > start && message.role === 'user') {
        lastBoundary = { endIndex: index, removedTokens };
        if (removedTokens >= tokensToRemove) {
          return lastBoundary;
        }
      }
      removedTokens += estimateMessageTokens(message);
    }

    return lastBoundary;
  }

  /**
   * 归档指定消息片段。
   */
  private async consolidateMessages(messages: Array<Record<string, unknown>>): Promise<boolean> {
    return await this.memoryStore.consolidate(messages, this.provider, this.model);
  }

  /**
   * 归档指定消息片段，必要时按上游语义重试到原始归档兜底。
   */
  async archiveMessages(messages: Array<Record<string, unknown>>): Promise<boolean> {
    if (messages.length === 0) {
      return true;
    }

    for (let attempt = 0; attempt < MemoryConsolidator.MAX_ARCHIVE_ATTEMPTS; attempt += 1) {
      if (await this.consolidateMessages(messages)) {
        return true;
      }
    }

    return true;
  }

  /**
   * 归档全部未归档尾部；用于 `/new` 类会话滚动场景。
   */
  async archiveUnconsolidated(session: Session): Promise<boolean> {
    return await this.withSessionLock(session.key, async () => {
      const snapshot = session.messages.slice(session.lastConsolidated) as Array<Record<string, unknown>>;
      if (snapshot.length === 0) {
        return true;
      }
      const ok = await this.archiveMessages(snapshot);
      if (ok) {
        session.lastConsolidated = session.messages.length;
        await this.sessions.save(session);
      }
      return ok;
    });
  }

  /**
   * 当 prompt 超过上下文窗口时，按 token 归档旧消息。
   */
  async maybeConsolidateByTokens(session: Session): Promise<void> {
    if (!session.messages.length || this.contextWindowTokens <= 0) {
      return;
    }

    await this.withSessionLock(session.key, async () => {
      const target = Math.max(1, Math.floor(this.contextWindowTokens / 2));
      let estimate = await this.estimateSessionPromptTokens(session);

      if (estimate.tokens <= 0 || estimate.tokens < this.contextWindowTokens) {
        return;
      }

      for (let round = 0; round < MemoryConsolidator.MAX_CONSOLIDATION_ROUNDS; round += 1) {
        if (estimate.tokens <= target) {
          return;
        }

        const boundary = this.pickConsolidationBoundary(session, Math.max(1, estimate.tokens - target));
        if (!boundary) {
          return;
        }

        const chunk = session.messages.slice(session.lastConsolidated, boundary.endIndex) as Array<Record<string, unknown>>;
        if (chunk.length === 0) {
          return;
        }

        logInfo({
          module: 'agent.memory',
          action: 'token_consolidation_round',
          sessionId: session.key,
          detail: `round=${round} tokens=${estimate.tokens}/${this.contextWindowTokens} source=${estimate.source} chunk=${chunk.length}`,
        });

        const ok = await this.consolidateMessages(chunk);
        if (!ok) {
          return;
        }

        session.lastConsolidated = boundary.endIndex;
        await this.sessions.save(session);
        estimate = await this.estimateSessionPromptTokens(session);
      }
    });
  }
}
