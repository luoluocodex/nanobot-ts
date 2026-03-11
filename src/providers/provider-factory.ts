import { logWarn } from '../utils/logger.js';
import type { LLMProviderAdapter, ProviderKind, ResolvedProvider } from './types.js';
import type { GenerateTextImpl } from './adapters/base.js';
import { AnthropicAdapter } from './adapters/anthropic-adapter.js';
import { AzureOpenAIAdapter } from './adapters/azure-openai-adapter.js';
import { GeminiVertexAdapter } from './adapters/gemini-vertex-adapter.js';
import { OpenAICodexAdapter } from './adapters/openai-codex-adapter.js';
import { OpenAICompatAdapter } from './adapters/openai-compat-adapter.js';
import { OpenRouterAdapter } from './adapters/openrouter-adapter.js';
import { VolcengineAdapter } from './adapters/volcengine-adapter.js';

/**
 * ProviderFactory 初始化参数。
 */
export interface ProviderFactoryOptions {
  fetchImpl?: typeof fetch;
  generateTextImpl?: GenerateTextImpl;
}

/**
 * 根据 Provider 解析结果构建适配器。
 */
export class ProviderFactory {
  private readonly fetchImpl: typeof fetch;
  private readonly generateTextImpl: GenerateTextImpl | undefined;

  constructor(options: ProviderFactoryOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.generateTextImpl = options.generateTextImpl ?? undefined;
  }

  /**
   * 构建主适配器。
   */
  createAdapter(resolved: ResolvedProvider): LLMProviderAdapter {
    const providerKind = resolved.providerKind;
    const common = this.toCommonOptions(resolved);

    if (providerKind === 'openrouter') {
      return new OpenRouterAdapter(common);
    }

    if (providerKind === 'anthropic') {
      return new AnthropicAdapter(common);
    }

    if (providerKind === 'gemini_vertex') {
      return new GeminiVertexAdapter({
        ...common,
        project: this.readStringSetting(resolved, 'project'),
        location: this.readStringSetting(resolved, 'location') || 'us-central1',
      });
    }

    if (providerKind === 'volcengine') {
      return new VolcengineAdapter(common);
    }

    if (providerKind === 'azure_openai') {
      return new AzureOpenAIAdapter(common);
    }

    if (providerKind === 'openai_codex') {
      return new OpenAICodexAdapter(common);
    }

    return new OpenAICompatAdapter(common);
  }

  /**
   * 构建 OpenAI-compatible 回退适配器。
   */
  createFallbackAdapter(resolved: ResolvedProvider): LLMProviderAdapter | null {
    if (!resolved.baseURL) {
      logWarn({
        module: 'providers.factory',
        action: 'fallback_adapter_unavailable',
        detail: `provider=${resolved.name} missing_base=true`,
      });
      return null;
    }

    return new OpenAICompatAdapter(this.toCommonOptions({ ...resolved, providerKind: 'openai_compat' }));
  }

  /**
   * 判断 provider 是否需要兜底策略。
   */
  shouldUseFallback(providerKind: ProviderKind): boolean {
    // Volcengine 按 SDK-only 路线接入，避免回退到通用 OpenAI-compatible 语义。
    return (
      providerKind !== 'openai_compat' &&
      providerKind !== 'volcengine' &&
      providerKind !== 'azure_openai' &&
      providerKind !== 'openai_codex'
    );
  }

  /**
   * 组装 adapter 公共配置。
   */
  private toCommonOptions(resolved: ResolvedProvider): {
    apiKey: string;
    baseURL: string;
    defaultModel: string;
    extraHeaders: Record<string, string>;
    fetchImpl: typeof fetch;
    modelOverrides: Record<string, unknown>;
    generateTextImpl?: GenerateTextImpl;
  } {
    const extraHeaders = this.readRecordSetting(resolved, 'extraHeaders');

    const commonOptions: {
      apiKey: string;
      baseURL: string;
      defaultModel: string;
      extraHeaders: Record<string, string>;
      fetchImpl: typeof fetch;
      modelOverrides: Record<string, unknown>;
      generateTextImpl?: GenerateTextImpl;
    } = {
      apiKey: resolved.apiKey,
      baseURL: resolved.baseURL ?? '',
      defaultModel: resolved.resolvedModel,
      extraHeaders,
      fetchImpl: this.fetchImpl,
      modelOverrides: resolved.modelOverrides ?? {},
    };

    if (this.generateTextImpl) {
      commonOptions.generateTextImpl = this.generateTextImpl;
    }

    return commonOptions;
  }

  /**
   * 读取字符串类型 settings。
   */
  private readStringSetting(resolved: ResolvedProvider, key: string): string {
    const raw = resolved.settings[key];
    return typeof raw === 'string' ? raw : '';
  }

  /**
   * 读取字典类型 settings。
   */
  private readRecordSetting(resolved: ResolvedProvider, key: string): Record<string, string> {
    const raw = resolved.settings[key];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {};
    }

    const result: Record<string, string> = {};
    for (const [entryKey, entryValue] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof entryValue === 'string') {
        result[entryKey] = entryValue;
      }
    }
    return result;
  }
}
