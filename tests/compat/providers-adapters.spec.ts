import { describe, expect, test, vi } from 'vitest';

import { AnthropicAdapter } from '../../src/providers/adapters/anthropic-adapter.js';
import { AzureOpenAIAdapter } from '../../src/providers/adapters/azure-openai-adapter.js';
import { GeminiVertexAdapter } from '../../src/providers/adapters/gemini-vertex-adapter.js';
import { OpenAICodexAdapter } from '../../src/providers/adapters/openai-codex-adapter.js';
import { OpenAICompatAdapter } from '../../src/providers/adapters/openai-compat-adapter.js';
import { OpenRouterAdapter } from '../../src/providers/adapters/openrouter-adapter.js';
import { VolcengineAdapter } from '../../src/providers/adapters/volcengine-adapter.js';
import { LiteLLMProvider } from '../../src/providers/litellm-provider.js';
import { ProviderFactory } from '../../src/providers/provider-factory.js';
import type { ResolvedProvider } from '../../src/providers/types.js';

/**
 * 兼容 `Headers` / 数组 / 普通对象三种 header 结构读取方式。
 */
function readHeaderValue(headers: HeadersInit | undefined, key: string): string {
  if (!headers) {
    return '';
  }

  const lowered = key.toLowerCase();
  if (headers instanceof Headers) {
    return headers.get(key) ?? headers.get(lowered) ?? '';
  }

  if (Array.isArray(headers)) {
    const matched = headers.find(([headerKey]) => headerKey.toLowerCase() === lowered);
    return matched?.[1] ?? '';
  }

  const record = headers as Record<string, string>;
  for (const [headerKey, headerValue] of Object.entries(record)) {
    if (headerKey.toLowerCase() === lowered) {
      return headerValue;
    }
  }
  return '';
}

function createGenerateTextResult() {
  return {
    text: 'native-ok',
    finishReason: 'tool-calls',
    toolCalls: [
      {
        toolCallId: 'call_1',
        toolName: 'filesystem',
        input: { path: 'notes.txt' },
      },
    ],
    usage: {
      inputTokens: 11,
      outputTokens: 7,
      totalTokens: 18,
    },
    warnings: [],
    request: {},
    response: {},
    providerMetadata: {},
  };
}

