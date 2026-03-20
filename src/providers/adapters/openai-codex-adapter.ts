import crypto from 'node:crypto';

import { logError, logInfo } from '../../utils/logger.js';
import { getOpenAICodexToken, type OpenAICodexToken } from '../openai-codex-auth.js';
import type { LLMChatParams, OpenAICompatChatResult, OpenAICompatMessage, OpenAICompatTool } from '../types.js';
import { BaseProviderAdapter, type ProviderAdapterOptions } from './base.js';

const DEFAULT_CODEX_BASE_URL = 'https://chatgpt.com/backend-api';
const DEFAULT_CODEX_ORIGINATOR = 'nanobot';

type CodexInputItem = Record<string, unknown>;

/**
 * OpenAI Codex Adapter 初始化参数。
 */
export interface OpenAICodexAdapterOptions extends ProviderAdapterOptions {
  tokenProvider?: () => Promise<OpenAICodexToken>;
}

/**
 * 将非 ASCII 字符转为 `\\uXXXX`，保持日志内容可搜索。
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

function toReadableJsonForLog(payload: unknown, maxChars = 16000): string {
  const pretty = JSON.stringify(payload, null, 2);
  const ascii = escapeNonAscii(pretty);
  if (ascii.length <= maxChars) {
    return ascii;
  }
  return `${ascii.slice(0, maxChars)}\n...TRUNCATED totalChars=${ascii.length}`;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJson(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    result[key] = canonicalizeJson((value as Record<string, unknown>)[key]);
  }
  return result;
}

function stableAsciiJson(value: unknown): string {
  return escapeNonAscii(JSON.stringify(canonicalizeJson(value)));
}

function splitToolCallId(toolCallId: unknown): { callId: string; itemId: string | null } {
  if (typeof toolCallId === 'string' && toolCallId.trim().length > 0) {
    if (toolCallId.includes('|')) {
      const [callId, itemId] = toolCallId.split('|', 2);
      return {
        callId: callId || 'call_0',
        itemId: itemId || null,
      };
    }
    return {
      callId: toolCallId,
      itemId: null,
    };
  }

  return {
    callId: 'call_0',
    itemId: null,
  };
}

function stripModelPrefix(model: string): string {
  if (model.startsWith('openai-codex/') || model.startsWith('openai_codex/')) {
    return model.split('/', 2)[1] ?? model;
  }
  return model;
}

function buildPromptCacheKey(messages: OpenAICompatMessage[]): string {
  return crypto.createHash('sha256').update(stableAsciiJson(messages), 'utf8').digest('hex');
}

function friendlyError(statusCode: number, raw: string): string {
  if (statusCode === 429) {
    return 'ChatGPT usage quota exceeded or rate limit triggered. Please try again later.';
  }
  return `HTTP ${statusCode}: ${raw}`;
}

function mapFinishReason(status: string | null | undefined): string {
  if (status === 'incomplete') {
    return 'length';
  }
  if (status === 'failed' || status === 'cancelled') {
    return 'error';
  }
  return 'stop';
}

/**
 * OpenAI Codex Responses API 适配器。
 */
export class OpenAICodexAdapter extends BaseProviderAdapter {
  private readonly tokenProvider: () => Promise<OpenAICodexToken>;

  constructor(options: OpenAICodexAdapterOptions) {
    super(options);
    this.tokenProvider = options.tokenProvider ?? (() => getOpenAICodexToken({ fetchImpl: this.fetchImpl }));
  }

