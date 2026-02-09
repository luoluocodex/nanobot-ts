import { describe, expect, test, vi } from 'vitest';

import { createDefaultConfig } from '../../src/config/schema.js';
import { OpenAICompatClient, ProviderRegistry } from '../../src/providers/index.js';

describe('provider registry compatibility', () => {
  test('detects openrouter by api key prefix', () => {
    const config = createDefaultConfig();
    config.providers.openrouter.apiKey = 'sk-or-v1-abc';

    const resolved = new ProviderRegistry(config).resolve('claude-sonnet');
    expect(resolved).not.toBeNull();
    expect(resolved?.logicalName).toBe('openrouter');
    expect(resolved?.baseURL).toBe('https://openrouter.ai/api/v1');
    expect(resolved?.source).toBe('gateway_detect');
  });

  test('resolves qwen model to dashscope provider', () => {
    const config = createDefaultConfig();
    config.providers.dashscope.apiKey = 'dashscope-key';

    const resolved = new ProviderRegistry(config).resolve('qwen-max-latest');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('dashscope');
    expect(resolved?.logicalName).toBe('dashscope_qwen');
    expect(resolved?.baseURL).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
    expect(resolved?.source).toBe('model_match');
  });

  test('detects local gateway by local apiBase', () => {
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'dummy-key';
    config.providers.openai.apiBase = 'http://localhost:9000/v1';

    const resolved = new ProviderRegistry(config).resolve('gpt-4o-mini');
    expect(resolved).not.toBeNull();
    expect(resolved?.logicalName).toBe('local_gateway');
    expect(resolved?.name).toBe('openai');
    expect(resolved?.baseURL).toBe('http://localhost:9000/v1');
    expect(resolved?.source).toBe('local_gateway');
  });

  test('falls back to first configured provider when model does not match', () => {
    const config = createDefaultConfig();
    config.providers.vllm.apiKey = 'dummy';
    config.providers.vllm.apiBase = 'https://vllm.example.com/v1';

    const resolved = new ProviderRegistry(config).resolve('unknown-model');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('vllm');
    expect(resolved?.logicalName).toBe('vllm');
    expect(resolved?.source).toBe('fallback');
  });
});

describe('openai compatible client', () => {
  test('normalizes tool calls arguments from string/object', () => {
    const normalized = OpenAICompatClient.normalizeToolCalls([
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: 'search',
          arguments: '{"query":"weather"}',
        },
      },
      {
        id: 'call_2',
        type: 'function',
        function: {
          name: 'exec',
          arguments: '{ invalid json',
        },
      },
      {
        id: 'call_3',
        type: 'function',
        function: {
          name: 'read_file',
          arguments: { path: 'README.md' },
        },
      },
    ]);

    expect(normalized[0]?.arguments).toEqual({ query: 'weather' });
    expect(normalized[1]?.arguments).toEqual({ raw: '{ invalid json' });
    expect(normalized[2]?.arguments).toEqual({ path: 'README.md' });
  });

  test('sends chat completion request to /chat/completions', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'hello',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'search',
                      arguments: '{"query":"nanobot"}',
                    },
                  },
                ],
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });

    const client = new OpenAICompatClient({
      baseURL: 'https://api.example.com/v1',
      headers: {
        Authorization: 'Bearer test',
        'Content-Type': 'application/json',
      },
      fetchImpl: fetchMock,
    });

    const result = await client.chat({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://api.example.com/v1/chat/completions');
    expect(init?.method).toBe('POST');
    expect(result.content).toBe('hello');
    expect(result.toolCalls[0]?.name).toBe('search');
    expect(result.toolCalls[0]?.arguments).toEqual({ query: 'nanobot' });
    expect(result.usage?.totalTokens).toBe(15);
  });
});
