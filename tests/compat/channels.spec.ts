import { describe, expect, test, vi } from 'vitest';

import { ChannelManager, DingTalkChannel, TelegramChannel } from '../../src/channels/index.js';
import { createDefaultConfig } from '../../src/config/schema.js';

describe('channels integration (phase4)', () => {
  test('all runtime channels can receive inbound and dispatch outbound', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.discord.enabled = true;
    config.channels.feishu.enabled = true;
    config.channels.whatsapp.enabled = true;
    config.channels.mochat.enabled = true;
    config.channels.dingtalk.enabled = true;
    config.channels.slack.enabled = true;
    config.channels.qq.enabled = true;
    config.channels.matrix.enabled = true;
    config.channels.email.enabled = true;
    config.channels.telegram.allowFrom = ['*'];
    config.channels.discord.allowFrom = ['*'];
    config.channels.feishu.allowFrom = ['*'];
    config.channels.whatsapp.allowFrom = ['*'];
    config.channels.mochat.allowFrom = ['*'];
    config.channels.dingtalk.allowFrom = ['*'];
    config.channels.slack.allowFrom = ['*'];
    config.channels.qq.allowFrom = ['*'];
    config.channels.matrix.allowFrom = ['*'];
    config.channels.email.allowFrom = ['*'];

    const calls: Array<{ input: string; sessionKey: string }> = [];
    const manager = new ChannelManager({
      config,
      agentProcessor: {
        async processDirect(input: string, sessionKey: string) {
          calls.push({ input, sessionKey });
          return { content: `echo:${input}` };
        },
      },
    });

    await manager.handleInbound('telegram', { senderId: 'u1', chatId: 'c1', content: 'hi tg' });
    await manager.handleInbound('discord', { senderId: 'u2', chatId: 'c2', content: 'hi dc' });
    await manager.handleInbound('feishu', { senderId: 'u3', chatId: 'c3', content: 'hi fs' });
    await manager.handleInbound('whatsapp', { senderId: 'u4', chatId: 'c4', content: 'hi wa' });
    await manager.handleInbound('mochat', { senderId: 'u5', chatId: 'c5', content: 'hi mochat' });
    await manager.handleInbound('dingtalk', { senderId: 'u6', chatId: 'c6', content: 'hi dt' });
    await manager.handleInbound('slack', { senderId: 'u7', chatId: 'c7', content: 'hi slack' });
    await manager.handleInbound('qq', { senderId: 'u8', chatId: 'c8', content: 'hi qq' });
    await manager.handleInbound('matrix', { senderId: 'u9', chatId: 'c9', content: 'hi matrix' });
    await manager.handleInbound('email', { senderId: 'u10', chatId: 'c10', content: 'hi mail' });

    expect(calls).toHaveLength(10);
    expect(calls[0]?.sessionKey).toBe('telegram:c1');
    expect(calls[1]?.sessionKey).toBe('discord:c2');
    expect(calls[2]?.sessionKey).toBe('feishu:c3');
    expect(calls[3]?.sessionKey).toBe('whatsapp:c4');
    expect(calls[4]?.sessionKey).toBe('mochat:c5');
    expect(calls[5]?.sessionKey).toBe('dingtalk:c6');
    expect(calls[6]?.sessionKey).toBe('slack:c7');
    expect(calls[7]?.sessionKey).toBe('qq:c8');
    expect(calls[8]?.sessionKey).toBe('matrix:c9');
    expect(calls[9]?.sessionKey).toBe('email:c10');

    expect(manager.getSentMessages('telegram')[0]?.content).toBe('echo:hi tg');
    expect(manager.getSentMessages('discord')[0]?.content).toBe('echo:hi dc');
    expect(manager.getSentMessages('feishu')[0]?.content).toBe('echo:hi fs');
    expect(manager.getSentMessages('whatsapp')[0]?.content).toBe('echo:hi wa');
    expect(manager.getSentMessages('mochat')[0]?.content).toBe('echo:hi mochat');
    expect(manager.getSentMessages('dingtalk')[0]?.content).toBe('echo:hi dt');
    expect(manager.getSentMessages('slack')[0]?.content).toBe('echo:hi slack');
    expect(manager.getSentMessages('qq')[0]?.content).toBe('echo:hi qq');
    expect(manager.getSentMessages('matrix')[0]?.content).toBe('echo:hi matrix');
    expect(manager.getSentMessages('email')[0]?.content).toBe('echo:hi mail');
  });

  test('allowFrom rule blocks unauthorized sender', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.telegram.allowFrom = ['owner'];

    const manager = new ChannelManager({
      config,
      agentProcessor: {
        async processDirect(input: string) {
          return { content: `echo:${input}` };
        },
      },
    });

    const blocked = await manager.handleInbound('telegram', {
      senderId: 'guest',
      chatId: 'c1',
      content: 'hello',
    });
    expect(blocked.accepted).toBe(false);
    expect(blocked.reason).toBe('sender_not_allowed');
    expect(manager.getSentMessages('telegram')).toHaveLength(0);

    const allowed = await manager.handleInbound('telegram', {
      senderId: 'owner',
      chatId: 'c1',
      content: 'hello',
    });
    expect(allowed.accepted).toBe(true);
    expect(manager.getSentMessages('telegram')).toHaveLength(1);
  });

  test('empty allowFrom denies inbound by default', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;

    const manager = new ChannelManager({
      config,
      agentProcessor: {
        async processDirect(input: string) {
          return { content: `echo:${input}` };
        },
      },
    });

    const result = await manager.handleInbound('telegram', {
      senderId: 'someone',
      chatId: 'chat-deny',
      content: 'hello',
    });

    expect(result.accepted).toBe(false);
    expect(result.reason).toBe('sender_not_allowed');
    expect(manager.getSentMessages('telegram')).toHaveLength(0);
  });

  test('session isolation keeps separate session keys per chat/channel', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.discord.enabled = true;
    config.channels.telegram.allowFrom = ['*'];
    config.channels.discord.allowFrom = ['*'];

    const sessionKeys: string[] = [];
    const manager = new ChannelManager({
      config,
      agentProcessor: {
        async processDirect(_input: string, sessionKey: string) {
          sessionKeys.push(sessionKey);
          return { content: 'ok' };
        },
      },
    });

    await manager.handleInbound('telegram', { senderId: 'u1', chatId: 'chatA', content: 'a' });
    await manager.handleInbound('telegram', { senderId: 'u1', chatId: 'chatB', content: 'b' });
    await manager.handleInbound('discord', { senderId: 'u2', chatId: 'chatA', content: 'c' });

    expect(sessionKeys).toEqual(['telegram:chatA', 'telegram:chatB', 'discord:chatA']);
  });

  test('skips final outbound when agent marks suppressOutbound', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.telegram.allowFrom = ['*'];

    const manager = new ChannelManager({
      config,
      agentProcessor: {
        async processDirect() {
          return { content: 'already sent by tool', suppressOutbound: true };
        },
      },
    });

    const accepted = await manager.handleInbound('telegram', {
      senderId: 'u1',
      chatId: 'chat-suppress',
      content: 'notify user',
    });

    expect(accepted.accepted).toBe(true);
    expect(manager.getSentMessages('telegram')).toHaveLength(0);
  });

  test('telegram media payload is normalized into content lines', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.telegram.allowFrom = ['*'];

    const inputs: string[] = [];
    const manager = new ChannelManager({
      config,
      agentProcessor: {
        async processDirect(input: string) {
          inputs.push(input);
          return { content: 'ok' };
        },
      },
    });

    const accepted = await manager.handleInbound('telegram', {
      senderId: 'u1',
      chatId: 'chatM',
      content: 'hello',
      media: [
        {
          type: 'voice',
          transcription: 'meeting starts in 10 minutes',
        },
        {
          type: 'attachment',
          name: 'report.pdf',
          sizeBytes: 25 * 1024 * 1024,
        },
      ],
    });

    expect(accepted.accepted).toBe(true);
    expect(inputs[0]).toContain('hello');
    expect(inputs[0]).toContain('[transcription: meeting starts in 10 minutes]');
    expect(inputs[0]).toContain('[attachment: report.pdf - too large]');
  });

  test('telegram groupPolicy=mention only accepts group messages that target the bot', async () => {
    const inboundMessages: Array<{ chatId: string; content: string }> = [];
    const channel = new TelegramChannel({
      enabled: true,
      allowFrom: ['*'],
      token: 'bot-token',
      replyToMessage: false,
      groupPolicy: 'mention',
    });

    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: { chatId: string; content: string }) => {
        inboundMessages.push(message);
      },
      mediaRootDir: '/tmp',
    };

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            id: 42,
            username: 'nanobot',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await (channel as unknown as { handleMessage: (token: string, message: unknown) => Promise<void> }).handleMessage(
        'bot-token',
        {
          message_id: 1,
          chat: { id: 'group-1', type: 'group' },
          from: { id: 'user-1', username: 'alice' },
          text: 'hello everyone',
        },
      );
      expect(inboundMessages).toHaveLength(0);

      await (channel as unknown as { handleMessage: (token: string, message: unknown) => Promise<void> }).handleMessage(
        'bot-token',
        {
          message_id: 2,
          chat: { id: 'group-1', type: 'group' },
          from: { id: 'user-1', username: 'alice' },
          text: '@nanobot hello',
          entities: [{ type: 'mention', offset: 0, length: 8 }],
        },
      );
      expect(inboundMessages).toHaveLength(1);
      expect(inboundMessages[0]?.chatId).toBe('group-1');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('dingtalk falls back to voice recognition text when text payload is empty', async () => {
    const inboundMessages: Array<{ senderId: string; content: string }> = [];
    const channel = new DingTalkChannel({
      enabled: true,
      allowFrom: ['*'],
      clientId: 'demo-client',
      clientSecret: 'demo-secret',
    });

    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: { senderId: string; content: string }) => {
        inboundMessages.push(message);
      },
      mediaRootDir: '/tmp',
    };

    await (channel as unknown as { handleStreamMessage: (message: unknown) => Promise<void> }).handleStreamMessage({
      data: {
        senderStaffId: 'user-voice',
        extensions: {
          content: {
            recognition: 'voice transcript fallback',
          },
        },
      },
      headers: {
        messageId: 'msg-1',
      },
    });

    expect(inboundMessages).toHaveLength(1);
    expect(inboundMessages[0]).toMatchObject({
      channel: 'dingtalk',
      senderId: 'user-voice',
      chatId: 'user-voice',
      content: 'voice transcript fallback',
    });
  });
});