function createSseResponse(events: Array<Record<string, unknown>>): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(encoder.encode(body), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('provider native adapters', () => {
  test('openrouter adapter returns normalized tool calls', async () => {
    const generateTextMock = vi.fn(async () => createGenerateTextResult());
    const adapter = new OpenRouterAdapter({
      apiKey: 'sk-or-v1-test',
      baseURL: 'https://openrouter.ai/api/v1',
      defaultModel: 'openrouter/gpt-4o-mini',
      generateTextImpl: generateTextMock,
    });

    const result = await adapter.chat({
      model: 'openrouter/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'filesystem',
            description: 'fs',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
              },
            },
          },
        },
      ],
    });

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(result.finishReason).toBe('tool_calls');
    expect(result.toolCalls[0]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
    expect(result.toolCalls[0]?.name).toBe('filesystem');
    expect(result.toolCalls[0]?.arguments).toEqual({ path: 'notes.txt' });
  });

  test('anthropic adapter maps response to unified structure', async () => {
    const generateTextMock = vi.fn(async () => createGenerateTextResult());

    const adapter = new AnthropicAdapter({
      apiKey: 'anthropic-key',
      defaultModel: 'anthropic/claude-sonnet-4-5',
      generateTextImpl: generateTextMock,
    });

    const result = await adapter.chat({
      messages: [{ role: 'user', content: 'hello' }],
    });

    expect(result.content).toBe('native-ok');
    expect(result.usage?.totalTokens).toBe(18);
  });

  test('gemini vertex adapter validates project/location', async () => {
    const adapter = new GeminiVertexAdapter({
      apiKey: 'gemini-key',
      defaultModel: 'gemini/gemini-2.5-flash',
    });

    const result = await adapter.chat({
      messages: [{ role: 'user', content: 'hello' }],
    });

    expect(result.finishReason).toBe('error');
    expect(result.content).toContain('missing provider config');
    expect(result.content).toContain('project');
  });

  test('volcengine adapter sends native request and normalizes tool calls', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'filesystem',
                      arguments: '{"path":"README.md"}',
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 15,
            completion_tokens: 6,
            total_tokens: 21,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const adapter = new VolcengineAdapter({
      apiKey: 'volcengine-key',
      baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
      defaultModel: 'doubao-seed-1-8-251228',
      fetchImpl: fetchMock,
    });

    const result = await adapter.chat({
      messages: [{ role: 'user', content: 'read README' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'filesystem',
            parameters: { type: 'object' },
          },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://ark.cn-beijing.volces.com/api/v3/chat/completions');
    expect(readHeaderValue(init?.headers as HeadersInit | undefined, 'authorization')).toBe('Bearer volcengine-key');
    expect(result.finishReason).toBe('tool_calls');
    expect(result.toolCalls[0]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
    expect(result.toolCalls[0]?.name).toBe('filesystem');
    expect(result.toolCalls[0]?.arguments).toEqual({ path: 'README.md' });
  });

  test('azure openai adapter uses deployment endpoint and api-key header', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: 'azure-ok',
              },
            },
          ],
          usage: {
            prompt_tokens: 9,
            completion_tokens: 6,
            total_tokens: 15,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const adapter = new AzureOpenAIAdapter({
      apiKey: 'azure-key',
      baseURL: 'https://demo-resource.openai.azure.com',
      defaultModel: 'gpt-4o-deployment',
      fetchImpl: fetchMock,
    });

    const result = await adapter.chat({
      messages: [{ role: 'user', content: 'hello' }],
      model: 'custom-deploy',
      reasoningEffort: 'medium',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://demo-resource.openai.azure.com/openai/deployments/custom-deploy/chat/completions?api-version=2024-10-21',
    );
    expect(readHeaderValue(init?.headers as HeadersInit | undefined, 'api-key')).toBe('azure-key');
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      max_completion_tokens?: number;
      reasoning_effort?: string;
      temperature?: number;
    };
    expect(body.max_completion_tokens).toBe(8192);
    expect(body.reasoning_effort).toBe('medium');
    expect(body.temperature).toBeUndefined();
    expect(result.content).toBe('azure-ok');
    expect(result.usage?.totalTokens).toBe(15);
  });

  test('openai codex adapter sends responses payload and parses SSE tool calls', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return createSseResponse([
        {
          type: 'response.output_item.added',
          item: {
            type: 'function_call',
            call_id: 'call_prev',
            id: 'fc_prev',
            name: 'filesystem',
            arguments: '',
          },
        },
        {
          type: 'response.function_call_arguments.delta',
          call_id: 'call_prev',
          delta: '{\"path\":\"README.md\"}',
        },
        {
          type: 'response.output_text.delta',
          delta: 'codex-ok',
        },
        {
          type: 'response.output_item.done',
          item: {
            type: 'function_call',
            call_id: 'call_prev',
            id: 'fc_prev',
            name: 'filesystem',
            arguments: '{\"path\":\"README.md\"}',
          },
        },
        {
          type: 'response.completed',
          response: {
            status: 'completed',
          },
        },
      ]);
    });

    const adapter = new OpenAICodexAdapter({
      baseURL: 'https://chatgpt.com/backend-api',
      defaultModel: 'openai-codex/gpt-5.1-codex',
      fetchImpl: fetchMock,
      tokenProvider: async () => ({
        access: 'codex-access-token',
        refresh: 'codex-refresh-token',
        expires: Date.now() + 60_000,
        accountId: 'acct_test',
      }),
    });

    const result = await adapter.chat({
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'hello' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_old|fc_old',
              type: 'function',
              function: {
                name: 'filesystem',
                arguments: '{\"path\":\"old.md\"}',
              },
            },
          ],
        },
        {
          role: 'tool',
          name: 'filesystem',
          tool_call_id: 'call_old|fc_old',
          content: '{\"ok\":true}',
        },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'filesystem',
            description: 'read file',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
              },
            },
          },
        },
      ],
      reasoningEffort: 'medium',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://chatgpt.com/backend-api/codex/responses');
    expect(readHeaderValue(init?.headers as HeadersInit | undefined, 'authorization')).toBe(
      'Bearer codex-access-token',
    );
    expect(readHeaderValue(init?.headers as HeadersInit | undefined, 'chatgpt-account-id')).toBe('acct_test');
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      model?: string;
      instructions?: string;
      input?: Array<Record<string, unknown>>;
      reasoning?: { effort?: string };
      tools?: Array<Record<string, unknown>>;
    };
    expect(body.model).toBe('gpt-5.1-codex');
    expect(body.instructions).toBe('system prompt');
    expect(body.reasoning?.effort).toBe('medium');
    expect(Array.isArray(body.tools)).toBe(true);
    expect(body.input).toEqual([
      {
        role: 'user',
        content: [{ type: 'input_text', text: 'hello' }],
      },
      {
        type: 'function_call',
        id: 'fc_old',
        call_id: 'call_old',
        name: 'filesystem',
        arguments: '{\"path\":\"old.md\"}',
      },
      {
        type: 'function_call_output',
        call_id: 'call_old',
        output: '{\"ok\":true}',
      },
    ]);
    expect(result.content).toBe('codex-ok');
    expect(result.finishReason).toBe('stop');
    expect(result.toolCalls).toEqual([
      {
        id: 'call_prev|fc_prev',
        name: 'filesystem',
        rawArguments: '{\"path\":\"README.md\"}',
        arguments: { path: 'README.md' },
      },
    ]);
  });
});

