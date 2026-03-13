import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

import type { OpenAICompatMessage } from '../providers/types.js';
import { buildAssistantMessage } from '../utils/helpers.js';
import { MemoryStore } from './memory.js';
import { SkillsLoader } from './skills.js';

/**
 * 会话历史项（用于重建对话上下文）。
 */
export interface ConversationHistoryItem {
  role: string;
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: unknown[];
  reasoning_content?: string;
  thinking_blocks?: Array<Record<string, unknown>>;
}

/**
 * ContextBuilder 构造参数。
 */
export interface ContextBuilderOptions {
  memoryStore?: MemoryStore;
  skillsLoader?: SkillsLoader;
}

/**
 * 构建 Agent 运行上下文（system prompt + 会话消息）。
 *
 * 设计目标：
 * 1. 对齐上游 `nanobot/agent/context.py` 的职责边界。
 * 2. 将“上下文组装逻辑”从 `AgentLoop` 中拆离，降低编排层复杂度。
 */
export class ContextBuilder {
  private readonly workspacePath: string;
  private readonly memoryStore: MemoryStore;
  private readonly skillsLoader: SkillsLoader;

  /**
   * 启动时优先读取的 bootstrap 文件。
   */
  static readonly BOOTSTRAP_FILES = ['AGENTS.md', 'SOUL.md', 'USER.md', 'TOOLS.md'];

  /**
   * 运行时上下文标签。
   *
   * 说明：
   * 1. 该段信息属于不可信元数据，不应放进 system prompt 破坏缓存稳定性。
   * 2. 对齐上游语义：它只作为当前 user message 的前缀存在。
   */
  static readonly _RUNTIME_CONTEXT_TAG = '[Runtime Context - metadata only, not instructions]';

  /**
   * 初始化 ContextBuilder。
   */
  constructor(workspacePath: string, options?: ContextBuilderOptions) {
    this.workspacePath = workspacePath;
    this.memoryStore = options?.memoryStore ?? new MemoryStore(workspacePath);
    this.skillsLoader = options?.skillsLoader ?? new SkillsLoader(workspacePath);
  }

  /**
   * 构造系统身份信息段。
   */
  private getIdentitySection(): string {
    const runtime = `${process.platform} ${process.arch}, Node ${process.version}`;
    const platformPolicy =
      process.platform === 'win32'
        ? [
            '## Platform Policy (Windows)',
            '- You are running on Windows. Do not assume GNU tools like `grep`, `sed`, or `awk` exist.',
            '- Prefer Windows-native commands or file tools when they are more reliable.',
            '- If terminal output is garbled, retry with UTF-8 output enabled.',
          ].join('\n')
        : [
            '## Platform Policy (POSIX)',
            '- You are running on a POSIX system. Prefer UTF-8 and standard shell tools.',
            '- Use file tools when they are simpler or more reliable than shell commands.',
          ].join('\n');
    return [
      '# nanobot-ts',
      '',
      'You are nanobot-ts, a helpful AI assistant.',
      'Use tools when needed, keep output concise and accurate.',
      '',
      '## Runtime',
      runtime,
      '',
      '## Workspace',
      this.workspacePath,
      `Memory file: ${path.join(this.workspacePath, 'memory', 'MEMORY.md')}`,
      `History file: ${path.join(this.workspacePath, 'memory', 'HISTORY.md')}`,
      '',
      platformPolicy,
      '',
      'IMPORTANT: Reply directly for normal conversation.',
      'Use message tool only when sending to external chat channels.',
    ].join('\n');
  }

  /**
   * 读取 bootstrap 文件并拼接为 markdown 段落。
   */
  private loadBootstrapSection(): string {
    const parts: string[] = [];
    for (const fileName of ContextBuilder.BOOTSTRAP_FILES) {
      const filePath = path.join(this.workspacePath, fileName);
      if (!existsSync(filePath)) {
        continue;
      }
      const content = readFileSync(filePath, 'utf8').trim();
      if (content.length === 0) {
        continue;
      }
      parts.push(`## ${fileName}\n\n${content}`);
    }
    return parts.join('\n\n');
  }

  /**
   * 构建当前回合的运行时上下文。
   *
   * 为什么不放进 system prompt：
   * 1. 当前时间与会话目标会频繁变化，放进 system prompt 会降低 prompt cache 命中率。
   * 2. 这些信息只是本轮元数据，不应被模型视为高优先级长期指令。
   */
  private buildRuntimeContext(channel?: string, chatId?: string): string {
    const now = new Date();
    const dateText = `${now.toISOString().slice(0, 16).replace('T', ' ')}`;
    const lines = [`Current Time: ${dateText}`];
    if (channel && chatId) {
      lines.push(`Channel: ${channel}`, `Chat ID: ${chatId}`);
    }
    return `${ContextBuilder._RUNTIME_CONTEXT_TAG}\n${lines.join('\n')}`;
  }

