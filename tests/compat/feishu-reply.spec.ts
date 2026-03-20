import { describe, expect, test, vi } from 'vitest';

import type { InboundMessage } from '../../src/bus/index.js';
import { FeishuChannel } from '../../src/channels/index.js';
import type { FeishuChannelConfig } from '../../src/channels/types.js';

function makeConfig(overrides: Partial<FeishuChannelConfig> = {}): FeishuChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    appId: 'app',
    appSecret: 'secret',
    encryptKey: '',
    verificationToken: '',
    reactEmoji: 'THUMBSUP',
    groupPolicy: 'mention',
    replyToMessage: false,
    ...overrides,
  };
}

describe('feishu reply compatibility', () => {
  test('send replies to original message when replyToMessage=true', async () => {
    const channel = new FeishuChannel(makeConfig({ replyToMessage: true }));
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            code: 0,
            tenant_access_token: 'tenant-token',
            expire: 7200,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      })
      .mockImplementationOnce(async (input, init) => {
        expect(String(input)).toContain('/im/v1/messages/om_parent/reply');
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        expect(body.msg_type).toBe('text');
        return new Response(JSON.stringify({ code: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

    vi.stubGlobal('fetch', fetchMock);
    try {
      await channel.send({
        channel: 'feishu',
        chatId: 'oc_group_1',
        content: 'hello',
        metadata: {
          messageId: 'om_parent',
        },
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('tool hint formatter splits only top-level calls', () => {
    expect(FeishuChannel._formatToolHintLines('web_search("a,b"), read_file("/tmp/a.txt")')).toBe(
      'web_search("a,b")\nread_file("/tmp/a.txt")',
    );
  });

  test('inbound reply prepends fetched parent context', async () => {
    const channel = new FeishuChannel(makeConfig({ groupPolicy: 'open' }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            code: 0,
            tenant_access_token: 'tenant-token',
            expire: 7200,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      })
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              message: {
                msg_type: 'text',
                body: {
                  content: JSON.stringify({ text: 'original question' }),
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });

    vi.stubGlobal('fetch', fetchMock);
    try {
      const handleInboundEvent = (channel as unknown as {
        handleInboundEvent: (event: unknown) => Promise<void>;
      }).handleInboundEvent.bind(channel);

      await handleInboundEvent({
        sender: {
          sender_id: { open_id: 'ou_user_1' },
        },
        message: {
          message_id: 'om_child',
          chat_id: 'oc_group_1',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text: 'follow up' }),
          parent_id: 'om_parent',
          root_id: 'om_root',
        },
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(inbound).toHaveLength(1);
    expect(inbound[0]?.content).toBe('[Reply to: original question]\nfollow up');
    expect(inbound[0]?.metadata).toMatchObject({
      parentId: 'om_parent',
      rootId: 'om_root',
    });
  });
});
