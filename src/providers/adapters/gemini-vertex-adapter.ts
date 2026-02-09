import { createVertex } from '@ai-sdk/google-vertex';

import type { LLMChatParams, OpenAICompatChatResult } from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

/**
 * Gemini Vertex 原生 SDK 适配器。
 */
export class GeminiVertexAdapter extends BaseProviderAdapter {
  constructor(options: ProviderAdapterOptions) {
    super(options);
  }

  /**
   * 发送 Gemini Vertex 对话请求。
   */
  async chat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const missing = this.checkRequiredSettings([
      { key: 'project', value: this.project },
      { key: 'location', value: this.location },
    ]);
    if (missing.length > 0) {
      return this.toErrorResult(new Error(`missing provider config (${missing.join(',')})`));
    }

    try {
      const providerOptions: {
        project: string;
        location: string;
        headers: Record<string, string>;
        fetch: typeof fetch;
        apiKey?: string;
        baseURL?: string;
      } = {
        project: this.project,
        location: this.location,
        headers: this.extraHeaders,
        fetch: this.fetchImpl,
      };
      if (this.apiKey) {
        providerOptions.apiKey = this.apiKey;
      }
      if (this.baseURL) {
        providerOptions.baseURL = this.baseURL;
      }

      const provider = createVertex(providerOptions);
      const model = provider.languageModel(this.normalizeModel(params.model ?? this.defaultModel));
      return await this.runGenerateText(model, params);
    } catch (error) {
      return this.toErrorResult(error);
    }
  }

  /**
   * 去除 `gemini/` 前缀，匹配 Vertex 模型命名。
   */
  private normalizeModel(model: string): string {
    return model.replace(/^gemini\//, '');
  }
}
