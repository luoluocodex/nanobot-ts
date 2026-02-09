import { generateText, jsonSchema, type ModelMessage, tool, type ToolSet } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

import { logWarn } from '../utils/logger.js';
import type { OpenAICompatChatResult, OpenAICompatMessage, OpenAICompatTool } from './types.js';

/**
 * LiteLLMProvider 的 TypeScript 等价实现（基于 Node 侧多 Provider SDK）。
 *
 * 设计说明：
 * 1. 对外保留上游 `chat(messages, tools, model, max_tokens, temperature)` 语义。
 * 2. 内部使用 AI SDK 的统一接口，避免继续维护手写 HTTP 客户端分支。
 * 3. 仍兼容 OpenAI-compatible endpoint（由 ProviderRegistry 解析的 baseURL 提供）。
 */
export class LiteLLMProvider {
  private readonly apiKey: string;
  private readonly apiBase: string;
  private readonly defaultModel: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    apiKey?: string;
    apiBase?: string;
    defaultModel?: string;
    extraHeaders?: Record<string, string>;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = (options.apiKey ?? '').trim();
    this.apiBase = (options.apiBase ?? '').trim();
    this.defaultModel = options.defaultModel ?? 'anthropic/claude-opus-4-5';
    this.extraHeaders = { ...(options.extraHeaders ?? {}) };
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * 发送对话请求。
   */
  async chat(params: {
    messages: OpenAICompatMessage[];
    tools?: OpenAICompatTool[];
    model?: string;
    maxTokens?: number;
    temperature?: number;
  }): Promise<OpenAICompatChatResult> {
    if (!this.apiBase || !this.apiKey) {
      const missing = [this.apiBase ? null : 'apiBase', this.apiKey ? null : 'apiKey']
        .filter((item): item is string => item !== null)
        .join(',');
      logWarn({
        module: 'providers.litellm_provider',
        action: 'provider_not_configured',
        detail: `missing=${missing}`,
      });
      return {
        content: `Error calling LLM: missing provider config (${missing})`,
        finishReason: 'error',
        toolCalls: [],
        usage: null,
        raw: {},
      };
    }

    const provider = createOpenAICompatible({
      name: 'litellm_like',
      baseURL: this.apiBase.replace(/\/$/, ''),
      apiKey: this.apiKey,
      headers: this.extraHeaders,
      fetch: this.fetchImpl,
      includeUsage: true,
    });

    const model = provider.chatModel(params.model ?? this.defaultModel);
    const messages = this.toModelMessages(params.messages);
    const tools = this.toToolSet(params.tools);

    try {
      const response = await generateText({
        model,
        messages,
        maxOutputTokens: params.maxTokens ?? 4096,
        temperature: params.temperature ?? 0.7,
        ...(tools ? { tools, toolChoice: 'auto' as const } : {}),
      });

      return {
        content: response.text,
        finishReason: this.normalizeFinishReason(response.finishReason),
        toolCalls: response.toolCalls.map((item, index) => {
          const id = item.toolCallId || `tool_call_${index + 1}`;
          const input = this.normalizeToolInput(item.input);
          return {
            id,
            name: item.toolName,
            rawArguments: JSON.stringify(input),
            arguments: input,
          };
        }),
        usage: {
          promptTokens: response.usage.inputTokens ?? 0,
          completionTokens: response.usage.outputTokens ?? 0,
          totalTokens: response.usage.totalTokens ?? 0,
        },
        raw: {
          finishReason: response.finishReason,
          warnings: response.warnings ?? [],
          request: response.request,
          response: response.response,
          providerMetadata: response.providerMetadata ?? {},
        },
      };
    } catch (error) {
      return {
        content: `Error calling LLM: ${error instanceof Error ? error.message : 'unknown error'}`,
        finishReason: 'error',
        toolCalls: [],
        usage: null,
        raw: {},
      };
    }
  }

  /**
   * 返回默认模型名。
   */
  getDefaultModel(): string {
    return this.defaultModel;
  }

  /**
   * 将 OpenAI-compatible 消息转换为 AI SDK `ModelMessage`。
   */
  private toModelMessages(messages: OpenAICompatMessage[]): ModelMessage[] {
    const normalized: ModelMessage[] = [];

    for (const message of messages) {
      if (message.role === 'system') {
        normalized.push({
          role: 'system',
          content: typeof message.content === 'string' ? message.content : '',
        });
        continue;
      }

      if (message.role === 'user') {
        normalized.push({
          role: 'user',
          content: typeof message.content === 'string' ? message.content : '',
        });
        continue;
      }

      if (message.role === 'assistant') {
        const parts: Array<{ type: 'text'; text: string } | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }> = [];
        const text = typeof message.content === 'string' ? message.content : '';
        if (text) {
          parts.push({ type: 'text', text });
        }
        if (message.tool_calls && message.tool_calls.length > 0) {
          for (const toolCall of message.tool_calls) {
            parts.push({
              type: 'tool-call',
              toolCallId: toolCall.id,
              toolName: toolCall.function.name,
              input: this.safeParseToolArguments(toolCall.function.arguments),
            });
          }
        }
        normalized.push({
          role: 'assistant',
          content: parts.length === 0 ? '' : parts,
        });
        continue;
      }

      const text = typeof message.content === 'string' ? message.content : '';
      normalized.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: message.tool_call_id ?? 'tool_call_unknown',
            toolName: message.name ?? 'tool',
            output: {
              type: 'text',
              value: text,
            },
          },
        ],
      });
    }

    return normalized;
  }

  /**
   * 将 OpenAI-compatible 工具定义转换为 AI SDK `ToolSet`。
   */
  private toToolSet(tools: OpenAICompatTool[] | undefined): ToolSet | undefined {
    if (!tools || tools.length === 0) {
      return undefined;
    }

    const result: ToolSet = {};
    for (const item of tools) {
      const name = item.function.name;
      const parameters = item.function.parameters ?? { type: 'object', properties: {} };
      result[name] = tool({
        description: item.function.description ?? '',
        inputSchema: jsonSchema(parameters),
      });
    }
    return result;
  }

  /**
   * 将 SDK finish reason 转换为 OpenAI-compatible 风格值。
   */
  private normalizeFinishReason(reason: string | undefined): string | null {
    if (!reason) {
      return null;
    }
    if (reason === 'tool-calls') {
      return 'tool_calls';
    }
    return reason;
  }

  /**
   * 统一工具输入结构，确保始终为对象。
   */
  private normalizeToolInput(input: unknown): Record<string, unknown> {
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      return input as Record<string, unknown>;
    }
    return { value: input };
  }

  /**
   * 解析工具参数字符串。
   */
  private safeParseToolArguments(raw: string | Record<string, unknown>): unknown {
    if (typeof raw !== 'string') {
      return raw;
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return { raw };
    }
  }
}
