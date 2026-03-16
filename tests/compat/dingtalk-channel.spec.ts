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

  test('file message appends downloaded file path to content', async () => {
    const channel = new DingTalkChannel(makeConfig({ allowFrom: ['user1'] }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };
    (channel as unknown as {
      downloadDingtalkFile: (downloadCode: string, filename: string, senderId: string) => Promise<string | null>;
    }).downloadDingtalkFile = vi.fn(async (_downloadCode, filename, senderId) => `/tmp/dingtalk/${senderId}/${filename}`);

    const handleStreamMessage = (channel as unknown as {
      handleStreamMessage: (message: unknown) => Promise<void>;
    }).handleStreamMessage.bind(channel);
    await handleStreamMessage({
      data: {
        senderStaffId: 'user1',
        senderNick: 'Alice',
        messageType: 'file',
        content: {
          downloadCode: 'code-1',
          fileName: 'report.xlsx',
        },
        conversationType: '1',
      },
      headers: {
        messageId: 'msg-3',
      },
    });

    expect(inbound).toHaveLength(1);
    expect(inbound[0]?.content).toContain('[File]');
    expect(inbound[0]?.content).toContain('/tmp/dingtalk/user1/report.xlsx');
  });

  test('picture message downloads image and appends saved path', async () => {
    const channel = new DingTalkChannel(makeConfig({ allowFrom: ['user1'] }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };
    (channel as unknown as {
      downloadDingtalkFile: (downloadCode: string, filename: string, senderId: string) => Promise<string | null>;
    }).downloadDingtalkFile = vi.fn(async () => '/tmp/dingtalk/user1/image.jpg');

    const handleStreamMessage = (channel as unknown as {
      handleStreamMessage: (message: unknown) => Promise<void>;
    }).handleStreamMessage.bind(channel);
    await handleStreamMessage({
      data: {
        senderStaffId: 'user1',
        senderNick: 'Alice',
        messageType: 'picture',
        imageContent: {
          downloadCode: 'code-image',
        },
      },
      headers: {
        messageId: 'msg-4',
      },
    });

    expect(inbound).toHaveLength(1);
    expect(inbound[0]?.content).toContain('[Image]');
    expect(inbound[0]?.content).toContain('/tmp/dingtalk/user1/image.jpg');
  });

  test('richText message keeps text and downloaded attachment paths', async () => {
    const channel = new DingTalkChannel(makeConfig({ allowFrom: ['user1'] }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };
    (channel as unknown as {
      downloadDingtalkFile: (downloadCode: string, filename: string, senderId: string) => Promise<string | null>;
    }).downloadDingtalkFile = vi.fn(async (_downloadCode, filename, senderId) => `/tmp/dingtalk/${senderId}/${filename}`);

    const handleStreamMessage = (channel as unknown as {
      handleStreamMessage: (message: unknown) => Promise<void>;
    }).handleStreamMessage.bind(channel);
    await handleStreamMessage({
      data: {
        senderStaffId: 'user1',
        senderNick: 'Alice',
        messageType: 'richText',
        richTextContent: {
          richTextList: [
            { type: 'text', text: 'weekly summary' },
            { downloadCode: 'code-2', fileName: 'summary.pdf' },
          ],
        },
      },
      headers: {
        messageId: 'msg-5',
      },
    });

    expect(inbound).toHaveLength(1);
    expect(inbound[0]?.content).toContain('weekly summary');
    expect(inbound[0]?.content).toContain('/tmp/dingtalk/user1/summary.pdf');
  });
});
