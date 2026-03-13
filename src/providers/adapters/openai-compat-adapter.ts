import { logWarn } from '../../utils/logger.js';
import { OpenAICompatClient, OpenAICompatHttpError } from '../openai-compat-client.js';
import type { LLMChatParams, OpenAICompatChatResult, OpenAICompatTool } from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

/**
 * OpenAI-compatible 适配器（兜底路径）。
 */
export class OpenAICompatAdapter extends BaseProviderAdapter {
  /**
   * 判断是否命中“模型不支持 function calling”的错误。
   */
  private shouldRetryWithoutTools(error: unknown): boolean {
    if (!(error instanceof OpenAICompatHttpError)) {
      return false;
    }
    if (error.status !== 400) {
      return false;
    }

    const body = error.responseBody.toLowerCase();
    return body.includes('function calling') && (body.includes('not support') || body.includes('does not support'));
  }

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
      tool_choice: NonNullable<LLMChatParams['toolChoice']>;
      max_tokens: number;
      temperature: number;
      extraBody?: Record<string, unknown>;
      tools?: OpenAICompatTool[];
    } = {
      model: params.model ?? this.defaultModel,
      messages: params.messages,
      tool_choice: params.tools && params.tools.length > 0 ? (params.toolChoice ?? 'auto') : 'none',
      max_tokens:
        typeof this.modelOverrides.max_tokens === 'number'
          ? this.modelOverrides.max_tokens
          : (params.maxTokens ?? 8192),
      temperature:
        typeof this.modelOverrides.temperature === 'number'
          ? this.modelOverrides.temperature
          : (params.temperature ?? 0.7),
    };
    if (params.tools && params.tools.length > 0) {
      request.tools = params.tools;
    }
    if (typeof params.reasoningEffort === 'string' && params.reasoningEffort.trim().length > 0) {
      request.extraBody = {
        ...(request.extraBody ?? {}),
        reasoning_effort: params.reasoningEffort.trim(),
      };
    }

    try {
      return await client.chat(request);
    } catch (error) {
      // 某些模型不支持 function calling：自动降级为纯聊天，避免整轮请求失败。
      if (params.tools && params.tools.length > 0 && this.shouldRetryWithoutTools(error)) {
        logWarn({
          module: 'providers.openai_adapter',
          action: 'fallback_without_tools',
          detail: `model=${request.model}`,
          errorType: 'FunctionCallingUnsupported',
        });

        return await client.chat({
          model: request.model,
          messages: request.messages,
          tool_choice: 'none',
          max_tokens: request.max_tokens,
          temperature: request.temperature,
        });
      }

      throw error;
    }
  }
}
