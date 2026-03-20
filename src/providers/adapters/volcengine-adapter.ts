import OpenAI from 'openai';
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions/completions';

import { OpenAICompatClient } from '../openai-compat-client.js';
import type {
  LLMChatParams,
  OpenAICompatChatResult,
  OpenAICompatMessage,
  OpenAICompatToolCall,
} from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

/**
 * 火山引擎（方舟）原生适配器。
 *
 * 设计说明：
 * 1. 通过 OpenAI Node SDK 直连火山方舟兼容端点，避免重复维护手写 HTTP 逻辑。
 * 2. 保持 NanoBot 内部统一返回结构，便于与其他原生适配器对齐。
 */
export class VolcengineAdapter extends BaseProviderAdapter {
  private client: OpenAI | null = null;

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

    const payload: ChatCompletionCreateParamsNonStreaming = {
      model: params.model ?? this.defaultModel,
      messages: this.toVolcengineMessages(params.messages),
      max_tokens:
        typeof this.modelOverrides.max_tokens === 'number'
          ? this.modelOverrides.max_tokens
          : (params.maxTokens ?? 8192),
      temperature:
        typeof this.modelOverrides.temperature === 'number'
          ? this.modelOverrides.temperature
          : (params.temperature ?? 0.7),
      stream: false,
      tool_choice: params.tools && params.tools.length > 0 ? (params.toolChoice ?? 'auto') : 'none',
    };
    if (params.tools && params.tools.length > 0) {
      payload.tools = params.tools as NonNullable<ChatCompletionCreateParamsNonStreaming['tools']>;
    }

    try {
      const client = this.getClient();
      const data = await client.chat.completions.create(payload);
      const choice = data.choices?.[0];
      return {
        content: choice?.message?.content ?? '',
        finishReason: choice?.finish_reason ?? null,
        toolCalls: OpenAICompatClient.normalizeToolCalls(this.toOpenAICompatToolCalls(choice?.message?.tool_calls)),
        usage: data.usage
          ? {
              promptTokens: data.usage.prompt_tokens ?? 0,
              completionTokens: data.usage.completion_tokens ?? 0,
              totalTokens: data.usage.total_tokens ?? 0,
            }
          : null,
        raw: data as unknown as Record<string, unknown>,
      };
    } catch (error) {
      // 保持错误格式统一，避免上层再做 provider 特殊分支。
      return this.toErrorResult(this.normalizeRequestError(error));
    }
  }

  /**
   * 延迟初始化 OpenAI 客户端。
   */
  private getClient(): OpenAI {
    if (this.client) {
      return this.client;
    }

    // 关闭 SDK 自动重试，避免与上层 fallback 重试策略叠加。
    this.client = new OpenAI({
      apiKey: this.apiKey,
      baseURL: this.baseURL,
      maxRetries: 0,
      defaultHeaders: this.extraHeaders,
      fetch: this.fetchImpl,
    });
    return this.client;
  }

  /**
   * 将内部消息结构转换为 OpenAI SDK chat 消息结构。
   */
  private toVolcengineMessages(messages: OpenAICompatMessage[]): ChatCompletionCreateParamsNonStreaming['messages'] {
    return messages.map((message) => {
      const normalizedContent = typeof message.content === 'string' ? message.content : '';
      if (message.role === 'assistant') {
        return {
          role: 'assistant',
          content: normalizedContent || null,
          tool_calls: this.toFunctionToolCalls(message.tool_calls),
        };
      }

      if (message.role === 'tool') {
        return {
          role: 'tool',
          tool_call_id: message.tool_call_id ?? 'tool_call_unknown',
          content: normalizedContent,
        };
      }

      return {
        role: message.role,
        content: normalizedContent,
      };
    }) as ChatCompletionCreateParamsNonStreaming['messages'];
  }

  /**
   * 仅保留 function 类型工具调用，兼容 NanoBot 现有工具协议。
   */
  private toFunctionToolCalls(toolCalls: OpenAICompatToolCall[] | undefined): ChatCompletionMessageToolCall[] | undefined {
    if (!toolCalls || toolCalls.length === 0) {
      return undefined;
    }

    return toolCalls.map((toolCall) => ({
      id: toolCall.id,
      type: 'function',
      function: {
        name: toolCall.function.name,
        arguments:
          typeof toolCall.function.arguments === 'string'
            ? toolCall.function.arguments
            : JSON.stringify(toolCall.function.arguments),
      },
    }));
  }

  /**
   * 将 OpenAI SDK tool_calls 结构回填为内部兼容结构。
   */
  private toOpenAICompatToolCalls(toolCalls: ChatCompletionMessageToolCall[] | undefined): OpenAICompatToolCall[] | undefined {
    if (!toolCalls || toolCalls.length === 0) {
      return undefined;
    }

    const normalized: OpenAICompatToolCall[] = [];
    for (const toolCall of toolCalls) {
      if (toolCall.type !== 'function') {
        continue;
      }
      normalized.push({
        id: toolCall.id,
        type: 'function',
        function: {
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        },
      });
    }
    return normalized;
  }

  /**
   * 统一 SDK 异常为可读的 provider 错误文案。
   */
  private normalizeRequestError(error: unknown): Error {
    const responseStatus = this.readNumberField(error, 'status');
    if (responseStatus !== null) {
      const statusText = this.readStringField(error, 'statusText') || 'Request Failed';
      const errorBody = this.readErrorBody(error);
      return new Error(`volcengine request failed: ${responseStatus} ${statusText}; body=${errorBody.slice(0, 500)}`);
    }

    return error instanceof Error ? error : new Error('unknown error');
  }

  /**
   * 从错误对象中读取数值字段。
   */
  private readNumberField(error: unknown, key: string): number | null {
    if (!error || typeof error !== 'object') {
      return null;
    }
    const value = (error as Record<string, unknown>)[key];
    return typeof value === 'number' ? value : null;
  }

  /**
   * 从错误对象中读取字符串字段。
   */
  private readStringField(error: unknown, key: string): string {
    if (!error || typeof error !== 'object') {
      return '';
    }
    const value = (error as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : '';
  }

  /**
   * 优先读取 SDK error/body 字段，保证错误日志可定位。
   */
  private readErrorBody(error: unknown): string {
    if (!error || typeof error !== 'object') {
      return '';
    }

    const body = (error as Record<string, unknown>).body;
    if (typeof body === 'string') {
      return body;
    }

    const nestedError = (error as Record<string, unknown>).error;
    if (nestedError) {
      try {
        return JSON.stringify(nestedError);
      } catch {
        return String(nestedError);
      }
    }

    if (error instanceof Error) {
      return error.message;
    }

    return '';
  }
}
