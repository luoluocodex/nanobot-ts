import { describe, expect, test } from 'vitest';

import { ChannelManager } from '../../src/channels/index.js';
import { createDefaultConfig } from '../../src/config/schema.js';

describe('channels integration (phase4)', () => {
  test('all four channels can receive inbound and dispatch outbound', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.discord.enabled = true;
    config.channels.feishu.enabled = true;
    config.channels.whatsapp.enabled = true;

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

    expect(calls).toHaveLength(4);
    expect(calls[0]?.sessionKey).toBe('telegram:c1');
    expect(calls[1]?.sessionKey).toBe('discord:c2');
    expect(calls[2]?.sessionKey).toBe('feishu:c3');
    expect(calls[3]?.sessionKey).toBe('whatsapp:c4');

    expect(manager.getSentMessages('telegram')[0]?.content).toBe('echo:hi tg');
    expect(manager.getSentMessages('discord')[0]?.content).toBe('echo:hi dc');
    expect(manager.getSentMessages('feishu')[0]?.content).toBe('echo:hi fs');
    expect(manager.getSentMessages('whatsapp')[0]?.content).toBe('echo:hi wa');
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

  test('session isolation keeps separate session keys per chat/channel', async () => {
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.discord.enabled = true;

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
});
