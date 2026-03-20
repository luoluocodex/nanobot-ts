import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

import { ensureDir } from '../utils/fs.js';
import { buildAssistantMessage, parseSessionKeySafe } from '../utils/helpers.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import { LiteLLMProvider } from '../providers/litellm-provider.js';
import { ProviderFactory } from '../providers/provider-factory.js';
import { ProviderRegistry } from '../providers/registry.js';
import type { OpenAICompatMessage } from '../providers/types.js';
import type { GenerationSettings } from '../providers/types.js';
import { SessionManager } from '../session/index.js';
import { CronStoreRepository } from '../cron/store.js';
import {
  createDefaultToolRegistry,
  type ToolMessageRequest,
  type ToolRegistry,
} from '../tools/index.js';
import { SubagentManager, type SubagentCompletion } from './subagent.js';
import { ContextBuilder, type ConversationHistoryItem } from './context.js';
import { MemoryConsolidator } from './memory.js';
import { BUILTIN_SKILLS_DIR } from './skills.js';
import type { AgentLoopOptions, AgentLoopResult, AgentToolCallTrace } from './types.js';

/**
 * Agent 主循环：消息输入 -> LLM -> tools -> LLM，直到输出最终回复。
 *
 * 教学提示：
 * 1. 该类是“编排层”，不负责具体通道 SDK，也不负责具体工具实现。
 * 2. 核心职责是把会话、模型、工具调用三者连接成可重入循环。
 */
export class AgentLoop {
  private readonly config: AgentLoopOptions['config'];
  private readonly workspacePath: string;
  private readonly sessionManager: SessionManager;
  private readonly cronStore: CronStoreRepository;
  private readonly toolRegistry: ToolRegistry;
  private readonly providerRegistry: ProviderRegistry;
  private readonly providerFactory: ProviderFactory;
  private readonly fetchImpl: typeof fetch;
  private readonly maxToolIterations: number;
  private readonly contextWindowTokens: number;
  private readonly publishOutbound: AgentLoopOptions['publishOutbound'];
  private readonly subagentManager: SubagentManager;
  private readonly contextBuilder: ContextBuilder;
  private readonly memoryConsolidator: MemoryConsolidator;
  private processingQueue: Promise<void> = Promise.resolve();
  private readonly activeTasks = new Map<string, Map<string, AbortController>>();
  private readonly backgroundTasks = new Set<Promise<void>>();

