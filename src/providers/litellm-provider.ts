import { logWarn } from '../utils/logger.js';
import { OpenAICompatClient } from './openai-compat-client.js';
import type { OpenAICompatChatResult, OpenAICompatMessage, OpenAICompatTool } from './types.js';

/**
 * LiteLLMProvider 的 TypeScript 等价实现。
 *
 * 说明：
 * 1. 本项目遵循 AGENTS 约束，统一走 OpenAI-compatible 协议，不引入 Python LiteLLM 运行时。
 * 2. 该类保留上游同名入口语义，内部委托给 `OpenAICompatClient` 完成请求。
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
   * 发送对话请求；语义对齐上游 `chat(messages, tools, model, max_tokens, temperature)`。
   */
  async chat(params: {
    messages: OpenAICompatMessage[];
    tools?: OpenAICompatTool[];
    model?: string;
    maxTokens?: number;
    temperature?: number;
  }): Promise<OpenAICompatChatResult> {
    if (!this.apiBase || !this.apiKey) {
      const missing = [
        this.apiBase ? null : 'apiBase',
        this.apiKey ? null : 'apiKey',
      ]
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

    const client = new OpenAICompatClient({
      baseURL: this.apiBase,
      fetchImpl: this.fetchImpl,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
        ...this.extraHeaders,
      },
    });

    try {
      const request = {
        model: params.model ?? this.defaultModel,
        messages: params.messages,
        tool_choice: params.tools && params.tools.length > 0 ? 'auto' as const : 'none' as const,
        max_tokens: params.maxTokens ?? 4096,
        temperature: params.temperature ?? 0.7,
      };
      return await client.chat({
        ...request,
        ...(params.tools && params.tools.length > 0 ? { tools: params.tools } : {}),
      });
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
}
