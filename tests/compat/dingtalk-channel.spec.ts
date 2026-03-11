import { describe, expect, test, vi } from 'vitest';

import type { InboundMessage } from '../../src/bus/index.js';
import { DingTalkChannel } from '../../src/channels/index.js';
import type { DingTalkChannelConfig } from '../../src/channels/types.js';

function makeConfig(overrides: Partial<DingTalkChannelConfig> = {}): DingTalkChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    clientId: 'app',
    clientSecret: 'secret',
    ...overrides,
  };
}

describe('dingtalk channel compat', () => {
  test('group message keeps sender id and routes chat id', async () => {
    const channel = new DingTalkChannel(makeConfig({ allowFrom: ['user1'] }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const handleStreamMessage = (channel as unknown as {
      handleStreamMessage: (message: unknown) => Promise<void>;
    }).handleStreamMessage.bind(channel);
    await handleStreamMessage({
      data: {
        senderStaffId: 'user1',
        senderNick: 'Alice',
        text: { content: 'hello' },
        conversationType: '2',
        conversationId: 'conv123',
      },
      headers: {
        messageId: 'msg-1',
      },
    });

    expect(inbound).toHaveLength(1);
    expect(inbound[0]).toMatchObject({
      senderId: 'user1',
      chatId: 'group:conv123',
      content: 'hello',
    });
    expect(inbound[0]?.metadata).toMatchObject({
      conversationType: '2',
      conversationId: 'conv123',
    });
  });

  test('send uses group messages api for group chat ids', async () => {
    const channel = new DingTalkChannel(makeConfig());
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('/gettoken?')) {
        return new Response(JSON.stringify({ access_token: 'token', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(url).toBe('https://api.dingtalk.com/v1.0/robot/groupMessages/send');
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(body.openConversationId).toBe('conv123');
      expect(body.msgKey).toBe('sampleMarkdown');
      return new Response(JSON.stringify({ errcode: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await channel.send({
        channel: 'dingtalk',
        chatId: 'group:conv123',
        content: 'hello',
        metadata: {},
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('voice recognition text is used when text payload is empty', async () => {
    const channel = new DingTalkChannel(makeConfig({ allowFrom: ['user1'] }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const handleStreamMessage = (channel as unknown as {
      handleStreamMessage: (message: unknown) => Promise<void>;
    }).handleStreamMessage.bind(channel);
    await handleStreamMessage({
      data: {
        senderStaffId: 'user1',
        senderNick: 'Alice',
        text: { content: '' },
        extensions: { content: { recognition: 'voice transcript' } },
        conversationType: '2',
        conversationId: 'conv123',
      },
      headers: {
        messageId: 'msg-2',
      },
    });

    expect(inbound).toHaveLength(1);
    expect(inbound[0]).toMatchObject({
      senderId: 'user1',
      chatId: 'group:conv123',
      content: 'voice transcript',
    });
  });
});