  /**
   * 初始化 AgentLoop。
   *
   * 依赖注入策略：
   * 1. 默认创建生产实现（session/provider/tool registry）。
   * 2. 允许测试场景注入 mock，实现可测试性与可替换性。
   */
  constructor(options: AgentLoopOptions) {
    this.config = options.config;
    this.workspacePath = options.workspacePath;
    this.sessionManager = options.sessionManager ?? new SessionManager(this.workspacePath);
    this.cronStore = options.cronStore ?? new CronStoreRepository();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.providerRegistry = options.providerRegistry ?? new ProviderRegistry(this.config);
    this.providerFactory = options.providerFactory ?? new ProviderFactory({ fetchImpl: this.fetchImpl });
    this.publishOutbound = options.publishOutbound;
    if (options.toolRegistry) {
      this.toolRegistry = options.toolRegistry;
    } else {
      const toolOptions: Parameters<typeof createDefaultToolRegistry>[0] = {
        cronStore: this.cronStore,
        shellTimeoutSec: this.config.tools.exec.timeout,
        shellPathAppend: this.config.tools.exec.pathAppend,
        fetchImpl: this.fetchImpl,
        mcpServers: this.config.tools.mcpServers,
        filesystemExtraAllowedDirs: [BUILTIN_SKILLS_DIR],
        webSearchConfig: this.config.tools.web.search,
        webProxy: this.config.tools.web.proxy,
      };
      if (options.mcpSessions) {
        toolOptions.mcpSessions = options.mcpSessions;
      }
      this.toolRegistry = createDefaultToolRegistry(toolOptions);
    }
    this.maxToolIterations = options.maxToolIterations ?? this.config.agents.defaults.maxToolIterations;
    this.contextWindowTokens = this.config.agents.defaults.contextWindowTokens;
    if (options.contextBuilder) {
      this.contextBuilder = options.contextBuilder;
    } else if (options.memoryStore || options.skillsLoader) {
      const contextOptions: ConstructorParameters<typeof ContextBuilder>[1] = {};
      if (options.memoryStore) {
        contextOptions.memoryStore = options.memoryStore;
      }
      if (options.skillsLoader) {
        contextOptions.skillsLoader = options.skillsLoader;
      }
      this.contextBuilder = new ContextBuilder(this.workspacePath, contextOptions);
    } else {
      this.contextBuilder = new ContextBuilder(this.workspacePath);
    }
    this.subagentManager =
      options.subagentManager ??
      new SubagentManager({
        // 子代理在后台执行，完成后统一回流到 handleSubagentCompletion。
        runTask: async ({ taskId, task, abortSignal }) => {
          if (abortSignal.aborted) {
            const error = new Error('aborted');
            error.name = 'AbortError';
            throw error;
          }
          const result = await this.processDirect(task, `subagent:${taskId}`);
          return result.content;
        },
        onComplete: async (completion) => {
          await this.handleSubagentCompletion(completion);
        },
      });
    const consolidationProvider = new LiteLLMProvider({
      resolvedProvider:
        this.providerRegistry.resolve(this.config.agents.defaults.model) ?? {
          name: 'openai',
          logicalName: 'openai',
          model: this.config.agents.defaults.model,
          resolvedModel: this.config.agents.defaults.model,
          apiKey: '',
          headers: {},
          configKey: 'openai',
          source: 'fallback',
          providerKind: 'openai_compat',
          settings: {},
        },
      providerFactory: this.providerFactory,
    });
    consolidationProvider.generation = this.buildProviderGeneration();
    this.memoryConsolidator = new MemoryConsolidator({
      workspacePath: this.workspacePath,
      provider: consolidationProvider,
      model: this.config.agents.defaults.model,
      sessions: this.sessionManager,
      contextWindowTokens: this.contextWindowTokens,
      buildMessages: async ({ history, sessionKey }) => await this.buildConversationMessages(history, sessionKey),
      getToolDefinitions: () => this.toolRegistry.getDefinitions(),
    });
  }

  /**
   * 处理子代理完成事件：按上游语义构造 system announce，再由主代理总结并回传。
   *
   * 为什么需要“二次总结”：
   * 上游语义要求子代理结果先进入主代理上下文，再由主代理面向用户输出自然语言回复。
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
   * 该文本不会直接发给用户，而是作为主代理下一轮输入。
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
   *
   * 流程：
   * 1. 将 announce 作为 user 消息注入会话。
   * 2. 调用模型生成可读总结。
   * 3. 模型不可用时回退到子代理原始结果。
   */
  private async processSystemAnnounce(
    sessionKey: string,
    announceContent: string,
    completion: SubagentCompletion,
  ): Promise<string> {
    const { chatId } = parseSessionKeySafe(sessionKey);
    const session = await this.sessionManager.getOrCreate(sessionKey);
    const userMessage = `[System: subagent]\n${announceContent}`;
    session.addMessage('user', userMessage, {
      source: 'subagent_announce',
      taskId: completion.taskId,
    });

    const resolvedProvider = this.providerRegistry.resolve(this.config.agents.defaults.model);
    if (!resolvedProvider) {
      // 无 provider 时回退，保证子代理结果不会丢失。
      const fallback = completion.status === 'ok' ? completion.result : `Subagent failed: ${completion.result}`;
      session.addMessage('assistant', fallback, {
        finishReason: 'provider_unavailable',
      });
      await this.sessionManager.save(session);
      this.scheduleBackground(this.memoryConsolidator.maybeConsolidateByTokens(session));
      return fallback;
    }

    const provider = this.createProvider(resolvedProvider);
    try {
      await this.memoryConsolidator.maybeConsolidateByTokens(session);
      const response = await provider.chatWithRetry({
        model: resolvedProvider.model,
        messages: await this.buildConversationMessages(session.getHistory(0), sessionKey),
      });
      const content = response.content.trim() || (completion.status === 'ok' ? completion.result : completion.status);
      session.addMessage('assistant', content, {
        provider: resolvedProvider.logicalName,
        finishReason: response.finishReason ?? 'stop',
        reasoning_content: response.reasoningContent ?? undefined,
        thinking_blocks: response.thinkingBlocks ?? undefined,
      });
      await this.sessionManager.save(session);
      this.scheduleBackground(this.memoryConsolidator.maybeConsolidateByTokens(session));
      return content;
    } catch (error) {
      // 模型调用异常时仍返回可读 fallback，避免用户侧“无响应”。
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
      this.scheduleBackground(this.memoryConsolidator.maybeConsolidateByTokens(session));
      return fallback;
    }
  }

