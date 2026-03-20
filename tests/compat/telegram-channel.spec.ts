import { describe, expect, test, vi } from 'vitest';

import type { InboundMessage } from '../../src/bus/index.js';
import { TelegramChannel } from '../../src/channels/index.js';
import type { TelegramChannelConfig } from '../../src/channels/types.js';
import * as networkSecurity from '../../src/security/network.js';

function makeConfig(overrides: Partial<TelegramChannelConfig> = {}): TelegramChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    token: '123:abc',
    proxy: null,
    replyToMessage: false,
    groupPolicy: 'mention',
    ...overrides,
  };
}

function makeMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    message_id: 1,
    chat: {
      id: '-100123',
      type: 'group',
    },
    from: {
      id: '12345',
      username: 'alice',
    },
    ...overrides,
  };
}

describe('telegram channel compat', () => {
  test('derive topic session key uses thread id for non-private chats', () => {
    expect(
      TelegramChannel._deriveTopicSessionKey({
        chat: {
          type: 'supergroup',
          id: '-100123',
        },
        message_thread_id: 42,
      }),
    ).toBe('telegram:-100123:topic:42');
  });

  test('allowFrom accepts legacy telegram id username formats', () => {
    const channel = new TelegramChannel(
      makeConfig({
        allowFrom: ['12345', 'alice', '67890|bob'],
      }),
    );

    expect(channel.isAllowedSender('12345|carol')).toBe(true);
    expect(channel.isAllowedSender('99999|alice')).toBe(true);
    expect(channel.isAllowedSender('67890|bob')).toBe(true);
  });

  test('allowFrom rejects invalid legacy telegram sender shapes', () => {
    const channel = new TelegramChannel(
      makeConfig({
        allowFrom: ['alice'],
      }),
    );

    expect(channel.isAllowedSender('attacker|alice|extra')).toBe(false);
    expect(channel.isAllowedSender('not-a-number|alice')).toBe(false);
  });

  test('get extension falls back to original filename suffix', () => {
    const channel = new TelegramChannel(makeConfig());
    const getExtension = (channel as unknown as {
      _getExtension: (type: 'image' | 'voice' | 'audio' | 'file' | 'attachment', mimeType?: string, originalFilename?: string) => string;
    })._getExtension.bind(channel);

    expect(getExtension('file', undefined, 'report.pdf')).toBe('.pdf');
    expect(getExtension('file', undefined, 'archive.tar.gz')).toBe('.tar.gz');
  });

  test('send progress keeps message in topic', async () => {
    const channel = new TelegramChannel(makeConfig());
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(body.message_thread_id).toBe(42);
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await channel.send({
        channel: 'telegram',
        chatId: '123',
        content: 'hello',
        metadata: { _progress: true, message_thread_id: 42 },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('start uses proxy dispatcher for getMe and getUpdates', async () => {
    const channel = new TelegramChannel(makeConfig({ proxy: 'http://127.0.0.1:7890' }));
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(init && 'dispatcher' in init && init.dispatcher).toBeTruthy();
      const url = String(input);
      if (url.includes('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { id: 999, username: 'nanobot_test' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/getUpdates')) {
        queueMicrotask(() => {
          void channel.stop();
        });
        return new Response(JSON.stringify({ ok: true, result: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await channel.start({
        publishInbound: async () => {},
        mediaRootDir: '/tmp',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('send uses proxy dispatcher when configured', async () => {
    const channel = new TelegramChannel(makeConfig({ proxy: 'http://127.0.0.1:7890' }));
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init && 'dispatcher' in init && init.dispatcher).toBeTruthy();
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await channel.send({
        channel: 'telegram',
        chatId: '123',
        content: 'hello',
        metadata: {},
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('send reply infers topic from message id cache', async () => {
    const channel = new TelegramChannel(makeConfig({ replyToMessage: true }));
    const threads = (channel as unknown as { messageThreads: Map<string, number> }).messageThreads;
    threads.set('123:10', 42);

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(body.message_thread_id).toBe(42);
      expect(body.reply_parameters).toEqual({
        message_id: 10,
        allow_sending_without_reply: true,
      });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await channel.send({
        channel: 'telegram',
        chatId: '123',
        content: 'hello',
        metadata: { message_id: 10 },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('send remote media url after security validation', async () => {
    const channel = new TelegramChannel(makeConfig());
    const validateSpy = vi.spyOn(networkSecurity, 'validateUrlTarget').mockResolvedValue({
      ok: true,
      error: '',
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toContain('/sendPhoto');
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(body.chat_id).toBe('123');
      expect(body.photo).toBe('https://example.com/cat.jpg');
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await channel.send({
        channel: 'telegram',
        chatId: '123',
        content: '',
        media: ['https://example.com/cat.jpg'],
        metadata: {},
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      validateSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test('send blocks unsafe remote media url and falls back to placeholder text', async () => {
    const channel = new TelegramChannel(makeConfig());
    const validateSpy = vi.spyOn(networkSecurity, 'validateUrlTarget').mockResolvedValue({
      ok: false,
      error: 'Blocked: example.com resolves to private/internal address 127.0.0.1',
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toContain('/sendMessage');
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(body.text).toBe('[Failed to send: internal.jpg]');
      return new Response(JSON.stringify({ ok: true, result: { message_id: 100 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await channel.send({
        channel: 'telegram',
        chatId: '123',
        content: '',
        media: ['http://example.com/internal.jpg'],
        metadata: {},
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      validateSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test('group policy mention ignores unmentioned group message and caches bot identity', async () => {
    const channel = new TelegramChannel(makeConfig({ groupPolicy: 'mention' }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ ok: true, result: { id: 999, username: 'nanobot_test' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const handleMessage = (channel as unknown as {
        handleMessage: (token: string, message: Record<string, unknown>) => Promise<void>;
      }).handleMessage.bind(channel);
      await handleMessage('123:abc', makeMessage({ text: 'hello everyone', entities: [] }));
      await handleMessage('123:abc', makeMessage({ text: '@nanobot_test hi', entities: [{ type: 'mention', offset: 0, length: 13 }] }));
      await handleMessage('123:abc', makeMessage({ text: '@nanobot_test again', entities: [{ type: 'mention', offset: 0, length: 13 }] }));

      expect(inbound).toHaveLength(2);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('group policy mention accepts caption mention and reply to bot', async () => {
    const channel = new TelegramChannel(makeConfig({ groupPolicy: 'mention' }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ ok: true, result: { id: 999, username: 'nanobot_test' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const handleMessage = (channel as unknown as {
        handleMessage: (token: string, message: Record<string, unknown>) => Promise<void>;
      }).handleMessage.bind(channel);
      await handleMessage(
        '123:abc',
        makeMessage({
          caption: '@nanobot_test photo',
          caption_entities: [{ type: 'mention', offset: 0, length: 13 }],
        }),
      );
      await handleMessage(
        '123:abc',
        makeMessage({
          text: 'reply',
          reply_to_message: { from_user: { id: 999 } },
        }),
      );

      expect(inbound).toHaveLength(2);
      expect(inbound[0]?.content).toBe('@nanobot_test photo');
      expect(inbound[1]?.content).toBe('reply');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('group policy open accepts plain group message without bot lookup', async () => {
    const channel = new TelegramChannel(makeConfig({ groupPolicy: 'open' }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('should not fetch getMe');
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const handleMessage = (channel as unknown as {
        handleMessage: (token: string, message: Record<string, unknown>) => Promise<void>;
      }).handleMessage.bind(channel);
      await handleMessage('123:abc', makeMessage({ text: 'hello group' }));

      expect(inbound).toHaveLength(1);
      expect(inbound[0]?.content).toBe('hello group');
      expect(fetchMock).toHaveBeenCalledTimes(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('topic metadata exports session key and message thread id', async () => {
    const channel = new TelegramChannel(makeConfig({ groupPolicy: 'open' }));
    const inbound: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        inbound.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const handleMessage = (channel as unknown as {
      handleMessage: (token: string, message: Record<string, unknown>) => Promise<void>;
    }).handleMessage.bind(channel);
    await handleMessage(
      '123:abc',
      makeMessage({
        text: 'topic hello',
        chat: { id: '-100123', type: 'supergroup' },
        message_thread_id: 42,
      }),
    );

    expect(inbound[0]?.metadata).toMatchObject({
      messageThreadId: 42,
      sessionKey: 'telegram:-100123:topic:42',
    });
  });
});
