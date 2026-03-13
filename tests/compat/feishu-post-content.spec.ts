import { describe, expect, test } from 'vitest';

import { FeishuChannel, _extractPostContent } from '../../src/channels/feishu.js';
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
    ...overrides,
  };
}

describe('feishu post content compat', () => {
  test('extract post content supports wrapped post payload', () => {
    const payload = {
      post: {
        zh_cn: {
          title: '日报',
          content: [[{ tag: 'text', text: '完成' }, { tag: 'img', image_key: 'img_1' }]],
        },
      },
    };

    expect(_extractPostContent(payload)).toEqual({
      text: '日报 完成',
      imageKeys: ['img_1'],
    });
  });

  test('extract post content keeps direct shape behavior', () => {
    const payload = {
      title: 'Daily',
      content: [[
        { tag: 'text', text: 'report' },
        { tag: 'img', image_key: 'img_a' },
        { tag: 'img', image_key: 'img_b' },
      ]],
    };

    expect(_extractPostContent(payload)).toEqual({
      text: 'Daily report',
      imageKeys: ['img_a', 'img_b'],
    });
  });

  test('register optional event keeps builder when method is missing', () => {
    class Builder {}

    const builder = new Builder();
    const same = FeishuChannel._registerOptionalEvent(builder, 'missing', {});
    expect(same).toBe(builder);
  });

  test('register optional event invokes supported method', () => {
    const called: unknown[] = [];

    class Builder {
      registerEvent(handler: unknown) {
        called.push(handler);
        return this;
      }
    }

    const builder = new Builder();
    const handler = { hello: 'world' };
    const same = FeishuChannel._registerOptionalEvent(builder, 'registerEvent', handler);

    expect(same).toBe(builder);
    expect(called).toEqual([handler]);
  });

  test('inbound post message is normalized to extracted post text', async () => {
    const channel = new FeishuChannel(makeConfig({ groupPolicy: 'open' }));
    const inbound: Array<{ content: string }> = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: { content: string }) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const handleInboundEvent = (channel as unknown as {
      handleInboundEvent: (event: unknown) => Promise<void>;
    }).handleInboundEvent.bind(channel);

    await handleInboundEvent({
      sender: {
        sender_id: { open_id: 'ou_user_1' },
      },
      message: {
        message_id: 'om_1',
        chat_id: 'oc_group_1',
        chat_type: 'group',
        message_type: 'post',
        content: JSON.stringify({
          post: {
            zh_cn: {
              title: '日报',
              content: [[{ tag: 'text', text: '完成' }]],
            },
          },
        }),
      },
    });

    expect(inbound).toHaveLength(1);
    expect(inbound[0]).toMatchObject({
      content: '日报 完成',
      chatId: 'oc_group_1',
      senderId: 'ou_user_1',
    });
  });

  test('group policy mention ignores unmentioned group messages', async () => {
    const channel = new FeishuChannel(makeConfig({ groupPolicy: 'mention' }));
    const inbound: Array<{ content: string }> = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: { content: string }) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const handleInboundEvent = (channel as unknown as {
      handleInboundEvent: (event: unknown) => Promise<void>;
    }).handleInboundEvent.bind(channel);

    await handleInboundEvent({
      sender: {
        sender_id: { open_id: 'ou_user_1' },
      },
      message: {
        message_id: 'om_2',
        chat_id: 'oc_group_2',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({
          text: 'plain group message',
        }),
      },
    });

    expect(inbound).toHaveLength(0);
  });

  test('group policy mention accepts group messages that mention the bot', async () => {
    const channel = new FeishuChannel(makeConfig({ groupPolicy: 'mention' }));
    const inbound: Array<{ content: string }> = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: { content: string }) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const handleInboundEvent = (channel as unknown as {
      handleInboundEvent: (event: unknown) => Promise<void>;
    }).handleInboundEvent.bind(channel);

    await handleInboundEvent({
      sender: {
        sender_id: { open_id: 'ou_user_1' },
      },
      message: {
        message_id: 'om_3',
        chat_id: 'oc_group_3',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({
          text: '@bot hi',
        }),
        mentions: [
          {
            id: {
              open_id: 'ou_bot_1',
            },
          },
        ],
      },
    });

    expect(inbound).toHaveLength(1);
    expect(inbound[0]?.content).toBe('@bot hi');
  });
});
