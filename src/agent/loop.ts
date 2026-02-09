import { ensureDir } from '../utils/fs.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import { OpenAICompatClient, ProviderRegistry } from '../providers/index.js';
import type { OpenAICompatMessage } from '../providers/types.js';
import { SessionManager } from '../session/index.js';
import { CronStoreRepository } from '../cron/store.js';
import {
  createDefaultToolRegistry,
  type ToolMessageRequest,
  type ToolRegistry,
} from '../tools/index.js';
import { SubagentManager, type SubagentCompletion } from './subagent.js';
import type { AgentLoopOptions, AgentLoopResult, AgentToolCallTrace } from './types.js';

function parseSessionKey(sessionKey: string): { channel: string; chatId: string } {
  const parts = sessionKey.split(':', 2);
  if (parts.length < 2) {
    return { channel: 'cli', chatId: sessionKey };
  }
  return {
    channel: parts[0] || 'cli',
    chatId: parts[1] || 'default',
  };
}

/**
 * Agent 主循环：消息输入 -> LLM -> tools -> LLM，直到输出最终回复。
 */
export class AgentLoop {
  private readonly config: AgentLoopOptions['config'];
  private readonly workspacePath: string;
  private readonly sessionManager: SessionManager;
  private readonly cronStore: CronStoreRepository;
  private readonly toolRegistry: ToolRegistry;
  private readonly providerRegistry: ProviderRegistry;
  private readonly fetchImpl: typeof fetch;
  private readonly maxToolIterations: number;
  private readonly publishOutbound: AgentLoopOptions['publishOutbound'];
  private readonly subagentManager: SubagentManager;

  /**
   * 初始化 AgentLoop。
   */
  constructor(options: AgentLoopOptions) {
    this.config = options.config;
    this.workspacePath = options.workspacePath;
    this.sessionManager = options.sessionManager ?? new SessionManager(this.workspacePath);
    this.cronStore = options.cronStore ?? new CronStoreRepository();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.providerRegistry = options.providerRegistry ?? new ProviderRegistry(this.config);
    this.publishOutbound = options.publishOutbound;
    this.toolRegistry =
      options.toolRegistry ??
      createDefaultToolRegistry({
        cronStore: this.cronStore,
        shellTimeoutSec: this.config.tools.exec.timeout,
        fetchImpl: this.fetchImpl,
      });
    this.maxToolIterations = options.maxToolIterations ?? this.config.agents.defaults.maxToolIterations;
    this.subagentManager =
      options.subagentManager ??
      new SubagentManager({
        runTask: async ({ taskId, task }) => {
          const result = await this.processDirect(task, `subagent:${taskId}`);
          return result.content;
        },
        onComplete: async (completion) => {
          await this.handleSubagentCompletion(completion);
        },
      });
  }

  /**
   * 处理子代理完成事件：按上游语义构造 system announce，再由主代理总结并回传。
   */
  private async handleSubagentCompletion(completion: SubagentCompletion): Promise<void> {
    if (!this.publishOutbound) {
      return;
    }

    const sessionKey = `${completion.originChannel}:${completion.originChatId}`;
    const announceContent = this.buildSubagentAnnounceContent(completion);
    const summary = await this.processSystemAnnounce(sessionKey, announceContent, completion);
    await this.publishOutbound({
      channel: completion.originChannel,
      chatId: completion.originChatId,
      content: summary,
      metadata: {
        source: 'tool.spawn',
        taskId: completion.taskId,
        status: completion.status,
        announceMode: 'system_inbound_semantic',
      },
    });
  }

  /**
   * 构造与上游等价的子代理完成 announce 内容。
   */
  private buildSubagentAnnounceContent(completion: SubagentCompletion): string {
    const statusText = completion.status === 'ok' ? 'completed successfully' : 'failed';
    return [
      `[Subagent '${completion.label}' ${statusText}]`,
      '',
      `Task: ${completion.task}`,
      '',
      'Result:',
      completion.result,
      '',
      'Summarize this naturally for the user. Keep it brief (1-2 sentences).',
      'Do not mention technical details like \"subagent\" or task IDs.',
    ].join('\n');
  }

