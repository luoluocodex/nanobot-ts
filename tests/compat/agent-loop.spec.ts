import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { AgentLoop } from '../../src/agent/index.js';
import { createDefaultConfig } from '../../src/config/schema.js';
import { CronStoreRepository } from '../../src/cron/store.js';
import { ProviderFactory } from '../../src/providers/provider-factory.js';
import { SessionManager } from '../../src/session/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('agent loop with tools', () => {
  test('restart command returns restart marker in test mode', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-agent-restart-'));
    tempDirs.push(homeDir);

    const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
    const config = createDefaultConfig();
    const sessionManager = new SessionManager(workspacePath, { homeDir });
    const cronStore = new CronStoreRepository(undefined, { homeDir });

    const loop = new AgentLoop({
      config,
      workspacePath,
      sessionManager,
      cronStore,
    });

    const result = await loop.processDirect('/restart', 'cli:restart');

    expect(result.finishReason).toBe('restart');
    expect(result.content).toBe('Restarting...');
    expect(result.toolCalls).toHaveLength(0);
  });

  test('completes messages -> tool_calls -> tools -> final response loop', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-agent-home-'));
    tempDirs.push(homeDir);

    const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'dummy';
    config.providers.openai.apiBase = 'http://localhost:9000/v1';
    config.agents.defaults.model = 'gpt-4o-mini';
    config.agents.defaults.maxToolIterations = 4;

    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'filesystem',
                      arguments: '{"action":"write_file","path":"notes.txt","content":"hello"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    fetchMock.mockImplementationOnce(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role?: string }> };
      const hasToolMessage = (body.messages ?? []).some((msg) => msg.role === 'tool');
      expect(hasToolMessage).toBe(true);

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'done',
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 20,
            completion_tokens: 10,
            total_tokens: 30,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const sessionManager = new SessionManager(workspacePath, { homeDir });
    const cronStore = new CronStoreRepository(undefined, { homeDir });

    const loop = new AgentLoop({
      config,
      workspacePath,
      sessionManager,
      cronStore,
      fetchImpl: fetchMock,
    });

    const result = await loop.processDirect('create notes file', 'cli:test');

    expect(result.finishReason).toBe('stop');
    expect(result.content).toBe('done');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.name).toBe('filesystem');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const createdFile = await readFile(path.join(workspacePath, 'notes.txt'), 'utf8');
    expect(createdFile).toBe('hello');

    const savedSession = await sessionManager.getOrCreate('cli:test');
    expect(savedSession.messages.some((msg) => msg.role === 'assistant' && msg.content === 'done')).toBe(true);
  });

  test('message tool suppresses final outbound when sending to same target', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-agent-message-same-target-'));
    tempDirs.push(homeDir);

    const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'dummy';
    config.providers.openai.apiBase = 'http://localhost:9000/v1';
    config.agents.defaults.model = 'gpt-4o-mini';

    const sent: Array<{ channel: string; chatId: string; content: string }> = [];
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_msg',
                    type: 'function',
                    function: {
                      name: 'message',
                      arguments: '{"content":"Hello","channel":"feishu","chatId":"chat123"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'Done',
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const loop = new AgentLoop({
      config,
      workspacePath,
      fetchImpl: fetchMock,
      publishOutbound: async (message) => {
        sent.push({
          channel: message.channel,
          chatId: message.chatId,
          content: message.content,
        });
      },
    });

    const result = await loop.processDirect('Send', 'feishu:chat123');

    expect(sent).toEqual([
      {
        channel: 'feishu',
        chatId: 'chat123',
        content: 'Hello',
      },
    ]);
    expect(result.suppressOutbound).toBe(true);
    expect(result.content).toBe('Done');
  });

  test('message tool keeps final outbound when sending to different target', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-agent-message-other-target-'));
    tempDirs.push(homeDir);

    const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'dummy';
    config.providers.openai.apiBase = 'http://localhost:9000/v1';
    config.agents.defaults.model = 'gpt-4o-mini';

    const sent: Array<{ channel: string; chatId: string; content: string }> = [];
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_msg',
                    type: 'function',
                    function: {
                      name: 'message',
                      arguments: '{"content":"Email content","channel":"email","chatId":"user@example.com"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "I've sent the email.",
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const loop = new AgentLoop({
      config,
      workspacePath,
      fetchImpl: fetchMock,
      publishOutbound: async (message) => {
        sent.push({
          channel: message.channel,
          chatId: message.chatId,
          content: message.content,
        });
      },
    });

    const result = await loop.processDirect('Send email', 'feishu:chat123');

    expect(sent).toEqual([
      {
        channel: 'email',
        chatId: 'user@example.com',
        content: 'Email content',
      },
    ]);
    expect(result.suppressOutbound).toBe(false);
    expect(result.content).toBe("I've sent the email.");
  });

  test.each([
    {
      name: 'openrouter',
      setup: (config: ReturnType<typeof createDefaultConfig>) => {
        config.providers.openrouter.apiKey = 'sk-or-v1-test';
        config.agents.defaults.model = 'claude-sonnet-4-5';
      },
    },
    {
      name: 'anthropic',
      setup: (config: ReturnType<typeof createDefaultConfig>) => {
        config.providers.anthropic.apiKey = 'anthropic-key';
        config.agents.defaults.model = 'anthropic/claude-sonnet-4-5';
      },
    },
    {
      name: 'gemini_vertex',
      setup: (config: ReturnType<typeof createDefaultConfig>) => {
        config.providers.gemini.apiKey = 'gemini-key';
        config.providers.gemini.project = 'demo-project';
        config.providers.gemini.location = 'us-central1';
        config.agents.defaults.model = 'gemini/gemini-2.5-flash';
      },
    },
  ])('runs tool loop with native provider adapter: $name', async ({ name, setup }) => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), `nanobot-ts-native-${name}-`));
    tempDirs.push(homeDir);

    const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
    const config = createDefaultConfig();
    setup(config);
    config.agents.defaults.maxToolIterations = 4;

    const generateTextMock = vi.fn(async (request: unknown) => {
      const payload = request as { messages?: Array<{ role?: string }> };
      const hasToolMessage = (payload.messages ?? []).some((msg) => msg.role === 'tool');

      if (!hasToolMessage) {
        return {
          text: '',
          finishReason: 'tool-calls',
          toolCalls: [
            {
              toolCallId: 'call_1',
              toolName: 'filesystem',
              input: {
                action: 'write_file',
                path: 'notes.txt',
                content: `hello-${name}`,
              },
            },
          ],
          usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
          warnings: [],
          request: {},
          response: {},
          providerMetadata: {},
        };
      }

      return {
        text: `done-${name}`,
        finishReason: 'stop',
        toolCalls: [],
        usage: { inputTokens: 9, outputTokens: 4, totalTokens: 13 },
        warnings: [],
        request: {},
        response: {},
        providerMetadata: {},
      };
    });

    const sessionManager = new SessionManager(workspacePath, { homeDir });
    const cronStore = new CronStoreRepository(undefined, { homeDir });

    const loop = new AgentLoop({
      config,
      workspacePath,
      sessionManager,
      cronStore,
      providerFactory: new ProviderFactory({ generateTextImpl: generateTextMock }),
    });

    const result = await loop.processDirect('create notes file', `cli:${name}`);

    expect(result.finishReason).toBe('stop');
    expect(result.content).toBe(`done-${name}`);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.name).toBe('filesystem');
    expect(generateTextMock).toHaveBeenCalledTimes(2);

    const createdFile = await readFile(path.join(workspacePath, 'notes.txt'), 'utf8');
    expect(createdFile).toBe(`hello-${name}`);
  });

  test('keeps historical tool_call_id when rebuilding messages from saved session', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-agent-tool-history-'));
    tempDirs.push(homeDir);

    const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'dummy';
    config.providers.openai.apiBase = 'http://localhost:9000/v1';
    config.agents.defaults.model = 'gpt-4o-mini';

    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; tool_call_id?: string }>;
      };
      const hasToolCallId = (body.messages ?? []).some(
        (msg) => msg.role === 'tool' && msg.tool_call_id === 'call_legacy',
      );
      expect(hasToolCallId).toBe(true);

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'history-ok',
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 6,
            total_tokens: 18,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const sessionManager = new SessionManager(workspacePath, { homeDir });
    const seedSession = await sessionManager.getOrCreate('cli:resume');
    seedSession.addMessage('user', 'start');
    seedSession.addMessage('assistant', '', {
      tool_calls: [
        {
          id: 'call_legacy',
          type: 'function',
          function: {
            name: 'filesystem',
            arguments: '{"action":"read_file","path":"README.md"}',
          },
        },
      ],
    });
    seedSession.addMessage('tool', '{"ok":true}', {
      tool_call_id: 'call_legacy',
      name: 'filesystem',
    });
    await sessionManager.save(seedSession);

    const loop = new AgentLoop({
      config,
      workspacePath,
      sessionManager,
      fetchImpl: fetchMock,
    });

    const result = await loop.processDirect('continue', 'cli:resume');
    expect(result.finishReason).toBe('stop');
    expect(result.content).toBe('history-ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('persists assistant tool calls, reasoning fields and tool names into session history', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-agent-persist-tool-turn-'));
    tempDirs.push(homeDir);

    const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
    const config = createDefaultConfig();
    config.providers.openai.apiKey = 'dummy';
    config.providers.openai.apiBase = 'http://localhost:9000/v1';
    config.agents.defaults.model = 'gpt-4o-mini';

    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                reasoning_content: 'thinking about filesystem write',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'filesystem',
                      arguments: '{"action":"write_file","path":"notes.txt","content":"hello"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'done',
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const sessionManager = new SessionManager(workspacePath, { homeDir });
    const loop = new AgentLoop({
      config,
      workspacePath,
      sessionManager,
      fetchImpl: fetchMock,
    });

    await loop.processDirect('create notes file', 'cli:persist-turn');

    const session = await sessionManager.getOrCreate('cli:persist-turn');
    const assistantToolTurn = session.messages.find(
      (message) => message.role === 'assistant' && Array.isArray(message.tool_calls),
    );
    const toolResult = session.messages.find((message) => message.role === 'tool');

    expect(assistantToolTurn?.reasoning_content).toBe('thinking about filesystem write');
    expect(Array.isArray(assistantToolTurn?.tool_calls)).toBe(true);
    expect(toolResult?.name).toBe('filesystem');
  });
});
