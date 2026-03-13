import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { ContextBuilder, MemoryConsolidator, MemoryStore } from '../../src/agent/index.js';
import { WORKSPACE_FILE_TEMPLATES } from '../../src/onboard/templates.js';
import { SessionManager } from '../../src/session/index.js';
import { ensureDir } from '../../src/utils/fs.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('agent context and memory compatibility', () => {
  test('memory store writes and reads long-term and daily notes', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-memory-'));
    tempDirs.push(workspace);

    const store = new MemoryStore(workspace);
    await store.writeLongTerm('remember this');
    await store.appendToday('today note');

    const longTerm = await store.readLongTerm();
    const today = await store.readToday();
    const context = await store.getMemoryContext();

    expect(longTerm).toBe('remember this');
    expect(today).toContain('today note');
    expect(context).toContain('Long-term Memory');
    expect(context).toContain("Today's Notes");
  });

  test('context builder composes bootstrap, memory and history into messages', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-'));
    tempDirs.push(workspace);

    await ensureDir(path.join(workspace, 'memory'));
    await writeFile(path.join(workspace, 'AGENTS.md'), '# AGENTS\nUse concise replies\n', 'utf8');
    await writeFile(path.join(workspace, 'memory', 'MEMORY.md'), 'Known user preference', 'utf8');

    const builder = new ContextBuilder(workspace);
    const messages = await builder.buildConversationMessages(
      [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
      ],
      { channel: 'telegram', chatId: 'chat-1' },
    );

    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain('AGENTS.md');
    expect(messages[0]?.content).toContain('Known user preference');
    expect(messages[1]).toEqual({ role: 'user', content: 'hello' });
    expect(messages[2]).toEqual({ role: 'assistant', content: 'hi' });

    const memoryPath = path.join(workspace, 'memory', 'MEMORY.md');
    const raw = await readFile(memoryPath, 'utf8');
    expect(raw).toContain('Known user preference');
  });

  test('bootstrap files are backed by onboard templates', () => {
    for (const filename of ContextBuilder.BOOTSTRAP_FILES) {
      expect(WORKSPACE_FILE_TEMPLATES[filename]).toBeTypeOf('string');
      expect(WORKSPACE_FILE_TEMPLATES[filename].length).toBeGreaterThan(0);
    }
  });

  test('system prompt stays stable when clock changes', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-stable-'));
    tempDirs.push(workspace);

    const builder = new ContextBuilder(workspace);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-02-24T13:59:00.000Z'));
      const prompt1 = await builder.buildSystemPrompt();

      vi.setSystemTime(new Date('2026-02-24T14:00:00.000Z'));
      const prompt2 = await builder.buildSystemPrompt();

      expect(prompt1).toBe(prompt2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('runtime context is injected into current user message instead of system prompt', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-runtime-'));
    tempDirs.push(workspace);

    const builder = new ContextBuilder(workspace);
    const messages = await builder.buildConversationMessages(
      [{ role: 'user', content: 'Return exactly: OK' }],
      { channel: 'cli', chatId: 'direct' },
    );

    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).not.toContain('Current Time:');
    expect(messages[0]?.content).not.toContain('## Current Session');

    expect(messages[1]?.role).toBe('user');
    expect(messages[1]?.content).toContain(ContextBuilder._RUNTIME_CONTEXT_TAG);
    expect(messages[1]?.content).toContain('Current Time:');
    expect(messages[1]?.content).toContain('Channel: cli');
    expect(messages[1]?.content).toContain('Chat ID: direct');
    expect(messages[1]?.content).toContain('Return exactly: OK');
  });

  test('context builder preserves tool_call fields in history messages', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-tool-history-'));
    tempDirs.push(workspace);

    const builder = new ContextBuilder(workspace);
    const messages = await builder.buildConversationMessages([
      {
        role: 'assistant',
        content: '',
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
      },
      {
        role: 'tool',
        content: '{"ok":true}',
        tool_call_id: 'call_legacy',
        name: 'filesystem',
      },
    ]);

    expect(messages[1]?.role).toBe('assistant');
    expect(messages[1]?.tool_calls?.[0]?.id).toBe('call_legacy');
    expect(messages[2]).toEqual({
      role: 'tool',
      content: '{"ok":true}',
      tool_call_id: 'call_legacy',
      name: 'filesystem',
    });
  });

  test('memory consolidator archives old messages by token window and advances lastConsolidated', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-memory-consolidator-'));
    tempDirs.push(workspace);

    const sessionManager = new SessionManager(workspace, { homeDir: workspace });
    const session = await sessionManager.getOrCreate('telegram:memory');
    session.addMessage('user', 'x'.repeat(220));
    session.addMessage('assistant', 'reply 1');
    session.addMessage('user', 'y'.repeat(220));
    session.addMessage('assistant', 'reply 2');
    await sessionManager.save(session);

    const consolidator = new MemoryConsolidator({
      workspacePath: workspace,
      provider: {
        async chatWithRetry() {
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'call_memory',
                name: 'save_memory',
                rawArguments:
                  '{"history_entry":"[2026-03-11 10:00] archived turn","memory_update":"remembered fact"}',
                arguments: {
                  history_entry: '[2026-03-11 10:00] archived turn',
                  memory_update: 'remembered fact',
                },
              },
            ],
            usage: null,
            raw: {},
          };
        },
        estimatePromptTokens() {
          return [1000, 'test'];
        },
      } as never,
      model: 'gpt-4o-mini',
      sessions: sessionManager,
      contextWindowTokens: 200,
      buildMessages: async ({ history }) =>
        history.map((message) => ({
          role: message.role as 'user' | 'assistant' | 'tool' | 'system',
          content: message.content,
        })),
      getToolDefinitions: () => [],
    });

    await consolidator.maybeConsolidateByTokens(session);

    expect(session.lastConsolidated).toBeGreaterThan(0);
    const memoryFile = await readFile(path.join(workspace, 'memory', 'MEMORY.md'), 'utf8');
    const historyFile = await readFile(path.join(workspace, 'memory', 'HISTORY.md'), 'utf8');
    expect(memoryFile).toContain('remembered fact');
    expect(historyFile).toContain('archived turn');
  });

  test('memory store consolidation delegates generation defaults to provider', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-memory-store-consolidate-'));
    tempDirs.push(workspace);

    const store = new MemoryStore(workspace);
    const chatWithRetry = vi.fn(async () => ({
      content: '',
      finishReason: 'tool_calls',
      toolCalls: [
        {
          id: 'call_memory',
          name: 'save_memory',
          rawArguments:
            '{"history_entry":"[2026-03-11 10:00] archived turn","memory_update":"remembered fact"}',
          arguments: {
            history_entry: '[2026-03-11 10:00] archived turn',
            memory_update: 'remembered fact',
          },
        },
      ],
      usage: null,
      raw: {},
    }));

    const result = await store.consolidate(
      [
        {
          role: 'user',
          content: 'hello',
          timestamp: '2026-03-11T10:00:00.000Z',
        },
      ],
      {
        chatWithRetry,
      } as never,
      'test-model',
    );

    expect(result).toBe(true);
    expect(chatWithRetry).toHaveBeenCalledTimes(1);
    const [request] = chatWithRetry.mock.calls[0] ?? [];
    expect(request.model).toBe('test-model');
    expect('temperature' in request).toBe(false);
    expect('maxTokens' in request).toBe(false);
    expect('reasoningEffort' in request).toBe(false);
    expect(request.toolChoice).toEqual({
      type: 'function',
      function: {
        name: 'save_memory',
      },
    });
  });

  test('memory store consolidation falls back to auto when forced tool choice is unsupported', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-memory-store-fallback-'));
    tempDirs.push(workspace);

    const store = new MemoryStore(workspace);
    const chatWithRetry = vi
      .fn()
      .mockResolvedValueOnce({
        content: 'tool_choice should be ["none", "auto"]',
        finishReason: 'error',
        toolCalls: [],
        usage: null,
        raw: {},
      })
      .mockResolvedValueOnce({
        content: '',
        finishReason: 'tool_calls',
        toolCalls: [
          {
            id: 'call_memory',
            name: 'save_memory',
            rawArguments:
              '{"history_entry":"[2026-03-13 12:00] archived turn","memory_update":"remembered after fallback"}',
            arguments: {
              history_entry: '[2026-03-13 12:00] archived turn',
              memory_update: 'remembered after fallback',
            },
          },
        ],
        usage: null,
        raw: {},
      });

    const result = await store.consolidate(
      [
        {
          role: 'user',
          content: 'hello',
          timestamp: '2026-03-13T12:00:00.000Z',
        },
      ],
      {
        chatWithRetry,
      } as never,
      'test-model',
    );

    expect(result).toBe(true);
    expect(chatWithRetry).toHaveBeenCalledTimes(2);
    const [firstRequest] = chatWithRetry.mock.calls[0] ?? [];
    const [secondRequest] = chatWithRetry.mock.calls[1] ?? [];
    expect(firstRequest.toolChoice).toEqual({
      type: 'function',
      function: {
        name: 'save_memory',
      },
    });
    expect(secondRequest.toolChoice).toBe('auto');
  });

  test('memory store rejects payloads missing required fields without writing files', async () => {
    const messages = [
      {
        role: 'user',
        content: 'hello',
        timestamp: '2026-03-13T12:00:00.000Z',
      },
    ];
    const runInvalidPayloadCase = async (payload: {
      rawArguments: string;
      arguments: Record<string, unknown>;
    }) => {
      const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-memory-store-required-fields-'));
      tempDirs.push(workspace);

      const store = new MemoryStore(workspace);
      const result = await store.consolidate(
        messages,
        {
          chatWithRetry: vi.fn(async () => ({
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'call_memory',
                name: 'save_memory',
                rawArguments: payload.rawArguments,
                arguments: payload.arguments,
              },
            ],
            usage: null,
            raw: {},
          })),
        } as never,
        'test-model',
      );

      expect(result).toBe(false);
      await expect(readFile(path.join(workspace, 'memory', 'MEMORY.md'), 'utf8')).rejects.toThrow();
      await expect(readFile(path.join(workspace, 'memory', 'HISTORY.md'), 'utf8')).rejects.toThrow();
    };

    await runInvalidPayloadCase({
      rawArguments: '{"memory_update":"only update"}',
      arguments: {
        memory_update: 'only update',
      },
    });
    await runInvalidPayloadCase({
      rawArguments: '{"history_entry":"[2026-03-13 12:00] partial"}',
      arguments: {
        history_entry: '[2026-03-13 12:00] partial',
      },
    });
    await runInvalidPayloadCase({
      rawArguments: '{"history_entry":null,"memory_update":"ok"}',
      arguments: {
        history_entry: null,
        memory_update: 'ok',
      },
    });
    await runInvalidPayloadCase({
      rawArguments: '{"history_entry":"   ","memory_update":"ok"}',
      arguments: {
        history_entry: '   ',
        memory_update: 'ok',
      },
    });
  });

  test('memory store raw-archives after repeated failures and resets after success', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-memory-store-raw-archive-'));
    tempDirs.push(workspace);

    const store = new MemoryStore(workspace);
    const messages = [
      {
        role: 'user',
        content: 'msg0',
        timestamp: '2026-03-13T12:00:00.000Z',
      },
    ];
    const failureProvider = {
      chatWithRetry: vi.fn(async () => ({
        content: 'No tool call.',
        finishReason: 'stop',
        toolCalls: [],
        usage: null,
        raw: {},
      })),
    } as never;

    await expect(store.consolidate(messages, failureProvider, 'test-model')).resolves.toBe(false);

    const successProvider = {
      chatWithRetry: vi.fn(async () => ({
        content: '',
        finishReason: 'tool_calls',
        toolCalls: [
          {
            id: 'call_memory',
            name: 'save_memory',
            rawArguments: '{"history_entry":"[2026-03-13 12:01] ok","memory_update":"remembered"}',
            arguments: {
              history_entry: '[2026-03-13 12:01] ok',
              memory_update: 'remembered',
            },
          },
        ],
        usage: null,
        raw: {},
      })),
    } as never;

    await expect(store.consolidate(messages, successProvider, 'test-model')).resolves.toBe(true);
    await expect(store.consolidate(messages, failureProvider, 'test-model')).resolves.toBe(false);
    await expect(store.consolidate(messages, failureProvider, 'test-model')).resolves.toBe(false);
    await expect(store.consolidate(messages, failureProvider, 'test-model')).resolves.toBe(true);

    const history = await readFile(path.join(workspace, 'memory', 'HISTORY.md'), 'utf8');
    expect(history).toContain('[2026-03-13 12:01] ok');
    expect(history).toContain('[RAW]');
    expect(history).toContain('1 messages');
    expect(history).toContain('msg0');
    await expect(readFile(path.join(workspace, 'memory', 'MEMORY.md'), 'utf8')).resolves.toContain('remembered');
  });
});
