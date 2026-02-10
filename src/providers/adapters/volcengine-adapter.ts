import { OpenAICompatClient } from '../openai-compat-client.js';
import type {
  LLMChatParams,
  OpenAICompatChatResult,
  OpenAICompatMessage,
  OpenAICompatTool,
  OpenAICompatToolCall,
} from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

interface VolcengineChatCompletionChoice {
  message?: {
    content?: string | null;
    tool_calls?: OpenAICompatToolCall[];
  };
  finish_reason?: string | null;
}

interface VolcengineChatCompletionResponse {
  choices?: VolcengineChatCompletionChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  [key: string]: unknown;
}

/**
 * 火山引擎（方舟）原生适配器。
 *
 * 设计说明：
 * 1. 直接调用火山方舟 `/api/v3/chat/completions`，避免走通用 OpenAI-compatible 适配器路径。
 * 2. 返回结构保持 NanoBot 内部统一格式，便于与其他原生适配器对齐。
 */
export class VolcengineAdapter extends BaseProviderAdapter {
  constructor(options: ProviderAdapterOptions) {
    super(options);
  }

  /**
   * 执行非流式对话请求。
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

    const payload: {
      model: string;
      messages: OpenAICompatMessage[];
      max_tokens: number;
      temperature: number;
      tools?: OpenAICompatTool[];
      tool_choice?: 'auto' | 'none';
    } = {
      model: params.model ?? this.defaultModel,
      messages: params.messages,
      max_tokens:
        typeof this.modelOverrides.max_tokens === 'number'
          ? this.modelOverrides.max_tokens
          : (params.maxTokens ?? 4096),
      temperature:
        typeof this.modelOverrides.temperature === 'number'
          ? this.modelOverrides.temperature
          : (params.temperature ?? 0.7),
      tool_choice: params.tools && params.tools.length > 0 ? 'auto' : 'none',
    };
    if (params.tools && params.tools.length > 0) {
      payload.tools = params.tools;
    }

    try {
      const response = await this.fetchImpl(`${this.baseURL.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        return this.toErrorResult(
          new Error(`volcengine request failed: ${response.status} ${response.statusText}; body=${errorBody.slice(0, 500)}`),
        );
      }

      const data = (await response.json()) as VolcengineChatCompletionResponse;
      const choice = data.choices?.[0];
      return {
        content: choice?.message?.content ?? '',
        finishReason: choice?.finish_reason ?? null,
        toolCalls: OpenAICompatClient.normalizeToolCalls(choice?.message?.tool_calls),
        usage: data.usage
          ? {
              promptTokens: data.usage.prompt_tokens ?? 0,
              completionTokens: data.usage.completion_tokens ?? 0,
              totalTokens: data.usage.total_tokens ?? 0,
            }
          : null,
        raw: data as Record<string, unknown>,
      };
    } catch (error) {
      // 保持错误格式统一，避免上层再做 provider 特殊分支。
      return this.toErrorResult(error);
    }
  }
}
