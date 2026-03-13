import { describe, expect, test, vi } from 'vitest';

import { LiteLLMProvider } from '../../src/providers/litellm-provider.js';

describe('litellm provider (node sdk special handling)', () => {
  test('returns error result when apiBase or apiKey is missing', async () => {
    const provider = new LiteLLMProvider({
      apiBase: '',
      apiKey: '',
    });

    const result = await provider.chat({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(result.finishReason).toBe('error');
    expect(result.content).toContain('missing provider config');
    expect(result.toolCalls).toHaveLength(0);
  });

  test('sends chat completion request and maps text/usage', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-001',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: 'hello from sdk',
              },
            },
          ],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 7,
            total_tokens: 19,
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });

    const provider = new LiteLLMProvider({
      apiBase: 'https://api.example.com/v1/',
      apiKey: 'test-key',
      fetchImpl: fetchMock,
    });

    const result = await provider.chat({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://api.example.com/v1/chat/completions');
    expect(init?.method).toBe('POST');
    expect(result.content).toBe('hello from sdk');
    expect(result.finishReason).toBe('stop');
    expect(result.usage?.promptTokens).toBe(12);
    expect(result.usage?.completionTokens).toBe(7);
    expect(result.usage?.totalTokens).toBe(19);
  });

  test('maps tool calls to normalized structure', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-002',
          choices: [
            {
              index: 0,
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'search_web',
                      arguments: '{"query":"nanobot"}',
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 20,
            completion_tokens: 10,
            total_tokens: 30,
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });

    const provider = new LiteLLMProvider({
      apiBase: 'https://api.example.com/v1',
      apiKey: 'test-key',
      fetchImpl: fetchMock,
    });

    const result = await provider.chat({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'find' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'search_web',
            description: 'search web',
            parameters: {
              type: 'object',
              properties: {
                query: { type: 'string' },
              },
              required: ['query'],
            },
          },
        },
      ],
    });

    expect(result.finishReason).toBe('tool_calls');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
    expect(result.toolCalls[0]?.name).toBe('search_web');
    expect(result.toolCalls[0]?.arguments).toEqual({ query: 'nanobot' });
  });

  test('wraps provider calls with optional langsmith traceable loader when enabled', async () => {
    const originalApiKey = process.env.LANGSMITH_API_KEY;
    const originalTracing = process.env.LANGSMITH_TRACING;
    process.env.LANGSMITH_API_KEY = 'ls-test-key';
    process.env.LANGSMITH_TRACING = 'true';

    try {
      const fetchMock = vi.fn<typeof fetch>(async () => {
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-003',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: 'traced',
                },
              },
            ],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      });

      const traceable = vi.fn(
        <Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) =>
          async (...args: Args): Promise<Result> => await fn(...args),
      );
      const langSmithTraceLoader = vi.fn(async () => ({ traceable }));

      const provider = new LiteLLMProvider({
        apiBase: 'https://api.example.com/v1',
        apiKey: 'test-key',
        fetchImpl: fetchMock,
        langSmithTraceLoader,
      });

      await expect(
        provider.chat({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hi' }],
        }),
      ).resolves.toMatchObject({ content: 'traced', finishReason: 'stop' });
      await expect(
        provider.chat({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'again' }],
        }),
      ).resolves.toMatchObject({ content: 'traced', finishReason: 'stop' });

      expect(langSmithTraceLoader).toHaveBeenCalledTimes(1);
      expect(traceable).toHaveBeenCalledTimes(1);
      const [wrappedFn, options] = traceable.mock.calls[0] ?? [];
      expect(typeof wrappedFn).toBe('function');
      expect(options).toMatchObject({
        name: 'LiteLLMProvider.openai',
        run_type: 'llm',
      });
    } finally {
      if (originalApiKey === undefined) {
        delete process.env.LANGSMITH_API_KEY;
      } else {
        process.env.LANGSMITH_API_KEY = originalApiKey;
      }
      if (originalTracing === undefined) {
        delete process.env.LANGSMITH_TRACING;
      } else {
        process.env.LANGSMITH_TRACING = originalTracing;
      }
    }
  });

  test('falls back to direct chat when optional langsmith dependency is unavailable', async () => {
    const originalApiKey = process.env.LANGSMITH_API_KEY;
    const originalTracing = process.env.LANGSMITH_TRACING;
    process.env.LANGSMITH_API_KEY = 'ls-test-key';
    process.env.LANGSMITH_TRACING = 'true';

    try {
      const fetchMock = vi.fn<typeof fetch>(async () => {
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-004',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: 'fallback works',
                },
              },
            ],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      });
      const langSmithTraceLoader = vi.fn(async () => {
        throw new Error('module not found');
      });

      const provider = new LiteLLMProvider({
        apiBase: 'https://api.example.com/v1',
        apiKey: 'test-key',
        fetchImpl: fetchMock,
        langSmithTraceLoader,
      });

      await expect(
        provider.chat({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hi' }],
        }),
      ).resolves.toMatchObject({ content: 'fallback works', finishReason: 'stop' });

      expect(langSmithTraceLoader).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      if (originalApiKey === undefined) {
        delete process.env.LANGSMITH_API_KEY;
      } else {
        process.env.LANGSMITH_API_KEY = originalApiKey;
      }
      if (originalTracing === undefined) {
        delete process.env.LANGSMITH_TRACING;
      } else {
        process.env.LANGSMITH_TRACING = originalTracing;
      }
    }
  });
});
