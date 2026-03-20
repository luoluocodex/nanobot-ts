import { describe, expect, test } from 'vitest';

import { SlackChannel } from '../../src/channels/index.js';
import type { SlackChannelConfig } from '../../src/channels/types.js';

class FakeSlackWebClient {
  readonly chatPostCalls: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  readonly fileUploadCalls: Array<{ channel: string; file: string; thread_ts?: string }> = [];
  readonly reactionAddCalls: Array<{ channel: string; name: string; timestamp: string }> = [];
  readonly reactionRemoveCalls: Array<{ channel: string; name: string; timestamp: string }> = [];

  async chatPostMessage(options: { channel: string; text: string; thread_ts?: string }): Promise<void> {
    this.chatPostCalls.push(options);
  }

  async filesUploadV2(options: { channel: string; file: string; thread_ts?: string }): Promise<void> {
    this.fileUploadCalls.push(options);
  }

  async reactionsAdd(options: { channel: string; name: string; timestamp: string }): Promise<void> {
    this.reactionAddCalls.push(options);
  }

  async reactionsRemove(options: { channel: string; name: string; timestamp: string }): Promise<void> {
    this.reactionRemoveCalls.push(options);
  }
}

function makeConfig(overrides: Partial<SlackChannelConfig> = {}): SlackChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    mode: 'socket',
    webhookPath: '/slack/events',
    botToken: 'xoxb-demo',
    appToken: 'xapp-demo',
    userTokenReadOnly: true,
    replyInThread: true,
    reactEmoji: 'eyes',
    doneEmoji: 'white_check_mark',
    groupPolicy: 'mention',
    groupAllowFrom: [],
    dm: {
      enabled: true,
      policy: 'open',
      allowFrom: [],
    },
    ...overrides,
  };
}

describe('slack channel compat', () => {
  test('send uses thread for channel messages', async () => {
    const channel = new SlackChannel(makeConfig());
    const fakeWeb = new FakeSlackWebClient();
    (channel as unknown as { webClient: FakeSlackWebClient }).webClient = fakeWeb;

    await channel.send({
      channel: 'slack',
      chatId: 'C123',
      content: 'hello',
      media: ['/tmp/demo.txt'],
      metadata: {
        slack: {
          thread_ts: '1700000000.000100',
          channel_type: 'channel',
          event: {
            ts: '1700000000.000200',
          },
        },
      },
    });

    expect(fakeWeb.chatPostCalls).toHaveLength(1);
    expect(fakeWeb.chatPostCalls[0]).toEqual({
      channel: 'C123',
      text: 'hello\n',
      thread_ts: '1700000000.000100',
    });
    expect(fakeWeb.fileUploadCalls).toHaveLength(1);
    expect(fakeWeb.fileUploadCalls[0]).toEqual({
      channel: 'C123',
      file: '/tmp/demo.txt',
      thread_ts: '1700000000.000100',
    });
    expect(fakeWeb.reactionRemoveCalls).toEqual([
      {
        channel: 'C123',
        name: 'eyes',
        timestamp: '1700000000.000200',
      },
    ]);
    expect(fakeWeb.reactionAddCalls).toEqual([
      {
        channel: 'C123',
        name: 'white_check_mark',
        timestamp: '1700000000.000200',
      },
    ]);
  });

  test('send omits thread for dm messages', async () => {
    const channel = new SlackChannel(makeConfig());
    const fakeWeb = new FakeSlackWebClient();
    (channel as unknown as { webClient: FakeSlackWebClient }).webClient = fakeWeb;

    await channel.send({
      channel: 'slack',
      chatId: 'D123',
      content: 'hello',
      media: ['/tmp/demo.txt'],
      metadata: {
        slack: {
          thread_ts: '1700000000.000100',
          channel_type: 'im',
        },
      },
    });

    expect(fakeWeb.chatPostCalls).toHaveLength(1);
    expect(fakeWeb.chatPostCalls[0]).toEqual({
      channel: 'D123',
      text: 'hello\n',
    });
    expect(fakeWeb.fileUploadCalls).toHaveLength(1);
    expect(fakeWeb.fileUploadCalls[0]).toEqual({
      channel: 'D123',
      file: '/tmp/demo.txt',
    });
  });
});
