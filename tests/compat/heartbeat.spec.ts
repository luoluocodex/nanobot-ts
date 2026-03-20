import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { HEARTBEAT_OK_TOKEN, HEARTBEAT_PROMPT, HeartbeatService, isHeartbeatEmpty } from '../../src/heartbeat/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('heartbeat runtime compatibility', () => {
  test('isHeartbeatEmpty skips headers/comments/empty checkboxes', () => {
    expect(isHeartbeatEmpty(null)).toBe(true);
    expect(isHeartbeatEmpty('# title\n<!-- comment -->\n- [ ]\n')).toBe(true);
    expect(isHeartbeatEmpty('# title\n- [ ] keep observing logs')).toBe(false);
  });

  test('service triggers heartbeat when file has actionable content', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);
    await writeFile(path.join(workspacePath, 'HEARTBEAT.md'), '# TODO\n- [ ] check pending tasks\n', 'utf8');

    const prompts: string[] = [];
    const service = new HeartbeatService({
      workspacePath,
      intervalMs: 20,
      async onHeartbeat(prompt) {
        prompts.push(prompt);
        return HEARTBEAT_OK_TOKEN;
      },
    });

    await service.start();
    await new Promise((resolve) => setTimeout(resolve, 70));
    service.stop();

    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts[0]).toContain(HEARTBEAT_PROMPT);
  });

  test('service skips when heartbeat file has no actionable tasks', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);
    await writeFile(path.join(workspacePath, 'HEARTBEAT.md'), '# Empty\n- [ ]\n', 'utf8');

    let calls = 0;
    const service = new HeartbeatService({
      workspacePath,
      intervalMs: 20,
      async onHeartbeat() {
        calls += 1;
        return HEARTBEAT_OK_TOKEN;
      },
    });

    await service.start();
    await new Promise((resolve) => setTimeout(resolve, 70));
    service.stop();

    expect(calls).toBe(0);
  });

  test('start is idempotent in provider decision mode', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);

    const service = new HeartbeatService({
      workspacePath,
      provider: {
        async chatWithRetry() {
          return {
            content: '',
            finishReason: 'stop',
            toolCalls: [],
            usage: null,
            raw: {},
          };
        },
      },
      model: 'gpt-4o-mini',
      intervalMs: 9999,
    });

    await service.start();
    const firstTimer = (service as unknown as { timer: NodeJS.Timeout | null }).timer;
    await service.start();

    expect((service as unknown as { timer: NodeJS.Timeout | null }).timer).toBe(firstTimer);
    service.stop();
  });

  test('provider decision skips when no tool call is returned', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);

    const service = new HeartbeatService({
      workspacePath,
      provider: {
        async chatWithRetry() {
          return {
            content: 'no tool call',
            finishReason: 'stop',
            toolCalls: [],
            usage: null,
            raw: {},
          };
        },
      },
      model: 'gpt-4o-mini',
    });

    const decide = (service as unknown as {
      decide: (content: string) => Promise<{ action: 'skip' | 'run'; tasks: string }>;
    }).decide.bind(service);
    await expect(decide('heartbeat content')).resolves.toEqual({ action: 'skip', tasks: '' });
  });

  test('triggerNow executes when provider decision is run', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);
    await writeFile(path.join(workspacePath, 'HEARTBEAT.md'), '- [ ] do thing\n', 'utf8');

    const executed: string[] = [];
    const service = new HeartbeatService({
      workspacePath,
      provider: {
        async chatWithRetry() {
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'hb_1',
                name: 'heartbeat',
                rawArguments: '{"action":"run","tasks":"check open tasks"}',
                arguments: {
                  action: 'run',
                  tasks: 'check open tasks',
                },
              },
            ],
            usage: null,
            raw: {},
          };
        },
      },
      model: 'gpt-4o-mini',
      onExecute: async (tasks) => {
        executed.push(tasks);
        return 'done';
      },
    });

    await expect(service.triggerNow()).resolves.toBe('done');
    expect(executed).toEqual(['check open tasks']);
  });

  test('triggerNow returns null when provider decision is skip', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);
    await writeFile(path.join(workspacePath, 'HEARTBEAT.md'), '- [ ] do thing\n', 'utf8');

    const onExecute = vi.fn(async (tasks: string) => tasks);
    const service = new HeartbeatService({
      workspacePath,
      provider: {
        async chatWithRetry() {
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'hb_1',
                name: 'heartbeat',
                rawArguments: '{"action":"skip"}',
                arguments: {
                  action: 'skip',
                },
              },
            ],
            usage: null,
            raw: {},
          };
        },
      },
      model: 'gpt-4o-mini',
      onExecute,
    });

    await expect(service.triggerNow()).resolves.toBeNull();
    expect(onExecute).not.toHaveBeenCalled();
  });

  test('decide prompt includes current time context', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);

    const capturedMessages: Array<{ role: string; content?: string }> = [];
    const service = new HeartbeatService({
      workspacePath,
      provider: {
        async chatWithRetry(params) {
          capturedMessages.push(...params.messages);
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'hb_1',
                name: 'heartbeat',
                rawArguments: '{"action":"skip"}',
                arguments: { action: 'skip' },
              },
            ],
            usage: null,
            raw: {},
          };
        },
      },
      model: 'gpt-4o-mini',
    });

    const decide = (service as unknown as {
      decide: (content: string) => Promise<{ action: 'skip' | 'run'; tasks: string }>;
    }).decide.bind(service);
    await decide('- [ ] check status');

    expect(capturedMessages[1]?.content).toContain('Current Time:');
  });

  test('tick suppresses notify when evaluator returns false', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);
    await writeFile(path.join(workspacePath, 'HEARTBEAT.md'), '- [ ] check status\n', 'utf8');

    const notified: string[] = [];
    const service = new HeartbeatService({
      workspacePath,
      provider: {
        async chatWithRetry(params) {
          const systemContent = typeof params.messages[0]?.content === 'string' ? params.messages[0].content : '';
          if (systemContent.includes('notification gate')) {
            return {
              content: '',
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: 'eval_1',
                  name: 'evaluate_notification',
                  rawArguments: '{"should_notify":false}',
                  arguments: { should_notify: false },
                },
              ],
              usage: null,
              raw: {},
            };
          }
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'hb_1',
                name: 'heartbeat',
                rawArguments: '{"action":"run","tasks":"check status"}',
                arguments: { action: 'run', tasks: 'check status' },
              },
            ],
            usage: null,
            raw: {},
          };
        },
      },
      model: 'gpt-4o-mini',
      onExecute: async () => 'everything is fine',
      onNotify: async (content) => {
        notified.push(content);
      },
    });

    const tick = (service as unknown as { tick: () => Promise<string | null> }).tick.bind(service);
    await tick();

    expect(notified).toEqual([]);
  });
});