  /**
   * 发布 message 工具的出站消息。
   * message 工具由 agent 主循环统一透传到通道层。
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
   * spawn 工具通过该入口接入 SubagentManager。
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

  /**
   * 将会话历史转换为 OpenAI-compatible 消息数组。
   *
   * @param history 会话历史（role + content）
   * @param sessionKey 会话键（channel:chatId）
   * @returns 包含 system prompt 的完整上下文
   */
  private async buildConversationMessages(
    history: ConversationHistoryItem[],
    sessionKey: string,
  ): Promise<OpenAICompatMessage[]> {
    const { channel, chatId } = parseSessionKeySafe(sessionKey);
    return await this.contextBuilder.buildConversationMessages(history, { channel, chatId });
  }

  /**
   * 创建统一 Provider 门面实例。
   * 每轮请求按当前解析出的 provider 动态构造，优先原生 SDK，失败回退 OpenAI-compatible。
   */
  private createProvider(resolvedProvider: NonNullable<ReturnType<ProviderRegistry['resolve']>>): LiteLLMProvider {
    const provider = new LiteLLMProvider({
      resolvedProvider,
      providerFactory: this.providerFactory,
    });
    provider.generation = this.buildProviderGeneration();
    return provider;
  }

  /**
   * 构造 provider 级默认生成参数。
   *
   * 说明：
   * 1. 对齐上游“generation settings owned by provider”语义。
   * 2. 这样 loop / memory / system-announce 不再重复透传相同参数。
   */
  private buildProviderGeneration(): GenerationSettings {
    return {
      temperature: this.config.agents.defaults.temperature,
      maxTokens: this.config.agents.defaults.maxTokens,
      reasoningEffort: this.config.agents.defaults.reasoningEffort,
    };
  }

  /**
   * 输出成功响应摘要日志，便于线上排查模型返回质量与 token 消耗。
   */
  private logChatResponseSummary(params: {
    sessionKey: string;
    chatId: string;
    providerName: string;
    iteration: number;
    response: {
      finishReason: string | null;
      toolCalls: Array<unknown>;
      usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
    };
  }): void {
    const usage = params.response.usage;
    logInfo({
      module: 'agent.loop',
      action: 'chat_response_summary',
      sessionId: params.sessionKey,
      chatId: params.chatId,
      detail: `provider=${params.providerName} iteration=${params.iteration} finishReason=${params.response.finishReason ?? 'unknown'} toolCalls=${params.response.toolCalls.length} promptTokens=${usage?.promptTokens ?? -1} completionTokens=${usage?.completionTokens ?? -1} totalTokens=${usage?.totalTokens ?? -1}`,
    });
  }

  /**
   * 处理单条文本输入并返回最终结果。
   *
   * 主循环规则：
   * 1. 先把用户输入写入会话。
   * 2. 请求模型；若返回工具调用，则执行工具并把结果喂回模型。
   * 3. 模型给出最终答案或到达最大迭代次数时结束。
   */
  async processDirect(input: string, sessionKey = 'cli:default'): Promise<AgentLoopResult> {
    if (input.trim().toLowerCase() === '/stop') {
      return await this.handleStopCommand(sessionKey);
    }
    if (input.trim().toLowerCase() === '/restart') {
      return await this.handleRestartCommand(sessionKey);
    }
    if (input.trim().toLowerCase() === '/new') {
      return await this.handleNewCommand(sessionKey);
    }

    const taskId = randomUUID().slice(0, 8);
    const controller = new AbortController();
    this.registerActiveTask(sessionKey, taskId, controller);

    try {
      return await this.runSerialized(() => this.processDirectInternal(input, sessionKey, controller.signal));
    } catch (error) {
      if (this.isAbortError(error, controller.signal)) {
        return {
          content: '',
          sessionKey,
          iterations: 0,
          provider: null,
          toolCalls: [],
          finishReason: 'cancelled',
          suppressOutbound: true,
        };
      }
      throw error;
    } finally {
      this.unregisterActiveTask(sessionKey, taskId);
    }
  }

