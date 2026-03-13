import { randomUUID } from 'node:crypto';

import { normalizeToolCallId } from '../tool-call-id.js';
import type {
  LLMChatParams,
  OpenAICompatChatResult,
  OpenAICompatTool,
  OpenAICompatToolCall,
} from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

const AZURE_API_VERSION = '2024-10-21';
const AZURE_MESSAGE_KEYS = new Set(['role', 'content', 'tool_calls', 'tool_call_id', 'name']);

interface AzureChatChoice {
  message?: {
    content?: string | null;
    tool_calls?: OpenAICompatToolCall[];
  };
  finish_reason?: string | null;
}

interface AzureChatResponse {
  choices?: AzureChatChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  [key: string]: unknown;
}

/**
 * Azure OpenAI 原生适配器（API 版本 2024-10-21）。
 *
 * 关键差异：
 * 1. endpoint 以 deployment 名称组织在 URL 路径中。
 * 2. 使用 `api-key` 头而非 `Authorization: Bearer`。
 * 3. 请求字段使用 `max_completion_tokens`。
 */
export class AzureOpenAIAdapter extends BaseProviderAdapter {
  private readonly sessionAffinity: string;

  constructor(options: ProviderAdapterOptions) {
    super(options);
    this.sessionAffinity = randomUUID().replaceAll('-', '');
  }

  /**
   * 发送 Azure OpenAI 对话请求。
   */
  async chat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const missing = this.checkRequiredSettings([
      { key: 'apiBase', value: this.baseURL },
      { key: 'apiKey', value: this.apiKey },
    ]);
    if (missing.length > 0) {
      return this.toErrorResult(new Error(`missing provider config (${missing.join(',')})`));
    }

