import { describe, expect, test } from 'vitest';

import { SubagentManager } from '../../src/agent/subagent.js';

describe('subagent manager compatibility', () => {
  test('spawn returns started status and publishes completion payload', async () => {
    let completionPayload:
      | {
          status: 'ok' | 'error';
          task: string;
          result: string;
          originChannel: string;
          originChatId: string;
        }
      | undefined;

    const completionPromise = new Promise<void>((resolve) => {
      const manager = new SubagentManager({
        runTask: async ({ task }) => {
          return `done:${task}`;
        },
        onComplete: async (completion) => {
          completionPayload = {
            status: completion.status,
            task: completion.task,
            result: completion.result,
            originChannel: completion.originChannel,
            originChatId: completion.originChatId,
          };
          resolve();
        },
      });

      void manager.spawn({
        task: 'summarize commits',
        label: 'summary',
        originChannel: 'telegram',
        originChatId: 'chat-1',
        sessionKey: 'telegram:chat-1',
      });
    });

    await completionPromise;
    expect(completionPayload).toMatchObject({
      status: 'ok',
      task: 'summarize commits',
      result: 'done:summarize commits',
      originChannel: 'telegram',
      originChatId: 'chat-1',
    });
  });

  test('failed runTask marks completion as error', async () => {
    let completionStatus: 'ok' | 'error' | null = null;

    const completionPromise = new Promise<void>((resolve) => {
      const manager = new SubagentManager({
        runTask: async () => {
          throw new Error('boom');
        },
        onComplete: async (completion) => {
          completionStatus = completion.status;
          resolve();
        },
      });

      void manager.spawn({
        task: 'failing task',
        originChannel: 'discord',
        originChatId: 'chat-2',
        sessionKey: 'discord:chat-2',
      });
    });

    await completionPromise;
    expect(completionStatus).toBe('error');
  });
});
