import { logWarn } from '../utils/logger.js';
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
}

/**
 * LiteLLMProvider 的 TypeScript 等价实现（统一门面）。
 *
 * 设计说明：
 * 1. 对外保留上游 `chat(messages, tools, model, max_tokens, temperature)` 语义。
 * 2. 内部改为 provider 原生 SDK 优先；仅在失败时回退到 OpenAI-compatible。
 */
export class LiteLLMProvider {
  private static readonly CHAT_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;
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
  }

  /**
   * 发送对话请求。
   */
  async chat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    return await this.runChat(params);
  }

  /**
   * 对瞬态错误执行指数退避重试。
   */
  async chatWithRetry(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const request = this.applyGenerationDefaults(params);
    for (const [index, delayMs] of LiteLLMProvider.CHAT_RETRY_DELAYS_MS.entries()) {
      const response = await this.safeRunChat(request);
      if (response.finishReason !== 'error' || !LiteLLMProvider.isTransientError(response.content)) {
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
   * 捕获异常并转成统一 error 响应，便于重试逻辑复用。
   */
  private async safeRunChat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    try {
      return await this.runChat(params);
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