  /**
   * 以“system inbound announce”语义处理子代理结果。
   */
  private async processSystemAnnounce(
    sessionKey: string,
    announceContent: string,
    completion: SubagentCompletion,
  ): Promise<string> {
    const { chatId } = parseSessionKey(sessionKey);
    const session = await this.sessionManager.getOrCreate(sessionKey);
    const userMessage = `[System: subagent]\n${announceContent}`;
    session.addMessage('user', userMessage, {
      source: 'subagent_announce',
      taskId: completion.taskId,
    });

    const resolvedProvider = this.providerRegistry.resolve(this.config.agents.defaults.model);
    if (!resolvedProvider) {
      const fallback = completion.status === 'ok' ? completion.result : `Subagent failed: ${completion.result}`;
      session.addMessage('assistant', fallback, {
        finishReason: 'provider_unavailable',
      });
      await this.sessionManager.save(session);
      return fallback;
    }

    const client = this.createClient(resolvedProvider.baseURL, resolvedProvider.headers);
    try {
      const response = await client.chat({
        model: resolvedProvider.model,
        messages: this.buildConversationMessages(session.getHistory()),
        tool_choice: 'none',
        max_tokens: this.config.agents.defaults.maxTokens,
        temperature: this.config.agents.defaults.temperature,
      });
      const content = response.content.trim() || (completion.status === 'ok' ? completion.result : completion.status);
      session.addMessage('assistant', content, {
        provider: resolvedProvider.logicalName,
        finishReason: response.finishReason ?? 'stop',
      });
      await this.sessionManager.save(session);
      return content;
    } catch (error) {
      const fallback = completion.status === 'ok' ? completion.result : `Subagent failed: ${completion.result}`;
      logWarn({
        module: 'agent.loop',
        action: 'system_announce_fallback',
        sessionId: sessionKey,
        chatId,
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `taskId=${completion.taskId}`,
      });
      session.addMessage('assistant', fallback, {
        finishReason: 'provider_error',
      });
      await this.sessionManager.save(session);
      return fallback;
    }
  }

  /**
   * 发布 message 工具的出站消息。
   */
  private async publishToolMessage(request: ToolMessageRequest): Promise<void> {
    if (!this.publishOutbound) {
      throw new Error('publish_outbound_not_configured');
    }
    await this.publishOutbound({
      channel: request.channel,
      chatId: request.chatId,
      content: request.content,
      metadata: request.metadata ?? {},
    });
  }

  /**
   * 创建后台子任务并返回启动句柄。
   */
  private async spawnBackgroundTask(request: {
    task: string;
    label?: string;
    originChannel: string;
    originChatId: string;
    sessionKey: string;
  }) {
    return await this.subagentManager.spawn(request);
  }

  private buildSystemPrompt(): string {
    return [
      'You are nanobot-ts agent.',
      'Use tools when they are required to complete user requests.',
      `Workspace path: ${this.workspacePath}`,
      'Always return concise and structured outputs.',
    ].join('\n');
  }

  private buildConversationMessages(history: Array<{ role: string; content: string }>): OpenAICompatMessage[] {
    const messages: OpenAICompatMessage[] = [{ role: 'system', content: this.buildSystemPrompt() }];
    for (const item of history) {
      if (item.role === 'system' || item.role === 'user' || item.role === 'assistant' || item.role === 'tool') {
        messages.push({ role: item.role, content: item.content });
      }
    }
    return messages;
  }

  private createClient(baseURL: string, headers: Record<string, string>): OpenAICompatClient {
    return new OpenAICompatClient({
      baseURL,
      headers,
      fetchImpl: this.fetchImpl,
    });
  }

