import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { CronStoreRepository } from '../../src/cron/store.js';
import { ToolRegistry, type AgentTool, type ToolExecutionContext } from '../../src/tools/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

/**
 * 构造与上游 `tests/test_tool_validation.py` 对齐的示例工具。
 */
class SampleTool implements AgentTool {
  readonly name = 'sample';

  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: 'sample',
        description: 'sample tool',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', minLength: 2 },
            count: { type: 'integer', minimum: 1, maximum: 10 },
            mode: { type: 'string', enum: ['fast', 'full'] },
            meta: {
              type: 'object',
              properties: {
                tag: { type: 'string' },
                flags: {
                  type: 'array',
                  items: { type: 'string' },
                },
              },
              required: ['tag'],
            },
          },
          required: ['query', 'count'],
        },
      },
    };
  }

  async execute(): Promise<{ ok: true; tool: string; data: Record<string, unknown> }> {
    return { ok: true, tool: this.name, data: { result: 'ok' } };
  }
}

async function createContext(): Promise<ToolExecutionContext> {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-upstream-tools-'));
  const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
  tempDirs.push(homeDir);
  await mkdir(workspacePath, { recursive: true });
  return {
    workspacePath,
    sessionKey: 'cli:test',
    channel: 'cli',
    chatId: 'test',
    cronStore: new CronStoreRepository(undefined, { homeDir }),
  };
}

describe('upstream mapped: test_tool_validation.py', () => {
  test('missing required field returns validation error', async () => {
    const reg = new ToolRegistry();
    reg.register(new SampleTool());
    const result = await reg.execute('sample', { query: 'hi' }, await createContext());
    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain('missing required count');
  });

  test('type and range validation', async () => {
    const reg = new ToolRegistry();
    reg.register(new SampleTool());

    const outOfRange = await reg.execute('sample', { query: 'hi', count: 0 }, await createContext());
    expect(outOfRange.ok).toBe(false);
    expect(outOfRange.error?.message).toContain('count must be >= 1');

    const wrongType = await reg.execute('sample', { query: 'hi', count: '2' }, await createContext());
    expect(wrongType.ok).toBe(false);
    expect(wrongType.error?.message).toContain('count should be integer');
  });

  test('enum and min length validation', async () => {
    const reg = new ToolRegistry();
    reg.register(new SampleTool());
    const result = await reg.execute(
      'sample',
      { query: 'h', count: 2, mode: 'slow' },
      await createContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain('query must be at least 2 chars');
    expect(result.error?.message).toContain('mode must be one of');
  });

  test('nested object and array validation', async () => {
    const reg = new ToolRegistry();
    reg.register(new SampleTool());
    const result = await reg.execute(
      'sample',
      {
        query: 'hi',
        count: 2,
        meta: { flags: [1, 'ok'] },
      },
      await createContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain('missing required meta.tag');
    expect(result.error?.message).toContain('meta.flags[0] should be string');
  });

  test('unknown fields are ignored', async () => {
    const reg = new ToolRegistry();
    reg.register(new SampleTool());
    const result = await reg.execute(
      'sample',
      { query: 'hi', count: 2, extra: 'x' },
      await createContext(),
    );
    expect(result.ok).toBe(true);
  });
});
