import { logInfo, logWarn } from '../utils/logger.js';
import { estimatePromptTokens } from '../utils/helpers.js';
import { ProviderFactory } from './provider-factory.js';
import type {
  GenerationSettings,
  LLMChatParams,
  OpenAICompatChatResult,
  ProviderKind,
  ResolvedProvider,
} from './types.js';

interface LiteLLMProviderResolvedOptions {
  resolvedProvider: ResolvedProvider;
  providerFactory?: ProviderFactory;
  langSmithTraceLoader?: LangSmithTraceLoader;
}

interface LiteLLMProviderDirectOptions {
  apiKey?: string;
  apiBase?: string;
  defaultModel?: string;
  extraHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
  providerKind?: ProviderKind;
  project?: string;
  location?: string;
  modelOverrides?: Record<string, unknown>;
  providerFactory?: ProviderFactory;
  langSmithTraceLoader?: LangSmithTraceLoader;
}

interface LangSmithTraceableModule {
  traceable?: <Args extends unknown[], Result>(
    fn: (...args: Args) => Promise<Result>,
    options?: Record<string, unknown>,
  ) => (...args: Args) => Promise<Result>;
}

type LangSmithTraceLoader = () => Promise<LangSmithTraceableModule | null>;

/**
 * LiteLLMProvider 的 TypeScript 等价实现（统一门面）。
 *
 * 设计说明：
 * 1. 对外保留上游 `chat(messages, tools, model, max_tokens, temperature)` 语义。
 * 2. 内部改为 provider 原生 SDK 优先；仅在失败时回退到 OpenAI-compatible。
 */
export class LiteLLMProvider {
  private static readonly CHAT_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;
  private static readonly LANGSMITH_DISABLED_VALUES = new Set(['0', 'false', 'off', 'no']);
  private static readonly TRANSIENT_ERROR_MARKERS = [
    '429',
    'rate limit',
    '500',
    '502',
    '503',
    '504',
    'overloaded',
    'timeout',
    'timed out',
    'connection',
    'server error',
    'temporarily unavailable',
  ] as const;

  private readonly resolvedProvider: ResolvedProvider;
  private readonly providerFactory: ProviderFactory;
  private readonly langSmithTraceLoader: LangSmithTraceLoader;
  private langSmithWrappedRunChatPromise:
    | Promise<((params: LLMChatParams) => Promise<OpenAICompatChatResult>) | null>
    | null = null;
  generation: GenerationSettings = {
    temperature: 0.7,
    maxTokens: 4096,
    reasoningEffort: null,
  };

  constructor(options: LiteLLMProviderResolvedOptions | LiteLLMProviderDirectOptions) {
    const directOptions = options as LiteLLMProviderDirectOptions;
    if (options.providerFactory) {
      this.providerFactory = options.providerFactory;
    } else if (directOptions.fetchImpl) {
      this.providerFactory = new ProviderFactory({ fetchImpl: directOptions.fetchImpl });
    } else {
      this.providerFactory = new ProviderFactory();
    }

    if ('resolvedProvider' in options) {
      this.resolvedProvider = options.resolvedProvider;
      this.langSmithTraceLoader = options.langSmithTraceLoader ?? LiteLLMProvider.defaultLangSmithTraceLoader;
      return;
    }

    const apiKey = (options.apiKey ?? '').trim();
    const apiBase = (options.apiBase ?? '').trim();
    const defaultModel = options.defaultModel ?? 'anthropic/claude-opus-4-5';
    const directProviderName =
      options.providerKind === 'openrouter'
        ? 'openrouter'
        : options.providerKind === 'volcengine'
          ? 'volcengine'
          : options.providerKind === 'azure_openai'
            ? 'azureOpenai'
          : 'openai';
    this.resolvedProvider = {
      name: directProviderName,
      logicalName: directProviderName,
      model: defaultModel,
      resolvedModel: defaultModel,
      apiKey,
      baseURL: apiBase,
      headers: {
        'Content-Type': 'application/json',
        Authorization: apiKey ? `Bearer ${apiKey}` : '',
        ...(options.extraHeaders ?? {}),
      },
      configKey:
        options.providerKind === 'openrouter'
          ? 'openrouter'
          : options.providerKind === 'volcengine'
            ? 'volcengine'
            : options.providerKind === 'azure_openai'
              ? 'azureOpenai'
            : 'openai',
      source: 'fallback',
      providerKind: options.providerKind ?? 'openai_compat',
      modelOverrides: options.modelOverrides ?? {},
      settings: {
        extraHeaders: options.extraHeaders ?? {},
        project: options.project ?? '',
        location: options.location ?? 'us-central1',
      },
    };
    this.langSmithTraceLoader = options.langSmithTraceLoader ?? LiteLLMProvider.defaultLangSmithTraceLoader;
  }