describe('litellm provider fallback', () => {
  test('falls back to openai-compatible when native adapter fails', async () => {
    const generateTextMock = vi.fn(async () => {
      throw new Error('native adapter failed');
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'fallback-ok',
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const resolvedProvider: ResolvedProvider = {
      name: 'anthropic',
      logicalName: 'anthropic',
      model: 'anthropic/claude-sonnet-4-5',
      resolvedModel: 'claude-sonnet-4-5',
      apiKey: 'anthropic-key',
      baseURL: 'https://api.example.com/v1',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer anthropic-key',
      },
      configKey: 'anthropic',
      source: 'model_match',
      providerKind: 'anthropic',
      modelOverrides: {},
      settings: {
        extraHeaders: {},
      },
    };

    const provider = new LiteLLMProvider({
      resolvedProvider,
      providerFactory: new ProviderFactory({
        fetchImpl: fetchMock,
        generateTextImpl: generateTextMock,
      }),
    });

    const result = await provider.chat({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'anthropic/claude-sonnet-4-5',
    });

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.content).toBe('fallback-ok');
    expect(result.finishReason).toBe('stop');
  });

  test('openai-compatible adapter retries without tools when model lacks function calling', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          error: {
            code: 'InvalidParameter',
            message:
              'the requested model does not support function calling, please switch to a different model',
            type: 'BadRequest',
          },
        }),
        { status: 400, statusText: 'Bad Request', headers: { 'content-type': 'application/json' } },
      );
    });
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'fallback-without-tools-ok',
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 8,
            completion_tokens: 4,
            total_tokens: 12,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const adapter = new OpenAICompatAdapter({
      apiKey: 'test-key',
      baseURL: 'https://api.example.com/v1',
      defaultModel: 'doubao-seed-1-8-250615',
      fetchImpl: fetchMock,
    });

    const result = await adapter.chat({
      model: 'doubao-seed-1-8-250615',
      messages: [{ role: 'user', content: 'hello' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'filesystem',
            parameters: { type: 'object' },
          },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondCallBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body ?? '{}')) as {
      tool_choice?: string;
      tools?: unknown[];
    };
    expect(secondCallBody.tool_choice).toBe('none');
    expect(secondCallBody.tools).toBeUndefined();
    expect(result.content).toBe('fallback-without-tools-ok');
    expect(result.finishReason).toBe('stop');
  });

  test('openai-compatible adapter forwards reasoning_effort through extraBody', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'ok',
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const adapter = new OpenAICompatAdapter({
      apiKey: 'test-key',
      baseURL: 'https://api.example.com/v1',
      fetchImpl: fetchMock,
    });

    await adapter.chat({
      messages: [{ role: 'user', content: 'hello' }],
      reasoningEffort: 'high',
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      reasoning_effort?: string;
    };
    expect(body.reasoning_effort).toBe('high');
  });

  test('openai-compatible adapter forwards named function tool_choice', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                tool_calls: [],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const adapter = new OpenAICompatAdapter({
      apiKey: 'test-key',
      baseURL: 'https://api.example.com/v1',
      fetchImpl: fetchMock,
    });

    await adapter.chat({
      messages: [{ role: 'user', content: 'archive this' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'save_memory',
            parameters: { type: 'object' },
          },
        },
      ],
      toolChoice: {
        type: 'function',
        function: {
          name: 'save_memory',
        },
      },
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      tool_choice?: { type?: string; function?: { name?: string } };
    };
    expect(body.tool_choice).toEqual({
      type: 'function',
      function: {
        name: 'save_memory',
      },
    });
  });
});
