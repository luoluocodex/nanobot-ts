import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import { createDefaultConfig } from '../../src/config/schema.js';
import { LiteLLMProvider } from '../../src/providers/litellm-provider.js';
import { OpenAICompatClient } from '../../src/providers/openai-compat-client.js';
import { ProviderRegistry } from '../../src/providers/registry.js';
import { GroqTranscriptionProvider } from '../../src/providers/transcription.js';

describe('provider registry compatibility', () => {
  test('detects openrouter by api key prefix and marks native kind', () => {
    const config = createDefaultConfig();
    config.providers.openrouter.apiKey = 'sk-or-v1-abc';

    const resolved = new ProviderRegistry(config).resolve('claude-sonnet-4-5');
    expect(resolved).not.toBeNull();
    expect(resolved?.logicalName).toBe('openrouter');
    expect(resolved?.baseURL).toBe('https://openrouter.ai/api/v1');
    expect(resolved?.source).toBe('gateway_detect');
    expect(resolved?.providerKind).toBe('openrouter');
    expect(resolved?.resolvedModel).toBe('claude-sonnet-4-5');
  });

  test('resolves custom provider as openai-compatible direct endpoint', () => {
    const config = createDefaultConfig();
    config.providers.custom.apiBase = 'http://localhost:11434/v1';

    const resolved = new ProviderRegistry(config).resolve('unknown-model');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('custom');
    expect(resolved?.providerKind).toBe('openai_compat');
    expect(resolved?.baseURL).toBe('http://localhost:11434/v1');
    expect(resolved?.source).toBe('local_gateway');
  });

  test('detects siliconflow as gateway by apiBase keyword', () => {
    const config = createDefaultConfig();
    config.providers.siliconflow.apiKey = 'sf-test-key';
    config.providers.siliconflow.apiBase = 'https://api.siliconflow.cn/v1';

    const resolved = new ProviderRegistry(config).resolve('deepseek-ai/DeepSeek-V3');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('siliconflow');
    expect(resolved?.source).toBe('gateway_detect');
    expect(resolved?.providerKind).toBe('openai_compat');
  });

  test('resolves azure openai as native direct provider', () => {
    const config = createDefaultConfig();
    config.providers.azureOpenai.apiKey = 'azure-key';
    config.providers.azureOpenai.apiBase = 'https://demo-resource.openai.azure.com';

    const resolved = new ProviderRegistry(config).resolve('azure-openai/gpt-4o-deployment');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('azureOpenai');
    expect(resolved?.logicalName).toBe('azure_openai');
    expect(resolved?.providerKind).toBe('azure_openai');
    expect(resolved?.resolvedModel).toBe('azure-openai/gpt-4o-deployment');
    expect(resolved?.baseURL).toBe('https://demo-resource.openai.azure.com');
  });

  test('resolves explicit openai-codex prefix before generic openai keyword matching', () => {
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'openai-key';

    const resolved = new ProviderRegistry(config).resolve('openai-codex/gpt-5.1-codex');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('openaiCodex');
    expect(resolved?.logicalName).toBe('openai_codex');
    expect(resolved?.providerKind).toBe('openai_codex');
    expect(resolved?.resolvedModel).toBe('gpt-5.1-codex');
    expect(resolved?.source).toBe('model_match');
  });

  test('resolves anthropic with native kind without requiring apiBase', () => {
    const config = createDefaultConfig();
    config.providers.anthropic.apiKey = 'anthropic-key';

    const resolved = new ProviderRegistry(config).resolve('anthropic/claude-sonnet-4-5');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('anthropic');
    expect(resolved?.providerKind).toBe('anthropic');
    expect(resolved?.resolvedModel).toBe('claude-sonnet-4-5');
    expect(resolved?.baseURL).toBeUndefined();
  });

  test('resolves gemini to vertex with project/location defaults', () => {
    const config = createDefaultConfig();
    config.providers.gemini.apiKey = 'gemini-key';
    config.providers.gemini.project = 'demo-project';

    const resolved = new ProviderRegistry(config).resolve('gemini/gemini-2.5-flash');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('gemini');
    expect(resolved?.providerKind).toBe('gemini_vertex');
    expect(resolved?.resolvedModel).toBe('gemini-2.5-flash');
    expect(resolved?.settings.project).toBe('demo-project');
    expect(resolved?.settings.location).toBe('us-central1');
  });

  test('resolves qwen model to dashscope provider with litellm prefix', () => {
    const config = createDefaultConfig();
    config.providers.dashscope.apiKey = 'dashscope-key';

    const resolved = new ProviderRegistry(config).resolve('qwen-max-latest');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('dashscope');
    expect(resolved?.logicalName).toBe('dashscope_qwen');
    expect(resolved?.baseURL).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
    expect(resolved?.resolvedModel).toBe('dashscope/qwen-max-latest');
    expect(resolved?.source).toBe('model_match');
  });

  test('resolves doubao model to volcengine provider with ark default api base', () => {
    const config = createDefaultConfig();
    config.providers.volcengine.apiKey = 'volcengine-key';

    const resolved = new ProviderRegistry(config).resolve('doubao-seed-1-8-251228');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('volcengine');
    expect(resolved?.logicalName).toBe('volcengine');
    expect(resolved?.baseURL).toBe('https://ark.cn-beijing.volces.com/api/v3');
    expect(resolved?.resolvedModel).toBe('doubao-seed-1-8-251228');
    expect(resolved?.source).toBe('model_match');
    expect(resolved?.providerKind).toBe('volcengine');
    expect(resolved?.modelOverrides?.max_tokens).toBe(8192);
  });

  test('resolves byteplus as volcengine-compatible international endpoint', () => {
    const config = createDefaultConfig();
    config.providers.byteplus.apiKey = 'byteplus-key';

    const resolved = new ProviderRegistry(config).resolve('byteplus-chat');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('byteplus');
    expect(resolved?.logicalName).toBe('byteplus');
    expect(resolved?.baseURL).toBe('https://ark.ap-southeast.bytepluses.com/api/v3');
    expect(resolved?.providerKind).toBe('volcengine');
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
    expect(resolved?.providerKind).toBe('openai_compat');
  });

  test('resolves explicit ollama prefix without api key', () => {
    const config = createDefaultConfig();

    const resolved = new ProviderRegistry(config).resolve('ollama/llama3.2');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('ollama');
    expect(resolved?.baseURL).toBe('http://localhost:11434');
    expect(resolved?.resolvedModel).toBe('ollama/llama3.2');
    expect(resolved?.source).toBe('model_match');
  });

  test('respects forced provider selection and applies ollama default local base', () => {
    const config = createDefaultConfig();
    config.agents.defaults.provider = 'ollama';

    const resolved = new ProviderRegistry(config).resolve('llama3.2');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('ollama');
    expect(resolved?.source).toBe('forced');
    expect(resolved?.baseURL).toBe('http://localhost:11434');
    expect(resolved?.resolvedModel).toBe('ollama_chat/llama3.2');
  });

  test('auto-detects ollama from local apiBase when model has no provider keyword', () => {
    const config = createDefaultConfig();
    config.providers.ollama.apiBase = 'http://localhost:11434';

    const resolved = new ProviderRegistry(config).resolve('llama3.2');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('ollama');
    expect(resolved?.baseURL).toBe('http://localhost:11434');
    expect(resolved?.source).toBe('local_gateway');
    expect(resolved?.resolvedModel).toBe('ollama_chat/llama3.2');
  });

  test('forced provider overrides model keyword matching', () => {
    const config = createDefaultConfig();
    config.agents.defaults.provider = 'openrouter';
    config.providers.openrouter.apiKey = 'sk-or-v1-abc';
    config.providers.openai.apiKey = 'openai-key';

    const resolved = new ProviderRegistry(config).resolve('gpt-4o-mini');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('openrouter');
    expect(resolved?.source).toBe('forced');
  });

  test('falls back to first configured provider when model does not match', () => {
    const config = createDefaultConfig();
    config.providers.vllm.apiKey = 'dummy';
    config.providers.vllm.apiBase = 'https://vllm.example.com/v1';
    config.providers.openai.apiKey = 'openai-key';

    const resolved = new ProviderRegistry(config).resolve('unknown-model');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('vllm');
    expect(resolved?.logicalName).toBe('vllm');
    expect(resolved?.source).toBe('fallback');
    expect(resolved?.providerKind).toBe('openai_compat');
  });

  test('fallback prefers volcengine when model does not match any keyword', () => {
    const config = createDefaultConfig();
    config.providers.deepseek.apiKey = 'deepseek-key';
    config.providers.volcengine.apiKey = 'volcengine-key';

    const resolved = new ProviderRegistry(config).resolve('unknown-model');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('volcengine');
    expect(resolved?.source).toBe('fallback');
  });

  test('oauth providers are not selected as generic fallback targets', () => {
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'openai-key';

    const resolved = new ProviderRegistry(config).resolve('unknown-model');
    expect(resolved).not.toBeNull();
    expect(resolved?.name).toBe('openai');
    expect(resolved?.providerKind).toBe('openai_compat');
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
    expect(normalized[0]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
    expect(normalized[1]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
    expect(normalized[2]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
  });

  test('preserves provider-specific tool call fields during normalization', () => {
    const normalized = OpenAICompatClient.normalizeToolCalls([
      {
        id: 'call_1',
        type: 'function',
        provider_specific_fields: {
          provider: 'dashscope',
        },
        function: {
          name: 'save_memory',
          arguments: '{"history_entry":"ok"}',
          provider_specific_fields: {
            tool_choice: 'named',
          },
        },
      },
    ]);

    expect(normalized[0]?.providerSpecificFields).toEqual({ provider: 'dashscope' });
    expect(normalized[0]?.functionProviderSpecificFields).toEqual({ tool_choice: 'named' });
  });

  test('normalizes incompatible tool call ids into alphanumeric format', () => {
    const normalized = OpenAICompatClient.normalizeToolCalls([
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: 'search',
          arguments: '{"query":"compat"}',
        },
      },
    ]);
    expect(normalized[0]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
    expect(normalized[0]?.id).not.toBe('call_1');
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
    expect(result.toolCalls[0]?.id).toMatch(/^[a-zA-Z0-9]{1,64}$/);
    expect(result.toolCalls[0]?.name).toBe('search');
    expect(result.toolCalls[0]?.arguments).toEqual({ query: 'nanobot' });
    expect(result.usage?.totalTokens).toBe(15);
  });

  test('preserves reasoning fields from OpenAI-compatible responses', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                reasoning_content: 'need careful analysis',
                thinking_blocks: [{ type: 'reasoning', text: 'step-1' }],
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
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

    expect(result.reasoningContent).toBe('need careful analysis');
    expect(result.thinkingBlocks).toEqual([{ type: 'reasoning', text: 'step-1' }]);
  });
});

describe('provider retry compatibility', () => {
  test('retries transient errors with exponential backoff', async () => {
    const provider = new LiteLLMProvider({
      apiKey: 'test-key',
      apiBase: 'https://api.example.com/v1',
      defaultModel: 'gpt-4o-mini',
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockImplementationOnce(async () => {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: { content: 'Error calling LLM: 429 rate limit' },
                  finish_reason: 'error',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        })
        .mockImplementationOnce(async () => {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: { content: 'ok after retry' },
                  finish_reason: 'stop',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }),
    });

    const sleepSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler) => {
      if (typeof fn === 'function') {
        fn();
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    try {
      const result = await provider.chatWithRetry({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'hello' }],
      });

      expect(result.content).toBe('ok after retry');
      expect(sleepSpy).toHaveBeenCalled();
    } finally {
      sleepSpy.mockRestore();
    }
  });

  test('uses provider generation defaults when caller omits generation params', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        max_tokens?: number;
        temperature?: number;
        reasoning_effort?: string | null;
      };
      expect(body.max_tokens).toBe(321);
      expect(body.temperature).toBe(0.2);
      expect(body.reasoning_effort).toBe('high');

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: 'ok' },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new LiteLLMProvider({
      apiKey: 'test-key',
      apiBase: 'https://api.example.com/v1',
      defaultModel: 'gpt-4o-mini',
      fetchImpl: fetchMock,
    });
    provider.generation = {
      temperature: 0.2,
      maxTokens: 321,
      reasoningEffort: 'high',
    };

    await provider.chatWithRetry({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hello' }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('explicit generation params override provider defaults', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        max_tokens?: number;
        temperature?: number;
        reasoning_effort?: string | null;
      };
      expect(body.max_tokens).toBe(9999);
      expect(body.temperature).toBe(0.9);
      expect(body.reasoning_effort).toBe('low');

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: 'ok' },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new LiteLLMProvider({
      apiKey: 'test-key',
      apiBase: 'https://api.example.com/v1',
      defaultModel: 'gpt-4o-mini',
      fetchImpl: fetchMock,
    });
    provider.generation = {
      temperature: 0.2,
      maxTokens: 321,
      reasoningEffort: 'high',
    };

    await provider.chatWithRetry({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hello' }],
      temperature: 0.9,
      maxTokens: 9999,
      reasoningEffort: 'low',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('retries once without image blocks when model rejects image input', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: 'Error calling LLM: image_url is not supported by this model' },
                finish_reason: 'error',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      })
      .mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ content?: unknown }>;
        };
        const userContent = body.messages?.[0]?.content;
        expect(Array.isArray(userContent)).toBe(true);
        expect(userContent).toEqual([
          { type: 'text', text: 'look at this image' },
          { type: 'text', text: '[image: /tmp/demo-image.png]' },
          { type: 'text', text: '[image omitted]' },
        ]);

        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: 'ok without image' },
                finish_reason: 'stop',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });

    const provider = new LiteLLMProvider({
      apiKey: 'test-key',
      apiBase: 'https://api.example.com/v1',
      defaultModel: 'gpt-4o-mini',
      fetchImpl: fetchMock,
    });

    const result = await provider.chatWithRetry({
      model: 'gpt-4o-mini',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'look at this image' },
            {
              type: 'image_url',
              image_url: { url: 'https://example.com/image.png' },
              _meta: { path: '/tmp/demo-image.png' },
            },
            { type: 'image_url', image_url: { url: 'https://example.com/image-2.png' } },
          ],
        },
      ],
    });

    const firstCallBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      messages?: Array<{ content?: unknown }>;
    };
    expect(firstCallBody.messages?.[0]?.content).toEqual([
      { type: 'text', text: 'look at this image' },
      {
        type: 'image_url',
        image_url: { url: 'https://example.com/image.png' },
      },
      {
        type: 'image_url',
        image_url: { url: 'https://example.com/image-2.png' },
      },
    ]);

    expect(result.content).toBe('ok without image');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('transcription provider compatibility', () => {
  test('returns empty string when groq api key is missing', async () => {
    const provider = new GroqTranscriptionProvider();

    await expect(provider.transcribe('/tmp/missing-audio.wav')).resolves.toBe('');
  });

  test('posts multipart transcription request and trims response text', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-transcription-'));
    const audioFile = path.join(workspace, 'voice.wav');
    await writeFile(audioFile, Buffer.from('fake audio'), 'utf8');

    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const request = new Request('https://example.com', {
        method: 'POST',
        body: init?.body,
      });
      const form = await request.formData();

      expect(form.get('model')).toBe('whisper-large-v3');
      expect(form.get('file')).toBeInstanceOf(File);
      expect((form.get('file') as File).name).toBe('voice.wav');

      return new Response(JSON.stringify({ text: '  meeting starts now  ' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      const provider = new GroqTranscriptionProvider({
        apiKey: 'groq-key',
        fetchImpl: fetchMock,
      });

      await expect(provider.transcribe(audioFile)).resolves.toBe('meeting starts now');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(String(url)).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
      expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe('Bearer groq-key');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('returns empty string when transcription request times out', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-transcription-timeout-'));
    const audioFile = path.join(workspace, 'voice.wav');
    await writeFile(audioFile, Buffer.from('fake audio'), 'utf8');

    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener(
            'abort',
            () => reject(new DOMException('The operation was aborted.', 'AbortError')),
            { once: true },
          );
        }
      });
    });

    try {
      const provider = new GroqTranscriptionProvider({
        apiKey: 'groq-key',
        fetchImpl: fetchMock,
        timeoutMs: 5,
      });

      await expect(provider.transcribe(audioFile)).resolves.toBe('');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