  /**
   * 调用 Codex Responses API，并将 SSE 事件归一化为统一结构。
   */
  async chat(params: LLMChatParams): Promise<OpenAICompatChatResult> {
    try {
      const auth = await this.resolveAuthContext();
      const { instructions, inputItems } = this.convertMessages(params.messages);
      const payload: Record<string, unknown> = {
        model: stripModelPrefix(params.model ?? this.defaultModel),
        store: false,
        stream: true,
        instructions,
        input: inputItems,
        text: { verbosity: 'medium' },
        include: ['reasoning.encrypted_content'],
        prompt_cache_key: buildPromptCacheKey(params.messages),
        tool_choice: params.toolChoice ?? 'auto',
        parallel_tool_calls: true,
      };

      if (typeof params.reasoningEffort === 'string' && params.reasoningEffort.trim().length > 0) {
        payload.reasoning = { effort: params.reasoningEffort.trim() };
      }
      if (params.tools && params.tools.length > 0) {
        payload.tools = this.convertTools(params.tools);
      }

      logInfo({
        module: 'providers.openai_codex',
        action: 'responses_request_payload',
        detail: `json=\n${toReadableJsonForLog(payload)}`,
      });

      const response = await this.fetchImpl(this.buildEndpoint(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'chatgpt-account-id': auth.accountId,
          'OpenAI-Beta': 'responses=experimental',
          originator: auth.originator,
          accept: 'text/event-stream',
          'content-type': 'application/json',
          ...this.extraHeaders,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const raw = await response.text();
        throw new Error(friendlyError(response.status, raw));
      }

      const consumed = await this.consumeSse(response);
      return {
        content: consumed.content,
        finishReason: consumed.finishReason,
        toolCalls: consumed.toolCalls,
        usage: null,
        raw: {
          responseStatus: consumed.responseStatus,
          eventCount: consumed.eventCount,
        },
      };
    } catch (error) {
      logError({
        module: 'providers.openai_codex',
        action: 'responses_request_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: error instanceof Error ? error.message : 'unknown_error',
      });
      return this.toErrorResult(
        new Error(`Error calling Codex: ${error instanceof Error ? error.message : 'unknown error'}`),
      );
    }
  }

  /**
   * 解析认证上下文；优先允许显式 token/accountId 覆盖。
   */
  private async resolveAuthContext(): Promise<{ accessToken: string; accountId: string; originator: string }> {
    const accountIdFromHeaders = this.readHeaderValue('chatgpt-account-id');
    const originator = this.readHeaderValue('originator') || DEFAULT_CODEX_ORIGINATOR;
    if (this.apiKey && accountIdFromHeaders) {
      return {
        accessToken: this.apiKey,
        accountId: accountIdFromHeaders,
        originator,
      };
    }

    const token = await this.tokenProvider();
    if (!token.access || !token.accountId) {
      throw new Error('OpenAI Codex token missing account_id');
    }

    return {
      accessToken: token.access,
      accountId: token.accountId,
      originator,
    };
  }

  /**
   * 将 OpenAI-compatible 消息转换为 Responses API `input` 项。
   */
  private convertMessages(messages: OpenAICompatMessage[]): { instructions: string; inputItems: CodexInputItem[] } {
    let instructions = '';
    const inputItems: CodexInputItem[] = [];

    for (const [index, message] of messages.entries()) {
      if (message.role === 'system') {
        instructions = typeof message.content === 'string' ? message.content : '';
        continue;
      }

      if (message.role === 'user') {
        inputItems.push(this.convertUserMessage(message.content));
        continue;
      }

      if (message.role === 'assistant') {
        if (typeof message.content === 'string' && message.content.length > 0) {
          inputItems.push({
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: message.content }],
            status: 'completed',
            id: `msg_${index}`,
          });
        }

        for (const toolCall of message.tool_calls ?? []) {
          const { callId, itemId } = splitToolCallId(toolCall.id);
          inputItems.push({
            type: 'function_call',
            id: itemId ?? `fc_${index}`,
            call_id: callId || `call_${index}`,
            name: toolCall.function.name,
            arguments:
              typeof toolCall.function.arguments === 'string'
                ? toolCall.function.arguments
                : JSON.stringify(toolCall.function.arguments ?? {}),
          });
        }
        continue;
      }

      const { callId } = splitToolCallId(message.tool_call_id);
      inputItems.push({
        type: 'function_call_output',
        call_id: callId,
        output:
          typeof message.content === 'string'
            ? message.content
            : JSON.stringify(message.content ?? '', null, 0),
      });
    }