  /**
   * 真正执行一轮 AgentLoop。
   *
   * 为什么拆分：
   * 1. `processDirect()` 现在还承担 stop 命令与取消跟踪职责。
   * 2. 主体逻辑拆到内部函数后，便于串行锁与取消信号在入口统一处理。
   */
  private async processDirectInternal(
    input: string,
    sessionKey: string,
    abortSignal: AbortSignal,
  ): Promise<AgentLoopResult> {
    await ensureDir(this.workspacePath);
    this.throwIfAborted(abortSignal);

    const { channel, chatId } = parseSessionKeySafe(sessionKey);
    const session = await this.sessionManager.getOrCreate(sessionKey);
    session.addMessage('user', input);

    await this.memoryConsolidator.maybeConsolidateByTokens(session);
    const conversationMessages = await this.buildConversationMessages(session.getHistory(0), sessionKey);
    const toolDefinitions = this.toolRegistry.getDefinitions();
    const toolTraces: AgentToolCallTrace[] = [];

    let iterations = 0;
    let finalContent = '';
    let finishReason = 'stop';
    let suppressOutbound = false;

    while (iterations < this.maxToolIterations) {
      const resolvedProvider = this.providerRegistry.resolve(this.config.agents.defaults.model);
      if (!resolvedProvider) {
        // 早失败：避免进入无意义循环，直接返回明确配置错误。
        finishReason = 'provider_unavailable';
        finalContent = 'No provider resolved. Please configure providers in ~/.nanobot/config.json.';
        session.addMessage('assistant', finalContent, { finishReason });
        await this.sessionManager.save(session);
        this.scheduleBackground(this.memoryConsolidator.maybeConsolidateByTokens(session));
        return {
          content: finalContent,
          sessionKey,
          iterations,
          provider: null,
          toolCalls: toolTraces,
          finishReason,
          suppressOutbound: false,
        };
      }

      const provider = this.createProvider(resolvedProvider);
      logInfo({
        module: 'agent.loop',
        action: 'chat_request',
        sessionId: sessionKey,
        chatId,
        detail: `provider=${resolvedProvider.name} iteration=${iterations}`,
      });

      let response;
      try {
        this.throwIfAborted(abortSignal);
        response = await provider.chatWithRetry({
          model: resolvedProvider.model,
          messages: conversationMessages,
          tools: toolDefinitions,
        });
      } catch (error) {
        if (this.isAbortError(error, abortSignal)) {
          throw error;
        }
        // Provider 请求失败时，错误写入会话，方便后续回溯。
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
          suppressOutbound: false,
        };
      }

      // 每轮成功响应都记录摘要，便于运维快速定位 token 和结束原因。
      this.logChatResponseSummary({
        sessionKey,
        chatId,
        providerName: resolvedProvider.name,
        iteration: iterations,
        response,
      });
      this.throwIfAborted(abortSignal);

      if (response.toolCalls.length === 0) {
        // 没有工具调用，说明模型已给出最终答案，循环结束。
        finalContent = response.content;
        finishReason = response.finishReason ?? 'stop';
        session.addMessage('assistant', finalContent, {
          provider: resolvedProvider.logicalName,
          finishReason,
          reasoning_content: response.reasoningContent ?? undefined,
          thinking_blocks: response.thinkingBlocks ?? undefined,
        });
        await this.sessionManager.save(session);
        this.scheduleBackground(this.memoryConsolidator.maybeConsolidateByTokens(session));
        return {
          content: finalContent,
          sessionKey,
          iterations,
          provider: resolvedProvider,
          toolCalls: toolTraces,
          finishReason,
          suppressOutbound,
        };
      }

      const assistantToolCallMessage = buildAssistantMessage(response.content, {
        toolCalls: response.toolCalls.map((item) => ({
          id: item.id,
          type: 'function',
          provider_specific_fields: item.providerSpecificFields,
          function: {
            name: item.name,
            arguments: item.rawArguments,
            provider_specific_fields: item.functionProviderSpecificFields,
          },
        })),
        reasoningContent: response.reasoningContent ?? null,
        thinkingBlocks: response.thinkingBlocks,
      }) as OpenAICompatMessage;
      conversationMessages.push(assistantToolCallMessage);
      session.addMessage('assistant', response.content, {
        provider: resolvedProvider.logicalName,
        finishReason: response.finishReason ?? 'tool_calls',
        tool_calls: assistantToolCallMessage.tool_calls,
        reasoning_content: assistantToolCallMessage.reasoning_content,
        thinking_blocks: assistantToolCallMessage.thinking_blocks,
      });

      for (const toolCall of response.toolCalls) {
        // 工具执行统一经过 registry，便于实现权限控制与测试替身。
        this.throwIfAborted(abortSignal);
        let toolResult;
        try {
          toolResult = await this.toolRegistry.execute(
            toolCall.name,
            toolCall.arguments,
            {
              workspacePath: this.workspacePath,
              sessionKey,
              channel,
              chatId,
              cronStore: this.cronStore,
              abortSignal,
              publishMessage: async (request) => {
                await this.publishToolMessage(request);
              },
              spawnTask: async (request) => this.spawnBackgroundTask(request),
            },
          );
        } catch (error) {
          if (this.isAbortError(error, abortSignal)) {
            throw error;
          }
          throw error;
        }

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
        if (
          toolCall.name === 'message' &&
          toolResult.ok &&
          toolResult.data?.suppressUserResponse === true
        ) {
          // message 工具已直接回包到当前会话时，抑制本轮最终文本回包，避免重复消息。
          suppressOutbound = true;
        }
        // 工具结果同时写入 session 与当前对话上下文，保持一致性。
        session.addMessage('tool', toolContent, {
          name: toolCall.name,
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

    // 保护性退出：防止模型与工具互相触发导致无限循环。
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
    this.scheduleBackground(this.memoryConsolidator.maybeConsolidateByTokens(session));
    return {
      content: finalContent,
      sessionKey,
      iterations,
      provider: this.providerRegistry.resolve(this.config.agents.defaults.model),
      toolCalls: toolTraces,
      finishReason,
      suppressOutbound: false,
    };
  }

  /**
   * 串行执行消息处理，保持与上游 `_dispatch` 的 processing lock 语义一致。
   */
  private async runSerialized<T>(operation: () => Promise<T>): Promise<T> {
    let release: () => void = () => {};
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.processingQueue;
    this.processingQueue = previous.then(() => next);
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  /**
   * 登记 session 级活动任务。
   */
  private registerActiveTask(sessionKey: string, taskId: string, controller: AbortController): void {
    const tasks = this.activeTasks.get(sessionKey) ?? new Map<string, AbortController>();
    tasks.set(taskId, controller);
    this.activeTasks.set(sessionKey, tasks);
  }

  /**
   * 清理 session 级活动任务。
   */
  private unregisterActiveTask(sessionKey: string, taskId: string): void {
    const tasks = this.activeTasks.get(sessionKey);
    if (!tasks) {
      return;
    }
    tasks.delete(taskId);
    if (tasks.size === 0) {
      this.activeTasks.delete(sessionKey);
    }
  }

  /**
   * 处理 `/new` 命令。
   *
   * 说明：
   * 1. 先立即清空当前会话，保证前台反馈没有阻塞。
   * 2. 旧消息归档放到后台执行，避免归档失败拖慢用户切换。
   */
  private async handleNewCommand(sessionKey: string): Promise<AgentLoopResult> {
    const session = await this.sessionManager.getOrCreate(sessionKey);
    const snapshot = session.messages.slice(session.lastConsolidated) as Array<Record<string, unknown>>;
    session.clear();
    await this.sessionManager.save(session);
    this.sessionManager.invalidate(sessionKey);
    if (snapshot.length > 0) {
      this.scheduleBackground(this.memoryConsolidator.archiveMessages(snapshot));
    }

    return {
      content: 'New session started.',
      sessionKey,
      iterations: 0,
      provider: null,
      toolCalls: [],
      finishReason: 'new',
      suppressOutbound: false,
    };
  }

  /**
   * 处理 `/stop` 命令。
   */
  private async handleStopCommand(sessionKey: string): Promise<AgentLoopResult> {
    const controllers = [...(this.activeTasks.get(sessionKey)?.values() ?? [])];
    let cancelled = 0;
    for (const controller of controllers) {
      if (controller.signal.aborted) {
        continue;
      }
      controller.abort();
      cancelled += 1;
    }
    const subCancelled = await this.subagentManager.cancelBySession(sessionKey);
    const total = cancelled + subCancelled;
    const content = total > 0 ? `Stopped ${total} task(s).` : 'No active task to stop.';
    return {
      content,
      sessionKey,
      iterations: 0,
      provider: null,
      toolCalls: [],
      finishReason: 'stop',
      suppressOutbound: false,
    };
  }

  /**
   * 处理 `/restart` 命令。
   *
   * 说明：
   * 1. 先向当前会话返回确认文本，避免用户误判为“命令无响应”。
   * 2. 重启时显式复用 Node 入口脚本，避免平台 shim 差异导致无法拉起。
   * 3. 测试环境不真正重启进程，防止把 vitest 进程直接拉起两份。
   */
  private async handleRestartCommand(sessionKey: string): Promise<AgentLoopResult> {
    if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
      setTimeout(() => {
        const child = spawn(process.execPath, this.buildRestartArgs(), {
          cwd: process.cwd(),
          env: process.env,
          stdio: 'inherit',
        });
        child.on('spawn', () => {
          process.exit(0);
        });
        child.on('error', (error) => {
          logError({
            module: 'agent.loop',
            action: 'restart_spawn_failed',
            sessionId: sessionKey,
            errorType: error.name,
            detail: error.message,
          });
        });
      }, 1000);
    }

    return {
      content: 'Restarting...',
      sessionKey,
      iterations: 0,
      provider: null,
      toolCalls: [],
      finishReason: 'restart',
      suppressOutbound: false,
    };
  }

  /**
   * 等待后台归档任务完成。
   *
   * 说明：
   * 1. 该方法用于 CLI/gateway 退出前收口后台任务。
   * 2. 采用循环等待，确保关闭时已经排队的任务全部完成。
   */
  async close(): Promise<void> {
    while (this.backgroundTasks.size > 0) {
      const tasks = [...this.backgroundTasks];
      await Promise.allSettled(tasks);
    }
  }

  /**
   * 生成重启当前 CLI 的 Node 参数。
   *
   * 为什么不直接复用 `process.argv[0]`：
   * 需要显式带上已解析的入口脚本，避免不同平台下 shell shim 或 bin wrapper 造成重启失败。
   */
  private buildRestartArgs(): string[] {
    const args = [...process.execArgv];
    const entryScript = process.argv[1];
    if (entryScript) {
      return [...args, entryScript, ...process.argv.slice(2)];
    }
    return [...args, ...process.argv.slice(1)];
  }

  /**
   * 判断是否为取消异常。
   */
  private isAbortError(error: unknown, signal: AbortSignal): boolean {
    return signal.aborted || (error instanceof Error && error.name === 'AbortError');
  }

  /**
   * 追踪后台任务，便于关闭时统一收口。
   */
  private scheduleBackground(task: Promise<unknown>): void {
    let tracked: Promise<void>;
    tracked = task
      .catch((error) => {
        logWarn({
          module: 'agent.loop',
          action: 'background_task_failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
          detail: 'memory_consolidation',
        });
      })
      .then(() => undefined)
      .finally(() => {
        this.backgroundTasks.delete(tracked);
      });
    this.backgroundTasks.add(tracked);
  }

  /**
   * 在可中断边界主动检查取消状态。
   */
  private throwIfAborted(signal: AbortSignal): void {
    if (!signal.aborted) {
      return;
    }
    const error = new Error('aborted');
    error.name = 'AbortError';
    throw error;
  }
}
