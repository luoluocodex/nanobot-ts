import { OpenAICompatClient } from '../openai-compat-client.js';
import type { LLMChatParams, OpenAICompatChatResult, OpenAICompatTool } from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

/**
 * OpenAI-compatible 适配器（兜底路径）。
 */
export class OpenAICompatAdapter extends BaseProviderAdapter {
  constructor(options: ProviderAdapterOptions) {
    super(options);
  }

  /**
   * 执行 OpenAI-compatible 请求。
   */
  async chat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const missing = this.checkRequiredSettings([
      { key: 'apiBase', value: this.baseURL },
      { key: 'apiKey', value: this.apiKey },
    ]);
    if (missing.length > 0) {
      return this.toErrorResult(new Error(`missing provider config (${missing.join(',')})`));
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
      ...this.extraHeaders,
    };

    const client = new OpenAICompatClient({
      baseURL: this.baseURL,
      headers,
      fetchImpl: this.fetchImpl,
    });

    const request: {
      model: string;
      messages: LLMChatParams['messages'];
      tool_choice: 'auto' | 'none';
      max_tokens: number;
      temperature: number;
      tools?: OpenAICompatTool[];
    } = {
      model: params.model ?? this.defaultModel,
      messages: params.messages,
      tool_choice: params.tools && params.tools.length > 0 ? 'auto' : 'none',
      max_tokens:
        typeof this.modelOverrides.max_tokens === 'number'
          ? this.modelOverrides.max_tokens
          : (params.maxTokens ?? 4096),
      temperature:
        typeof this.modelOverrides.temperature === 'number'
          ? this.modelOverrides.temperature
          : (params.temperature ?? 0.7),
    };
    if (params.tools && params.tools.length > 0) {
      request.tools = params.tools;
    }

    return await client.chat(request);
  }
}