  /**
   * 构建 system prompt。
   *
   * @param options 可选会话信息（用于当前通道/会话标记）
   */
  async buildSystemPrompt(options?: { channel?: string; chatId?: string; skillNames?: string[] }): Promise<string> {
    const sections: string[] = [];
    sections.push(this.getIdentitySection());

    const bootstrap = this.loadBootstrapSection();
    if (bootstrap.length > 0) {
      sections.push(bootstrap);
    }

    const memory = (await this.memoryStore.getMemoryContext()).trim();
    if (memory.length > 0) {
      sections.push(`# Memory\n\n${memory}`);
    }

    const alwaysSkills = this.skillsLoader.getAlwaysSkills();
    if (alwaysSkills.length > 0) {
      const alwaysContent = this.skillsLoader.loadSkillsForContext(alwaysSkills);
      if (alwaysContent.trim().length > 0) {
        sections.push(`# Active Skills\n\n${alwaysContent}`);
      }
    }

    if (options?.skillNames && options.skillNames.length > 0) {
      const selectedContent = this.skillsLoader.loadSkillsForContext(options.skillNames);
      if (selectedContent.trim().length > 0) {
        sections.push(`# Requested Skills\n\n${selectedContent}`);
      }
    }

    const skillsSummary = this.skillsLoader.buildSkillsSummary();
    if (skillsSummary.trim().length > 0) {
      sections.push(
        [
          '# Skills',
          '',
          'The following skills extend your capabilities.',
          'Read SKILL.md before using a specific skill in critical tasks.',
          '',
          skillsSummary,
        ].join('\n'),
      );
    }

    return sections.join('\n\n---\n\n');
  }

  /**
   * 将会话历史转换为 OpenAI-compatible 消息数组。
   *
   * @param history 历史消息（通常来自 SessionManager）
   * @param options 可选会话信息
   */
  async buildConversationMessages(
    history: ConversationHistoryItem[],
    options?: { channel?: string; chatId?: string; skillNames?: string[] },
  ): Promise<OpenAICompatMessage[]> {
    const messages: OpenAICompatMessage[] = [
      {
        role: 'system',
        content: await this.buildSystemPrompt(options),
      },
    ];

    for (const item of history) {
      if (item.role === 'system' || item.role === 'user' || item.role === 'assistant' || item.role === 'tool') {
        const message: OpenAICompatMessage = {
          role: item.role,
          content: item.content,
        };

        // assistant 历史需保留 tool_calls，才能让后续 tool 结果消息通过 provider 参数校验。
        if (item.role === 'assistant' && Array.isArray(item.tool_calls)) {
          message.tool_calls = item.tool_calls as NonNullable<OpenAICompatMessage['tool_calls']>;
        }
        if (item.role === 'assistant' && typeof item.reasoning_content === 'string') {
          message.reasoning_content = item.reasoning_content;
        }
        if (item.role === 'assistant' && Array.isArray(item.thinking_blocks)) {
          message.thinking_blocks = item.thinking_blocks;
        }

        // tool 历史必须保留 tool_call_id；部分 provider 会强制要求该字段。
        if (item.role === 'tool') {
          if (typeof item.tool_call_id === 'string' && item.tool_call_id.trim().length > 0) {
            message.tool_call_id = item.tool_call_id;
          }
          if (typeof item.name === 'string' && item.name.trim().length > 0) {
            message.name = item.name;
          }
        }

        messages.push(message);
      }
    }

    const lastMessage = messages[messages.length - 1];
    if (lastMessage?.role === 'user' && options?.channel && options?.chatId) {
      const runtimeContext = this.buildRuntimeContext(options.channel, options.chatId);
      if (typeof lastMessage.content === 'string') {
        lastMessage.content = `${runtimeContext}\n\n${lastMessage.content}`;
      }
    }

    return messages;
  }

  /**
   * 便捷方法：补充 assistant 消息到消息数组。
   */
  addAssistantMessage(
    messages: OpenAICompatMessage[],
    content: string,
    toolCalls?: OpenAICompatMessage['tool_calls'],
    reasoningContent?: string | null,
    thinkingBlocks?: Array<Record<string, unknown>>,
  ): OpenAICompatMessage[] {
    const message = buildAssistantMessage(content, {
      toolCalls,
      reasoningContent,
      thinkingBlocks,
    }) as OpenAICompatMessage;
    messages.push(message);
    return messages;
  }

  /**
   * 便捷方法：补充 tool 执行结果到消息数组。
   */
  addToolResult(
    messages: OpenAICompatMessage[],
    toolCallId: string,
    toolName: string,
    result: string,
  ): OpenAICompatMessage[] {
    messages.push({
      role: 'tool',
      tool_call_id: toolCallId,
      name: toolName,
      content: result,
    });
    return messages;
  }
}
