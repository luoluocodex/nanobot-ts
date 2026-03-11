import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { CronStoreRepository } from '../../src/cron/store.js';
import { McpToolWrapper } from '../../src/tools/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

async function createContext() {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-mcp-home-'));
  const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
  tempDirs.push(homeDir);
  return {
    workspacePath,
    sessionKey: 'cli:test',
    channel: 'cli',
    chatId: 'test',
    cronStore: new CronStoreRepository(undefined, { homeDir }),
  };
}

describe('mcp tool wrapper compatibility', () => {
  test('execute returns concatenated text blocks', async () => {
    const context = await createContext();
    const wrapper = new McpToolWrapper(
      {
        call_tool: async (_name, options) => {
          expect(options.arguments).toEqual({ value: 1 });
          return {
            content: [{ text: 'hello' }, 42],
          };
        },
      },
      'test',
      {
        name: 'demo',
        description: 'demo tool',
        inputSchema: { type: 'object', properties: {} },
      },
      1,
    );

    const result = await wrapper.execute({ value: 1 }, context);

    expect(result.ok).toBe(true);
    expect(result.data?.output).toBe('hello\n42');
  });

  test('execute returns timeout message', async () => {
    const context = await createContext();
    const wrapper = new McpToolWrapper(
      {
        call_tool: async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return { content: [] };
        },
      },
      'test',
      {
        name: 'demo',
        description: 'demo tool',
        inputSchema: { type: 'object', properties: {} },
      },
      0.01,
    );

    const result = await wrapper.execute({}, context);

    expect(result.ok).toBe(true);
    expect(result.data?.output).toBe('(MCP tool call timed out after 0.01s)');
  });

  test('execute handles server cancelled error', async () => {
    const context = await createContext();
    const wrapper = new McpToolWrapper(
      {
        call_tool: async () => {
          const error = new Error('cancelled');
          error.name = 'CancelledError';
          throw error;
        },
      },
      'test',
      {
        name: 'demo',
        description: 'demo tool',
        inputSchema: { type: 'object', properties: {} },
      },
      1,
    );

    const result = await wrapper.execute({}, context);

    expect(result.ok).toBe(true);
    expect(result.data?.output).toBe('(MCP tool call was cancelled)');
  });

  test('execute rethrows external cancellation', async () => {
    const context = await createContext();
    const controller = new AbortController();
    const wrapper = new McpToolWrapper(
      {
        call_tool: async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return { content: [] };
        },
      },
      'test',
      {
        name: 'demo',
        description: 'demo tool',
        inputSchema: { type: 'object', properties: {} },
      },
      10,
    );

    const promise = wrapper.execute({}, { ...context, abortSignal: controller.signal });
    controller.abort();

    await expect(promise).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  test('execute handles generic exception', async () => {
    const context = await createContext();
    const wrapper = new McpToolWrapper(
      {
        call_tool: async () => {
          throw new RuntimeError('boom');
        },
      },
      'test',
      {
        name: 'demo',
        description: 'demo tool',
        inputSchema: { type: 'object', properties: {} },
      },
      1,
    );

    const result = await wrapper.execute({}, context);

    expect(result.ok).toBe(true);
    expect(result.data?.output).toBe('(MCP tool call failed: RuntimeError)');
  });
});

class RuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeError';
  }
}