    const deploymentName = params.model ?? this.defaultModel;
    const url = this.buildChatUrl(deploymentName);
    const payload = this.buildRequestPayload(deploymentName, params);

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const body = await response.text();
        return this.toAzureErrorResult(`Azure OpenAI API Error ${response.status}: ${body}`);
      }

      const data = (await response.json()) as AzureChatResponse;
      return this.parseResponse(data);
    } catch (error) {
      return this.toAzureErrorResult(
        `Error calling Azure OpenAI: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  /**
   * 构造 Azure chat completions URL。
   */
  private buildChatUrl(deploymentName: string): string {
    const base = this.baseURL.endsWith('/') ? this.baseURL : `${this.baseURL}/`;
    const endpoint = new URL(`openai/deployments/${deploymentName}/chat/completions`, base);
    endpoint.searchParams.set('api-version', AZURE_API_VERSION);
    return endpoint.toString();
  }

  /**
   * 构造 Azure 请求头。
   */
  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'api-key': this.apiKey,
      'x-session-affinity': this.sessionAffinity,
      ...this.extraHeaders,
    };
  }

  /**
   * 组装 Azure 请求体。
   */
  private buildRequestPayload(deploymentName: string, params: LLMChatParams): {
    messages: Array<Record<string, unknown>>;
    max_completion_tokens: number;
    temperature?: number;
    reasoning_effort?: string;
    tools?: OpenAICompatTool[];
    tool_choice?: NonNullable<LLMChatParams['toolChoice']>;
  } {
    const payload: {
      messages: Array<Record<string, unknown>>;
      max_completion_tokens: number;
      temperature?: number;
      reasoning_effort?: string;
      tools?: OpenAICompatTool[];
      tool_choice?: NonNullable<LLMChatParams['toolChoice']>;
    } = {
      messages: this.sanitizeMessages(params.messages),
      max_completion_tokens:
        typeof this.modelOverrides.max_tokens === 'number'
          ? Math.max(1, this.modelOverrides.max_tokens)
          : Math.max(1, params.maxTokens ?? 8192),
    };

    if (this.supportsTemperature(deploymentName, params.reasoningEffort)) {
      payload.temperature =
        typeof this.modelOverrides.temperature === 'number'
          ? this.modelOverrides.temperature
          : (params.temperature ?? 0.7);
    }

    if (params.reasoningEffort) {
      payload.reasoning_effort = params.reasoningEffort;
    }

    if (params.tools && params.tools.length > 0) {
      payload.tools = params.tools;
      payload.tool_choice = params.toolChoice ?? 'auto';
    }

    return payload;
  }

  /**
   * 判断当前 deployment 是否适合传递 temperature。
   */
  private supportsTemperature(deploymentName: string, reasoningEffort?: string | null): boolean {
    if (reasoningEffort) {
      return false;
    }
    const lower = deploymentName.toLowerCase();
    return !lower.includes('gpt-5') && !lower.includes('o1') && !lower.includes('o3') && !lower.includes('o4');
  }

  /**
   * 清洗消息字段，避免非标准键透传到 Azure 接口。
   */
  private sanitizeMessages(messages: LLMChatParams['messages']): Array<Record<string, unknown>> {
    const sanitized: Array<Record<string, unknown>> = [];

    for (const message of messages) {
      const source = message as unknown as Record<string, unknown>;
      const clean: Record<string, unknown> = {};

      for (const key of AZURE_MESSAGE_KEYS) {
        if (Object.prototype.hasOwnProperty.call(source, key)) {
          clean[key] = source[key];
        }
      }

      if (clean.role === 'assistant' && !Object.prototype.hasOwnProperty.call(clean, 'content')) {
        clean.content = null;
      }

      if (clean.content && typeof clean.content === 'object' && !Array.isArray(clean.content)) {
        clean.content = [clean.content];
      }

      sanitized.push(clean);
    }

    return sanitized;
  }

  /**
   * 解析 Azure 返回并收敛到统一结构。
   */
  private parseResponse(data: AzureChatResponse): OpenAICompatChatResult {
    const choice = data.choices?.[0];
    if (!choice || !choice.message) {
      return this.toAzureErrorResult('Error parsing Azure OpenAI response: missing choices');
    }

    const message = choice.message;
    const toolCalls = this.normalizeToolCalls(message.tool_calls);

    return {
      content: typeof message.content === 'string' ? message.content : '',
      finishReason: choice.finish_reason ?? null,
      toolCalls,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens ?? 0,
            completionTokens: data.usage.completion_tokens ?? 0,
            totalTokens: data.usage.total_tokens ?? 0,
          }
        : null,
      raw: data as Record<string, unknown>,
    };
  }

  /**
   * 归一化 Azure tool_calls。
   */
  private normalizeToolCalls(toolCalls: OpenAICompatToolCall[] | undefined): OpenAICompatChatResult['toolCalls'] {
    if (!toolCalls || toolCalls.length === 0) {
      return [];
    }

    return toolCalls.map((toolCall) => {
      const raw = toolCall.function.arguments;
      const providerSpecificFields =
        toolCall.provider_specific_fields &&
        typeof toolCall.provider_specific_fields === 'object' &&
        !Array.isArray(toolCall.provider_specific_fields)
          ? toolCall.provider_specific_fields
          : undefined;
      const functionProviderSpecificFields =
        toolCall.function.provider_specific_fields &&
        typeof toolCall.function.provider_specific_fields === 'object' &&
        !Array.isArray(toolCall.function.provider_specific_fields)
          ? toolCall.function.provider_specific_fields
          : undefined;
      if (typeof raw === 'string') {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return {
              id: normalizeToolCallId(toolCall.id),
              name: toolCall.function.name,
              rawArguments: raw,
              arguments: parsed as Record<string, unknown>,
              providerSpecificFields,
              functionProviderSpecificFields,
            };
          }
          return {
            id: normalizeToolCallId(toolCall.id),
            name: toolCall.function.name,
            rawArguments: raw,
            arguments: { value: parsed },
            providerSpecificFields,
            functionProviderSpecificFields,
          };
        } catch {
          return {
            id: normalizeToolCallId(toolCall.id),
            name: toolCall.function.name,
            rawArguments: raw,
            arguments: { raw },
            providerSpecificFields,
            functionProviderSpecificFields,
          };
        }
      }

      return {
        id: normalizeToolCallId(toolCall.id),
        name: toolCall.function.name,
        rawArguments: JSON.stringify(raw),
        arguments: raw,
        providerSpecificFields,
        functionProviderSpecificFields,
      };
    });
  }

  /**
   * 构造 Azure 统一错误结果。
   */
  private toAzureErrorResult(message: string): OpenAICompatChatResult {
    return {
      content: message,
      finishReason: 'error',
      toolCalls: [],
      usage: null,
      raw: {},
    };
  }
}