  /**
   * 发送对话请求。
   */
  async chat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    return await this.executeRunChat(params);
  }

  /**
   * 对瞬态错误执行指数退避重试。
   */
  async chatWithRetry(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const request = this.applyGenerationDefaults(params);
    for (const [index, delayMs] of LiteLLMProvider.CHAT_RETRY_DELAYS_MS.entries()) {
      const response = await this.safeRunChat(request);
      if (response.finishReason !== 'error') {
        return response;
      }

      if (!LiteLLMProvider.isTransientError(response.content)) {
        const strippedMessages = LiteLLMProvider.stripImageContent(request.messages);
        if (strippedMessages) {
          logWarn({
            module: 'providers.litellm_provider',
            action: 'retry_without_images',
            detail: `provider=${this.resolvedProvider.name}`,
          });
          return await this.safeRunChat({
            ...request,
            messages: strippedMessages,
          });
        }
        return response;
      }

      logWarn({
        module: 'providers.litellm_provider',
        action: 'retry_transient_error',
        detail: `provider=${this.resolvedProvider.name} attempt=${index + 1}/${LiteLLMProvider.CHAT_RETRY_DELAYS_MS.length} waitMs=${delayMs}`,
      });

      await new Promise((resolve) => {
        setTimeout(resolve, delayMs);
      });
    }

    return await this.safeRunChat(request);
  }

  /**
   * 向记忆归档逻辑暴露 prompt token 估算能力。
   */
  estimatePromptTokens(
    messages: Array<{ role: string; content?: unknown }>,
    tools?: unknown[],
    _model?: string,
  ): [number, string] {
    return [estimatePromptTokens(messages, tools), 'heuristic'];
  }

  /**
   * 判断错误文本是否属于可重试的瞬态错误。
   */
  private static isTransientError(content: string | null | undefined): boolean {
    const normalized = (content ?? '').toLowerCase();
    return LiteLLMProvider.TRANSIENT_ERROR_MARKERS.some((marker) => normalized.includes(marker));
  }

  private sanitizeMessages(messages: LLMChatParams['messages']): LLMChatParams['messages'] {
    return messages.map((message) => {
      if (!Array.isArray(message.content)) {
        return message;
      }

      const nextContent: Array<Record<string, unknown>> = [];
      for (const part of message.content) {
        if (!part || typeof part !== 'object' || Array.isArray(part)) {
          continue;
        }

        const item = { ...(part as Record<string, unknown>) };
        if (item._meta && typeof item._meta === 'object') {
          delete item._meta;
        }
        if (
          (item.type === 'text' || item.type === 'input_text' || item.type === 'output_text') &&
          typeof item.text === 'string' &&
          item.text.length === 0
        ) {
          continue;
        }
        nextContent.push(item);
      }

      if (nextContent.length === 0) {
        if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
          return {
            ...message,
            content: null,
          };
        }
        return {
          ...message,
          content: '',
        };
      }

      return {
        ...message,
        content: nextContent,
      };
    });
  }

  /**
   * 把消息中的图片块替换为文本占位，供不支持多模态输入的模型降级重试。
   */
  private static stripImageContent(messages: LLMChatParams['messages']): LLMChatParams['messages'] | null {
    let foundImage = false;
    const nextMessages = messages.map((message) => {
      if (!Array.isArray(message.content)) {
        return message;
      }

      const nextContent = message.content.map((part) => {
        if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'image_url') {
          foundImage = true;
          const meta = part as { _meta?: { path?: unknown } };
          const path = typeof meta._meta?.path === 'string' ? meta._meta.path.trim() : '';
          return {
            type: 'text',
            text: path ? `[image: ${path}]` : '[image omitted]',
          };
        }
        return part;
      });

      return {
        ...message,
        content: nextContent,
      };
    });

    return foundImage ? nextMessages : null;
  }

  /**
   * 将 provider 默认 generation 参数注入到未显式赋值的请求。
   *
   * 为什么按“属性是否存在”判断：
   * 上游通过 sentinel 区分“未传”和“显式传 null”；TS 侧需要保留这个语义，
   * 尤其是 `reasoningEffort: null` 这种“主动关闭推理强度”的场景。
   */
  private applyGenerationDefaults(params: LLMChatParams): LLMChatParams {
    const request: LLMChatParams = { ...params };

    if (!Object.prototype.hasOwnProperty.call(params, 'maxTokens')) {
      request.maxTokens = this.generation.maxTokens;
    }
    if (!Object.prototype.hasOwnProperty.call(params, 'temperature')) {
      request.temperature = this.generation.temperature;
    }
    if (!Object.prototype.hasOwnProperty.call(params, 'reasoningEffort')) {
      request.reasoningEffort = this.generation.reasoningEffort;
    }

    return request;
  }

  /**
   * 判断当前进程是否请求启用 LangSmith tracing。
   *
   * 兼容策略：
   * 1. 与上游保持“有 API key 即可考虑启用”的主语义。
   * 2. 若调用方显式把 `LANGSMITH_TRACING` 设为 false/off/0/no，则尊重关闭。
   */
  private isLangSmithEnabled(): boolean {
    const apiKey = (process.env.LANGSMITH_API_KEY ?? '').trim();
    if (!apiKey) {
      return false;
    }

    const tracingFlag = (process.env.LANGSMITH_TRACING ?? '').trim().toLowerCase();
    return !LiteLLMProvider.LANGSMITH_DISABLED_VALUES.has(tracingFlag);
  }

  /**
   * 延迟加载 LangSmith，可在未安装依赖时保持主流程可用。
   */
  private static async defaultLangSmithTraceLoader(): Promise<LangSmithTraceableModule | null> {
    const dynamicImport = new Function('specifier', 'return import(specifier);') as (
      specifier: string,
    ) => Promise<unknown>;
    return (await dynamicImport('langsmith/traceable')) as LangSmithTraceableModule;
  }

  /**
   * 构造 LangSmith traceable 包装函数，并缓存结果避免重复 import。
   */
  private async getLangSmithWrappedRunChat(): Promise<((params: LLMChatParams) => Promise<OpenAICompatChatResult>) | null> {
    if (!this.isLangSmithEnabled()) {
      return null;
    }

    if (!this.langSmithWrappedRunChatPromise) {
      this.langSmithWrappedRunChatPromise = (async () => {
        try {
          const module = await this.langSmithTraceLoader();
          const traceable = module?.traceable;
          if (typeof traceable !== 'function') {
            logWarn({
              module: 'providers.litellm_provider',
              action: 'langsmith_traceable_missing',
              detail: 'export=traceable',
            });
            return null;
          }

          logInfo({
            module: 'providers.litellm_provider',
            action: 'langsmith_enabled',
            detail: `provider=${this.resolvedProvider.name}`,
          });

          return traceable(this.runChat.bind(this), {
            name: `LiteLLMProvider.${this.resolvedProvider.name}`,
            run_type: 'llm',
          });
        } catch (error) {
          logWarn({
            module: 'providers.litellm_provider',
            action: 'langsmith_unavailable',
            errorType: error instanceof Error ? error.name : 'UnknownError',
            detail: 'dependency=langsmith optional=true',
          });
          return null;
        }
      })();
    }

    return await this.langSmithWrappedRunChatPromise;
  }

  /**
   * 在保持主链路可用的前提下，按需执行 LangSmith 包装后的 LLM 调用。
   */
  private async executeRunChat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const sanitizedParams = {
      ...params,
      messages: this.sanitizeMessages(params.messages),
    };
    const wrapped = await this.getLangSmithWrappedRunChat();
    if (!wrapped) {
      return await this.runChat(sanitizedParams);
    }
    return await wrapped(sanitizedParams);
  }

  /**
   * 捕获异常并转成统一 error 响应，便于重试逻辑复用。
   */
  private async safeRunChat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    try {
      return await this.executeRunChat(params);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error;
      }
      return {
        content: `Error calling LLM: ${error instanceof Error ? error.message : 'unknown error'}`,
        finishReason: 'error',
        toolCalls: [],
        usage: null,
        raw: {},
      };
    }
  }

  /**
   * 执行一次主适配器调用，必要时回退到 OpenAI-compatible。
   */
  private async runChat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const primaryAdapter = this.providerFactory.createAdapter(this.resolvedProvider);
    const primaryResult = await primaryAdapter.chat({
      ...params,
      model: params.model ?? this.resolvedProvider.resolvedModel,
    });

    if (primaryResult.finishReason !== 'error') {
      return primaryResult;
    }

    if (!this.providerFactory.shouldUseFallback(this.resolvedProvider.providerKind)) {
      return primaryResult;
    }

    const fallbackAdapter = this.providerFactory.createFallbackAdapter(this.resolvedProvider);
    if (!fallbackAdapter) {
      return primaryResult;
    }

    logWarn({
      module: 'providers.litellm_provider',
      action: 'fallback_to_openai_compat',
      detail: `provider=${this.resolvedProvider.name}`,
    });

    return await fallbackAdapter.chat({
      ...params,
      model: params.model ?? this.resolvedProvider.resolvedModel,
    });
  }

  /**
   * 返回默认模型名。
   */
  getDefaultModel(): string {
    return this.resolvedProvider.resolvedModel;
  }
}