  /**
   * 处理单条文本输入并返回最终结果。
   */
  async processDirect(input: string, sessionKey = 'cli:default'): Promise<AgentLoopResult> {
    await ensureDir(this.workspacePath);

    const { channel, chatId } = parseSessionKey(sessionKey);
    const session = await this.sessionManager.getOrCreate(sessionKey);
    session.addMessage('user', input);

    const conversationMessages = this.buildConversationMessages(session.getHistory());
    const toolDefinitions = this.toolRegistry.getDefinitions();
    const toolTraces: AgentToolCallTrace[] = [];

    let iterations = 0;
    let finalContent = '';
    let finishReason = 'stop';

    while (iterations < this.maxToolIterations) {
      const resolvedProvider = this.providerRegistry.resolve(this.config.agents.defaults.model);
      if (!resolvedProvider) {
        finishReason = 'provider_unavailable';
        finalContent = 'No provider resolved. Please configure providers in ~/.nanobot/config.json.';
        session.addMessage('assistant', finalContent, { finishReason });
        await this.sessionManager.save(session);
        return {
          content: finalContent,
          sessionKey,
          iterations,
          provider: null,
          toolCalls: toolTraces,
          finishReason,
        };
      }

      const client = this.createClient(resolvedProvider.baseURL, resolvedProvider.headers);
      logInfo({
        module: 'agent.loop',
        action: 'chat_request',
        sessionId: sessionKey,
        chatId,
        detail: `provider=${resolvedProvider.name} iteration=${iterations}`,
      });

      let response;
      try {
        response = await client.chat({
          model: resolvedProvider.model,
          messages: conversationMessages,
          tools: toolDefinitions,
          tool_choice: 'auto',
          max_tokens: this.config.agents.defaults.maxTokens,
          temperature: this.config.agents.defaults.temperature,
        });
      } catch (error) {
        finishReason = 'provider_error';
        finalContent = `Provider request failed: ${error instanceof Error ? error.message : 'unknown error'}`;
        logError({
          module: 'agent.loop',
          action: 'chat_request_failed',
          sessionId: sessionKey,
          chatId,
          errorType: error instanceof Error ? error.name : 'UnknownError',
          detail: `provider=${resolvedProvider.name}`,
        });
        session.addMessage('assistant', finalContent, { finishReason });
        await this.sessionManager.save(session);
        return {
          content: finalContent,
          sessionKey,
          iterations,
          provider: resolvedProvider,
          toolCalls: toolTraces,
          finishReason,
        };
      }

      if (response.toolCalls.length === 0) {
        finalContent = response.content;
        finishReason = response.finishReason ?? 'stop';
        session.addMessage('assistant', finalContent, {
          provider: resolvedProvider.logicalName,
          finishReason,
        });
        await this.sessionManager.save(session);
        return {
          content: finalContent,
          sessionKey,
          iterations,
          provider: resolvedProvider,
          toolCalls: toolTraces,
          finishReason,
        };
      }

      conversationMessages.push({
        role: 'assistant',
        content: response.content,
        tool_calls: response.toolCalls.map((item) => ({
          id: item.id,
          type: 'function',
          function: {
            name: item.name,
            arguments: item.rawArguments,
          },
        })),
      });

      for (const toolCall of response.toolCalls) {
        const toolResult = await this.toolRegistry.execute(
          toolCall.name,
          toolCall.arguments,
          {
            workspacePath: this.workspacePath,
            sessionKey,
            channel,
            chatId,
            cronStore: this.cronStore,
            publishMessage: async (request) => {
              await this.publishToolMessage(request);
            },
            spawnTask: async (request) => this.spawnBackgroundTask(request),
          },
        );

        toolTraces.push({
          id: toolCall.id,
          name: toolCall.name,
          arguments: toolCall.arguments,
          result: toolResult,
        });

        if (!toolResult.ok) {
          const warnContext: {
            module: string;
            action: string;
            sessionId: string;
            chatId: string;
            detail: string;
            errorType?: string;
          } = {
            module: 'agent.loop',
            action: 'tool_execution_failed',
            sessionId: sessionKey,
            chatId,
            detail: `tool=${toolCall.name}`,
          };
          if (toolResult.error?.type) {
            warnContext.errorType = toolResult.error.type;
          }
          logWarn(warnContext);
        }

        const toolContent = JSON.stringify(toolResult);
        session.addMessage('tool', toolContent, {
          tool_name: toolCall.name,
          tool_call_id: toolCall.id,
        });

        conversationMessages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: toolContent,
        });
      }

      iterations += 1;
    }

    finishReason = 'max_tool_iterations';
    finalContent = 'Max tool iterations reached before assistant produced a final response.';
    logError({
      module: 'agent.loop',
      action: 'max_tool_iterations_reached',
      sessionId: sessionKey,
      chatId,
      detail: `max=${this.maxToolIterations}`,
      errorType: 'MaxToolIterations',
    });
    session.addMessage('assistant', finalContent, { finishReason });
    await this.sessionManager.save(session);
    return {
      content: finalContent,
      sessionKey,
      iterations,
      provider: this.providerRegistry.resolve(this.config.agents.defaults.model),
      toolCalls: toolTraces,
      finishReason,
    };
  }
}
