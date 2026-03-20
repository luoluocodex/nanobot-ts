import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { AgentLoop } from '../../src/agent/index.js';
import { SubagentManager } from '../../src/agent/subagent.js';
import { createDefaultConfig } from '../../src/config/schema.js';
import { CronStoreRepository } from '../../src/cron/store.js';
import { SessionManager } from '../../src/session/index.js';
import { ToolRegistry } from '../../src/tools/index.js';
import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../../src/tools/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

async function createLoopContext() {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-task-cancel-'));
  const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
  tempDirs.push(homeDir);
  await mkdir(workspacePath, { recursive: true });

  const config = createDefaultConfig();
  config.providers.openai.apiKey = 'dummy';
  config.providers.openai.apiBase = 'http://localhost:9000/v1';
  config.agents.defaults.model = 'gpt-4o-mini';

  return {
    config,
    workspacePath,
    sessionManager: new SessionManager(workspacePath, { homeDir }),
    cronStore: new CronStoreRepository(undefined, { homeDir }),
  };
}

class SlowTool implements AgentTool {
  readonly name = 'slow_tool';
  readonly started = vi.fn();
  readonly aborted = vi.fn();

  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: this.name,
        description: 'slow tool',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    };
  }

  async execute(_args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    this.started();
    await new Promise<void>((resolve, reject) => {
      const signal = context.abortSignal;
      if (!signal) {
        reject(new Error('missing abort signal'));
        return;
      }
      if (signal.aborted) {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
        return;
      }
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        this.aborted();
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return {
      ok: true,
      tool: this.name,
      data: {
        done: true,
      },
    };
  }
}

describe('task cancel compatibility', () => {
  test('stop returns no-active-task when session is idle', async () => {
    const context = await createLoopContext();
    const loop = new AgentLoop(context);

    const result = await loop.processDirect('/stop', 'cli:test');

    expect(result.content).toContain('No active task');
    expect(result.suppressOutbound).toBe(false);
  });

  test('processing lock serializes concurrent requests', async () => {
    const context = await createLoopContext();
    const order: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      const rawInput = body.messages?.findLast((message) => message.role === 'user')?.content ?? 'unknown';
      const input = rawInput.split('\n\n').at(-1) ?? rawInput;
      order.push(`start-${input}`);
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push(`end-${input}`);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: `done-${input}`,
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 1,
            completion_tokens: 1,
            total_tokens: 2,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const loop = new AgentLoop({
      ...context,
      fetchImpl: fetchMock,
    });

    const [first, second] = await Promise.all([
      loop.processDirect('a', 'cli:one'),
      loop.processDirect('b', 'cli:two'),
    ]);

    expect(first.content).toBe('done-a');
    expect(second.content).toBe('done-b');
    expect(order).toEqual(['start-a', 'end-a', 'start-b', 'end-b']);
  });

  test('stop cancels active foreground task and suppresses duplicate outbound', async () => {
    const context = await createLoopContext();
    const slowTool = new SlowTool();
    const toolRegistry = new ToolRegistry();
    toolRegistry.register(slowTool);
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string }>;
      };
      const hasToolMessage = (body.messages ?? []).some((message) => message.role === 'tool');
      if (!hasToolMessage) {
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
                        name: 'slow_tool',
                        arguments: '{}',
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
      }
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
            prompt_tokens: 1,
            completion_tokens: 1,
            total_tokens: 2,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const loop = new AgentLoop({
      ...context,
      toolRegistry,
      fetchImpl: fetchMock,
    });

    const longTask = loop.processDirect('run slow tool', 'cli:test');
    await vi.waitFor(() => {
      expect(slowTool.started).toHaveBeenCalledTimes(1);
    });

    const stopResult = await loop.processDirect('/stop', 'cli:test');
    const cancelledResult = await longTask;

    expect(stopResult.content).toContain('Stopped 1 task');
    expect(cancelledResult.finishReason).toBe('cancelled');
    expect(cancelledResult.suppressOutbound).toBe(true);
    expect(slowTool.aborted).toHaveBeenCalledTimes(1);
  });

  test('new command clears the active session and returns a fresh marker', async () => {
    const context = await createLoopContext();
    const session = await context.sessionManager.getOrCreate('cli:new-session');
    session.addMessage('user', 'old content');
    await context.sessionManager.save(session);

    const loop = new AgentLoop(context);
    const result = await loop.processDirect('/new', 'cli:new-session');
    await loop.close();

    expect(result.finishReason).toBe('new');
    expect(result.content).toBe('New session started.');

    const cleared = await context.sessionManager.getOrCreate('cli:new-session');
    expect(cleared.messages).toHaveLength(0);
  });

  test('subagent manager cancels tasks by session', async () => {
    const aborted = vi.fn();
    const manager = new SubagentManager({
      runTask: async ({ abortSignal }) => {
        await new Promise<void>((resolve, reject) => {
          if (abortSignal.aborted) {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
            return;
          }
          const onAbort = () => {
            abortSignal.removeEventListener('abort', onAbort);
            aborted();
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          abortSignal.addEventListener('abort', onAbort, { once: true });
        });
        return 'done';
      },
    });

    await manager.spawn({
      task: 'slow task',
      originChannel: 'cli',
      originChatId: 'test',
      sessionKey: 'cli:test',
    });

    const cancelled = await manager.cancelBySession('cli:test');
    await vi.waitFor(() => {
      expect(aborted).toHaveBeenCalledTimes(1);
    });

    expect(cancelled).toBe(1);
  });
});
