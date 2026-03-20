import { generateText, jsonSchema, tool, type ModelMessage, type ToolSet } from 'ai';

import { normalizeToolCallId } from '../tool-call-id.js';
import type {
  LLMChatParams,
  LLMProviderAdapter,
  OpenAICompatChatResult,
  OpenAICompatMessage,
  OpenAICompatTool,
} from '../types.js';

/**
 * `generateText` 可替换实现（用于测试注入）。
 */
export type GenerateTextImpl = typeof generateText;

/**
 * Provider Adapter 初始化参数。
 */
export interface ProviderAdapterOptions {
  apiKey?: string;
  baseURL?: string;
  defaultModel?: string;
  extraHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
  project?: string;
  location?: string;
  modelOverrides?: Record<string, unknown>;
  generateTextImpl?: GenerateTextImpl;
}

/**
 * Provider Adapter 基类。
 *
 * 目标：
 * 1. 统一不同 SDK 的 message/tool 映射逻辑。
 * 2. 统一 tool_calls 与 usage 的返回结构。
 */
export abstract class BaseProviderAdapter implements LLMProviderAdapter {
  protected readonly apiKey: string;
  protected readonly baseURL: string;
  protected readonly defaultModel: string;
  protected readonly extraHeaders: Record<string, string>;
  protected readonly fetchImpl: typeof fetch;
  protected readonly project: string;
  protected readonly location: string;
  protected readonly modelOverrides: Record<string, unknown>;
  protected readonly generateTextImpl: GenerateTextImpl;

  constructor(options: ProviderAdapterOptions) {
    this.apiKey = (options.apiKey ?? '').trim();
    this.baseURL = (options.baseURL ?? '').trim();
    this.defaultModel = options.defaultModel ?? 'anthropic/claude-opus-4-5';
    this.extraHeaders = { ...(options.extraHeaders ?? {}) };
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.project = (options.project ?? '').trim();
    this.location = (options.location ?? 'us-central1').trim();
    this.modelOverrides = { ...(options.modelOverrides ?? {}) };
    this.generateTextImpl = options.generateTextImpl ?? generateText;
  }

  /**
   * 发送聊天请求。
   */
  abstract chat(params: LLMChatParams): Promise<OpenAICompatChatResult>;

  /**
   * 返回默认模型。
   */
  getDefaultModel(): string {
    return this.defaultModel;
  }

  /**
   * 将 OpenAI-compatible 消息转换为 AI SDK `ModelMessage`。
   */
  protected toModelMessages(messages: OpenAICompatMessage[]): ModelMessage[] {
    const normalized: ModelMessage[] = [];

    for (const message of messages) {
      if (message.role === 'system') {
        normalized.push({ role: 'system', content: typeof message.content === 'string' ? message.content : '' });
        continue;
      }

      if (message.role === 'user') {
        normalized.push({ role: 'user', content: typeof message.content === 'string' ? message.content : '' });
        continue;
      }

      if (message.role === 'assistant') {
        const parts: Array<
          | { type: 'text'; text: string }
          | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
        > = [];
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
        normalized.push({ role: 'assistant', content: parts.length === 0 ? '' : parts });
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
  protected toToolSet(tools: OpenAICompatTool[] | undefined): ToolSet | undefined {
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
   * 执行 `generateText` 并归一化返回结构。
   */
  protected async runGenerateText(model: unknown, params: LLMChatParams): Promise<OpenAICompatChatResult> {
    const normalizedTemperature =
      typeof this.modelOverrides.temperature === 'number'
        ? this.modelOverrides.temperature
        : (params.temperature ?? 0.7);
    const normalizedMaxTokens =
      typeof this.modelOverrides.max_tokens === 'number'
        ? this.modelOverrides.max_tokens
        : (params.maxTokens ?? 8192);

    const toolSet = this.toToolSet(params.tools);
    const request: Record<string, unknown> = {
      model,
      messages: this.toModelMessages(params.messages),
      maxOutputTokens: normalizedMaxTokens,
      temperature: normalizedTemperature,
    };

    if (toolSet) {
      request.tools = toolSet;
      request.toolChoice = this.toSdkToolChoice(params.toolChoice);
    }

    const response = await this.generateTextImpl(request as Parameters<GenerateTextImpl>[0]);

    return {
      content: response.text,
      finishReason: this.normalizeFinishReason(response.finishReason),
      toolCalls: response.toolCalls.map((item, index) => {
        const fallbackId = `call${index + 1}`;
        const id = normalizeToolCallId(item.toolCallId ?? fallbackId);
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
  }

  /**
   * 统一错误返回。
   */
  protected toErrorResult(error: unknown): OpenAICompatChatResult {
    return {
      content: `Error calling LLM: ${error instanceof Error ? error.message : 'unknown error'}`,
      finishReason: 'error',
      toolCalls: [],
      usage: null,
      raw: {},
    };
  }

  /**
   * 校验必填配置。
   */
  protected checkRequiredSettings(settings: Array<{ key: string; value: string }>): string[] {
    return settings.filter((item) => !item.value).map((item) => item.key);
  }

  /**
   * 将 SDK finish reason 转换为 OpenAI-compatible 风格值。
   */
  protected normalizeFinishReason(reason: string | undefined): string | null {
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
  protected normalizeToolInput(input: unknown): Record<string, unknown> {
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      return input as Record<string, unknown>;
    }
    return { value: input };
  }

  /**
   * 将统一 `toolChoice` 转成 AI SDK 侧的工具选择结构。
   *
   * 说明：
   * 1. 上游允许显式指定函数名，TS 侧需要映射成 AI SDK 的 `tool` 选择模式。
   * 2. 未指定时继续保持 `auto`，避免破坏现有 provider 行为。
   */
  protected toSdkToolChoice(
    toolChoice: LLMChatParams['toolChoice'],
  ): 'auto' | 'none' | { type: 'tool'; toolName: string } {
    if (!toolChoice || toolChoice === 'auto') {
      return 'auto';
    }
    if (toolChoice === 'none') {
      return 'none';
    }
    return {
      type: 'tool',
      toolName: toolChoice.function.name,
    };
  }

  /**
   * 解析工具参数字符串。
   */
  protected safeParseToolArguments(raw: string | Record<string, unknown>): unknown {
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
