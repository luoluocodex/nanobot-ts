import { logWarn } from '../utils/logger.js';
import { ProviderFactory } from './provider-factory.js';
import type {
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
  private readonly resolvedProvider: ResolvedProvider;
  private readonly providerFactory: ProviderFactory;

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
