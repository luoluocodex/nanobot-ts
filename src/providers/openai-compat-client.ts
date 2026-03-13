import { logError, logInfo } from '../utils/logger.js';
import { normalizeToolCallId } from './tool-call-id.js';
import type {
  NormalizedToolCall,
  OpenAICompatChatRequest,
  OpenAICompatChatResult,
  OpenAICompatStreamChunk,
  OpenAICompatToolCall,
} from './types.js';

interface OpenAIChatCompletionChoice {
  message?: {
    content?: string | null;
    tool_calls?: OpenAICompatToolCall[];
    reasoning_content?: string | null;
    thinking_blocks?: Array<Record<string, unknown>>;
  };
  delta?: {
    content?: string;
    tool_calls?: OpenAICompatToolCall[];
  };
  finish_reason?: string | null;
}

interface OpenAIChatCompletionResponse {
  choices?: OpenAIChatCompletionChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  [key: string]: unknown;
}

/**
 * 将非 ASCII 字符转为 \\uXXXX，满足日志 ASCII 约束。
 */
function escapeNonAscii(input: string): string {
  return input.replace(/[^\x20-\x7E\n\r\t]/g, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0xffff) {
      return `\\u${code.toString(16).padStart(4, '0')}`;
    }

    const base = code - 0x10000;
    const high = 0xd800 + ((base >> 10) & 0x3ff);
    const low = 0xdc00 + (base & 0x3ff);
    return `\\u${high.toString(16)}\\u${low.toString(16)}`;
  });
}

/**
 * 将请求体转成“可读 + 可控长度”的 JSON 日志文本。
 */
function toReadableJsonForLog(payload: unknown, maxChars = 16000): string {
  const pretty = JSON.stringify(payload, null, 2);
  const ascii = escapeNonAscii(pretty);
  if (ascii.length <= maxChars) {
    return ascii;
  }
  return `${ascii.slice(0, maxChars)}\n...TRUNCATED totalChars=${ascii.length}`;
}

/**
 * OpenAI-compatible HTTP 错误对象。
 * 目的：让上层可以按状态码与错误体做可控降级（例如关闭 function calling 重试）。
 */
export class OpenAICompatHttpError extends Error {
  readonly status: number;
  readonly statusText: string;
  readonly responseBody: string;

  constructor(params: { status: number; statusText: string; responseBody: string }) {
    super(`OpenAI-compatible request failed: ${params.status} ${params.statusText}`);
    this.name = 'OpenAICompatHttpError';
    this.status = params.status;
    this.statusText = params.statusText;
    this.responseBody = params.responseBody;
  }
}

/**
 * OpenAI-compatible HTTP 客户端。
 */
export class OpenAICompatClient {
  private readonly baseURL: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  /**
   * 初始化客户端。
   */
  constructor(params: { baseURL: string; headers: Record<string, string>; fetchImpl?: typeof fetch }) {
    this.baseURL = params.baseURL.replace(/\/$/, '');
    this.headers = { ...params.headers };
    this.fetchImpl = params.fetchImpl ?? fetch;
  }

  /**
   * 将 tool_calls.arguments 统一转换为对象。
   */
  static normalizeToolCalls(toolCalls: OpenAICompatToolCall[] | undefined): NormalizedToolCall[] {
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

  private buildEndpoint(pathname: string): string {
    return `${this.baseURL}${pathname}`;
  }

  /**
   * 发送非流式 chat.completions 请求。
   */
  async chat(request: OpenAICompatChatRequest): Promise<OpenAICompatChatResult> {
    const payload = {
      model: request.model,
      messages: request.messages,
      tools: request.tools,
      tool_choice: request.tool_choice,
      max_tokens: request.max_tokens,
      temperature: request.temperature,
      stream: false,
      ...(request.extraBody ?? {}),
    };

    logInfo({
      module: 'providers.openai_client',
      action: 'chat_request_payload',
      detail: `json=\n${toReadableJsonForLog(payload)}`,
    });

    const response = await this.fetchImpl(this.buildEndpoint('/chat/completions'), {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const body = await response.text();
      logError({
        module: 'providers.openai_client',
        action: 'chat_request_failed',
        errorType: `HTTP_${response.status}`,
        detail: `statusText=${response.statusText} body=${body.slice(0, 500)}`,
      });
      throw new OpenAICompatHttpError({
        status: response.status,
        statusText: response.statusText,
        responseBody: body,
      });
    }

    const data = (await response.json()) as OpenAIChatCompletionResponse;
    const choice = data.choices?.[0];
    const content = choice?.message?.content ?? '';
    const toolCalls = OpenAICompatClient.normalizeToolCalls(choice?.message?.tool_calls);

    return {
      content,
      finishReason: choice?.finish_reason ?? null,
      toolCalls,
      reasoningContent: choice?.message?.reasoning_content ?? null,
      thinkingBlocks: Array.isArray(choice?.message?.thinking_blocks) ? choice?.message?.thinking_blocks : undefined,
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

  private async *readSseLines(response: Response): AsyncGenerator<string> {
    if (!response.body) {
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) {
          continue;
        }
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') {
          continue;
        }
        yield payload;
      }
    }

    if (buffer.trim().startsWith('data:')) {
      const payload = buffer.trim().slice(5).trim();
      if (payload && payload !== '[DONE]') {
        yield payload;
      }
    }
  }

  /**
   * 发送流式 chat.completions 请求，并返回增量事件。
   */
  async *chatStream(request: OpenAICompatChatRequest): AsyncGenerator<OpenAICompatStreamChunk> {
    const payload = {
      model: request.model,
      messages: request.messages,
      tools: request.tools,
      tool_choice: request.tool_choice,
      max_tokens: request.max_tokens,
      temperature: request.temperature,
      stream: true,
      ...(request.extraBody ?? {}),
    };

    logInfo({
      module: 'providers.openai_client',
      action: 'chat_stream_payload',
      detail: `json=\n${toReadableJsonForLog(payload)}`,
    });

    const response = await this.fetchImpl(this.buildEndpoint('/chat/completions'), {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const body = await response.text();
      logError({
        module: 'providers.openai_client',
        action: 'chat_stream_failed',
        errorType: `HTTP_${response.status}`,
        detail: `statusText=${response.statusText} body=${body.slice(0, 500)}`,
      });
      throw new OpenAICompatHttpError({
        status: response.status,
        statusText: response.statusText,
        responseBody: body,
      });
    }

    for await (const line of this.readSseLines(response)) {
      const data = JSON.parse(line) as OpenAIChatCompletionResponse;
      const choice = data.choices?.[0];
      const toolCallsDelta = choice?.delta?.tool_calls ?? [];
      yield {
        contentDelta: choice?.delta?.content ?? '',
        toolCallsDelta,
        finishReason: choice?.finish_reason ?? null,
        raw: data as Record<string, unknown>,
      };
    }
  }
}
