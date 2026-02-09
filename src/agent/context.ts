import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

import type { OpenAICompatMessage } from '../providers/types.js';
import { MemoryStore } from './memory.js';
import { SkillsLoader } from './skills.js';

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
  private static readonly BOOTSTRAP_FILES = ['AGENTS.md', 'SOUL.md', 'USER.md', 'TOOLS.md', 'IDENTITY.md'];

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
    const now = new Date();
    const dateText = `${now.toISOString().slice(0, 10)} ${now.toTimeString().slice(0, 8)}`;
    const runtime = `${process.platform} ${process.arch}, Node ${process.version}`;
    return [
      '# nanobot-ts',
      '',
      'You are nanobot-ts, a helpful AI assistant.',
      'Use tools when needed, keep output concise and accurate.',
      '',
      '## Current Time',
      dateText,
      '',
      '## Runtime',
      runtime,
      '',
      '## Workspace',
      this.workspacePath,
      `Memory file: ${path.join(this.workspacePath, 'memory', 'MEMORY.md')}`,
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

    if (options?.channel && options?.chatId) {
      sections.push(`## Current Session\nChannel: ${options.channel}\nChat ID: ${options.chatId}`);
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
    history: Array<{ role: string; content: string }>,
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
        messages.push({
          role: item.role,
          content: item.content,
        });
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
  ): OpenAICompatMessage[] {
    const message: OpenAICompatMessage = {
      role: 'assistant',
      content,
    };
    if (toolCalls && toolCalls.length > 0) {
      message.tool_calls = toolCalls;
    }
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