    return { instructions, inputItems };
  }

  /**
   * 将用户消息转换为 Responses API 输入内容。
   */
  private convertUserMessage(content: OpenAICompatMessage['content']): CodexInputItem {
    if (typeof content === 'string') {
      return {
        role: 'user',
        content: [{ type: 'input_text', text: content }],
      };
    }

    if (Array.isArray(content)) {
      const converted: Array<Record<string, unknown>> = [];
      for (const item of content) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          continue;
        }

        if (item.type === 'text' && typeof item.text === 'string') {
          converted.push({
            type: 'input_text',
            text: item.text,
          });
          continue;
        }

        if (item.type === 'image_url') {
          const imageUrl = item.image_url;
          if (imageUrl && typeof imageUrl === 'object' && !Array.isArray(imageUrl)) {
            const url = (imageUrl as Record<string, unknown>).url;
            if (typeof url === 'string' && url.length > 0) {
              converted.push({
                type: 'input_image',
                image_url: url,
                detail: 'auto',
              });
            }
          }
        }
      }

      if (converted.length > 0) {
        return {
          role: 'user',
          content: converted,
        };
      }
    }

    return {
      role: 'user',
      content: [{ type: 'input_text', text: '' }],
    };
  }

  /**
   * 将 OpenAI function-calling schema 转为 Codex flat tools 格式。
   */
  private convertTools(tools: OpenAICompatTool[]): Array<Record<string, unknown>> {
    const converted: Array<Record<string, unknown>> = [];
    for (const tool of tools) {
      const fn = tool.type === 'function' ? tool.function : null;
      if (!fn?.name) {
        continue;
      }

      converted.push({
        type: 'function',
        name: fn.name,
        description: fn.description ?? '',
        parameters:
          fn.parameters && typeof fn.parameters === 'object' && !Array.isArray(fn.parameters)
            ? fn.parameters
            : {},
      });
    }
    return converted;
  }

  /**
   * 读取额外 header，兼容大小写差异。
   */
  private readHeaderValue(name: string): string {
    const lowered = name.toLowerCase();
    for (const [key, value] of Object.entries(this.extraHeaders)) {
      if (key.toLowerCase() === lowered) {
        return value;
      }
    }
    return '';
  }

  /**
   * 生成 Responses API 目标 URL。
   */
  private buildEndpoint(): string {
    const base = (this.baseURL || DEFAULT_CODEX_BASE_URL).replace(/\/$/, '');
    if (base.endsWith('/codex/responses')) {
      return base;
    }
    return `${base}/codex/responses`;
  }

  private async *readSseEvents(response: Response): AsyncGenerator<Record<string, unknown>> {
    if (!response.body) {
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const dataLines: string[] = [];

    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }

      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const normalized = line.replace(/\r$/, '');
        if (normalized === '') {
          if (dataLines.length === 0) {
            continue;
          }

          const payload = dataLines.join('\n').trim();
          dataLines.length = 0;
          if (!payload || payload === '[DONE]') {
            continue;
          }

          try {
            yield JSON.parse(payload) as Record<string, unknown>;
          } catch {
            // Codex 偶发非 JSON 片段时跳过，避免整轮失败。
          }
          continue;
        }

        if (normalized.startsWith('data:')) {
          dataLines.push(normalized.slice(5).trim());
        }
      }
    }

    const tail = buffer.replace(/\r$/, '').trim();
    if (tail.startsWith('data:')) {
      try {
        yield JSON.parse(tail.slice(5).trim()) as Record<string, unknown>;
      } catch {
        // 末尾残片无法解析时直接忽略。
      }
    }
  }

  /**
   * 消费 Codex SSE 事件流。
   */
  private async consumeSse(response: Response): Promise<{
    content: string;
    toolCalls: OpenAICompatChatResult['toolCalls'];
    finishReason: string;
    responseStatus: string | null;
    eventCount: number;
  }> {
    let content = '';
    const toolCalls: OpenAICompatChatResult['toolCalls'] = [];
    const toolCallBuffers = new Map<string, { id: string; name: string; arguments: string }>();
    let finishReason = 'stop';
    let responseStatus: string | null = null;
    let eventCount = 0;

    for await (const event of this.readSseEvents(response)) {
      eventCount += 1;
      const type = typeof event.type === 'string' ? event.type : '';

      if (type === 'response.output_item.added') {
        const item = event.item;
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const record = item as Record<string, unknown>;
          if (record.type === 'function_call' && typeof record.call_id === 'string') {
            toolCallBuffers.set(record.call_id, {
              id: typeof record.id === 'string' ? record.id : 'fc_0',
              name: typeof record.name === 'string' ? record.name : 'tool',
              arguments: typeof record.arguments === 'string' ? record.arguments : '',
            });
          }
        }
        continue;
      }

      if (type === 'response.output_text.delta') {
        if (typeof event.delta === 'string') {
          content += event.delta;
        }
        continue;
      }

      if (type === 'response.function_call_arguments.delta') {
        if (typeof event.call_id === 'string' && typeof event.delta === 'string') {
          const current = toolCallBuffers.get(event.call_id);
          if (current) {
            current.arguments += event.delta;
          }
        }
        continue;
      }

      if (type === 'response.function_call_arguments.done') {
        if (typeof event.call_id === 'string' && typeof event.arguments === 'string') {
          const current = toolCallBuffers.get(event.call_id);
          if (current) {
            current.arguments = event.arguments;
          }
        }
        continue;
      }

      if (type === 'response.output_item.done') {
        const item = event.item;
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          continue;
        }

        const record = item as Record<string, unknown>;
        if (record.type !== 'function_call' || typeof record.call_id !== 'string') {
          continue;
        }

        const buffer = toolCallBuffers.get(record.call_id);
        const itemId = typeof record.id === 'string' ? record.id : buffer?.id ?? 'fc_0';
        const name = typeof record.name === 'string' ? record.name : buffer?.name ?? 'tool';
        const rawArguments =
          typeof buffer?.arguments === 'string' && buffer.arguments.length > 0
            ? buffer.arguments
            : typeof record.arguments === 'string'
              ? record.arguments
              : '{}';
        toolCalls.push({
          id: `${record.call_id}|${itemId}`,
          name,
          rawArguments,
          arguments: this.normalizeToolInput(this.safeParseToolArguments(rawArguments)),
        });
        continue;
      }

      if (type === 'response.completed') {
        const responseValue = event.response;
        if (responseValue && typeof responseValue === 'object' && !Array.isArray(responseValue)) {
          const status = (responseValue as Record<string, unknown>).status;
          responseStatus = typeof status === 'string' ? status : null;
          finishReason = mapFinishReason(responseStatus);
        }
        continue;
      }

      if (type === 'error' || type === 'response.failed') {
        throw new Error('Codex response failed');
      }
    }

    return {
      content,
      toolCalls,
      finishReason,
      responseStatus,
      eventCount,
    };
  }
}
