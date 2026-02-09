import { createOpenRouter } from '@openrouter/ai-sdk-provider';

import type { LLMChatParams, OpenAICompatChatResult } from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

/**
 * OpenRouter 原生 SDK 适配器。
 */
export class OpenRouterAdapter extends BaseProviderAdapter {
  constructor(options: ProviderAdapterOptions) {
    super(options);
  }

  /**
   * 发送 OpenRouter 对话请求。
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
        compatibility: 'strict';
        baseURL?: string;
      } = {
        apiKey: this.apiKey,
        headers: this.extraHeaders,
        fetch: this.fetchImpl,
        compatibility: 'strict',
      };
      if (this.baseURL) {
        providerOptions.baseURL = this.baseURL;
      }

      const provider = createOpenRouter(providerOptions);

      const model = provider.chat(this.normalizeModel(params.model ?? this.defaultModel));
      return await this.runGenerateText(model, params);
    } catch (error) {
      return this.toErrorResult(error);
    }
  }

  /**
   * 清理 OpenRouter 前缀，避免 `openrouter/openrouter/...` 重复路由。
   */
  private normalizeModel(model: string): string {
    return model.replace(/^openrouter\//, '');
  }
}
