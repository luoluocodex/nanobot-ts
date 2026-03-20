import { describe, expect, test } from 'vitest';

import type { InboundMessage } from '../../src/bus/index.js';
import { QQChannel } from '../../src/channels/index.js';
import type { QQChannelConfig } from '../../src/channels/types.js';

class FakeQQApi {
  readonly c2cCalls: Array<Record<string, unknown>> = [];
  readonly groupCalls: Array<Record<string, unknown>> = [];

  async post_c2c_message(options: Record<string, unknown>): Promise<void> {
    this.c2cCalls.push(options);
  }

  async post_group_message(options: Record<string, unknown>): Promise<void> {
    this.groupCalls.push(options);
  }
}

class FakeQQClient {
  readonly api = new FakeQQApi();
}

function makeConfig(overrides: Partial<QQChannelConfig> = {}): QQChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    appId: 'app',
    secret: 'secret',
    msgFormat: 'plain',
    ...overrides,
  };
}

describe('qq channel compat', () => {
  test('group inbound routes to group chat id', async () => {
    const channel = new QQChannel(makeConfig({ allowFrom: ['user1'] }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const onMessage = (channel as unknown as {
      _onMessage: (data: unknown, isGroup?: boolean) => Promise<void>;
    })._onMessage.bind(channel);

    await onMessage(
      {
        id: 'msg1',
        content: 'hello',
        group_openid: 'group123',
        author: {
          member_openid: 'user1',
        },
      },
      true,
    );

    expect(inbound).toHaveLength(1);
    expect(inbound[0]).toMatchObject({
      senderId: 'user1',
      chatId: 'group123',
      content: 'hello',
    });
  });

  test('send group message uses group api with incremented msg seq', async () => {
    const channel = new QQChannel(makeConfig());
    const client = new FakeQQClient();
    (channel as unknown as { client: FakeQQClient }).client = client;
    (channel as unknown as { chatTypeCache: Map<string, 'group' | 'c2c'> }).chatTypeCache.set('group123', 'group');

    await channel.send({
      channel: 'qq',
      chatId: 'group123',
      content: 'hello',
      metadata: { message_id: 'msg1' },
    });

    expect(client.api.groupCalls).toHaveLength(1);
    expect(client.api.groupCalls[0]).toEqual({
      group_openid: 'group123',
      msg_type: 0,
      content: 'hello',
      msg_id: 'msg1',
      msg_seq: 2,
    });
    expect(client.api.c2cCalls).toHaveLength(0);
  });

  test('send direct message uses c2c api with plain text payload', async () => {
    const channel = new QQChannel(makeConfig());
    const client = new FakeQQClient();
    (channel as unknown as { client: FakeQQClient }).client = client;

    await channel.send({
      channel: 'qq',
      chatId: 'user123',
      content: 'hello direct',
      metadata: { message_id: 'msg2' },
    });

    expect(client.api.c2cCalls).toHaveLength(1);
    expect(client.api.c2cCalls[0]).toEqual({
      openid: 'user123',
      msg_type: 0,
      content: 'hello direct',
      msg_id: 'msg2',
      msg_seq: 2,
    });
    expect(client.api.groupCalls).toHaveLength(0);
  });

  test('send uses markdown payload when msgFormat=markdown', async () => {
    const channel = new QQChannel(makeConfig({ msgFormat: 'markdown' }));
    const client = new FakeQQClient();
    (channel as unknown as { client: FakeQQClient }).client = client;

    await channel.send({
      channel: 'qq',
      chatId: 'user123',
      content: 'hello markdown',
      metadata: { message_id: 'msg3' },
    });

    expect(client.api.c2cCalls).toHaveLength(1);
    expect(client.api.c2cCalls[0]).toEqual({
      openid: 'user123',
      msg_type: 2,
      markdown: {
        content: 'hello markdown',
      },
      msg_id: 'msg3',
      msg_seq: 2,
    });
  });
});
