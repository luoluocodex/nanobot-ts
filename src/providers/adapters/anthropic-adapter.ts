import { createAnthropic } from '@ai-sdk/anthropic';

import type { LLMChatParams, OpenAICompatChatResult } from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

/**
 * Anthropic 原生 SDK 适配器。
 */
export class AnthropicAdapter extends BaseProviderAdapter {
  constructor(options: ProviderAdapterOptions) {
    super(options);
  }

  /**
   * 发送 Anthropic 对话请求。
   */
  async chat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const missing = this.checkRequiredSettings([{ key: 'apiKey', value: this.apiKey }]);
    if (missing.length > 0) {
      return this.toErrorResult(new Error(`missing provider config (${missing.join(',')})`));
    }

    try {
      const providerOptions: {
        apiKey: string;
        headers: Record<string, string>;
        fetch: typeof fetch;
        baseURL?: string;
      } = {
        apiKey: this.apiKey,
        headers: this.extraHeaders,
        fetch: this.fetchImpl,
      };
      if (this.baseURL) {
        providerOptions.baseURL = this.baseURL;
      }

      const provider = createAnthropic(providerOptions);
      const model = provider.chat(this.normalizeModel(params.model ?? this.defaultModel));
      return await this.runGenerateText(model, params);
    } catch (error) {
      return this.toErrorResult(error);
    }
  }

  /**
   * 去除 `anthropic/` 前缀，匹配 Anthropic 原生模型命名。
   */
  private normalizeModel(model: string): string {
    return model.replace(/^anthropic\//, '');
  }
}
