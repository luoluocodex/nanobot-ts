import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { AgentLoop } from '../../src/agent/index.js';
import { createDefaultConfig } from '../../src/config/schema.js';
import { CronStoreRepository } from '../../src/cron/store.js';
import { SessionManager } from '../../src/session/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('agent loop with tools', () => {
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
});
