import { describe, expect, test } from 'vitest';

import { ChannelManager, BaseChannelAdapter, discoverAll, getChannelRegistryEntries, registerChannelAdapter } from '../../src/channels/index.js';
import { createDefaultConfig } from '../../src/config/schema.js';

class PluginEchoChannel extends BaseChannelAdapter<{
  enabled: boolean;
  allowFrom: string[];
  greeting: string;
}> {
  static defaultConfig(): Record<string, unknown> {
    return {
      enabled: false,
      allowFrom: [],
      greeting: 'hello from plugin',
    };
  }

  constructor(config: unknown) {
    const record = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {};
    super('plugin_echo', {
      enabled: typeof record.enabled === 'boolean' ? record.enabled : false,
      allowFrom: Array.isArray(record.allowFrom) ? record.allowFrom.filter((item): item is string => typeof item === 'string') : [],
      greeting: typeof record.greeting === 'string' ? record.greeting : 'hello from plugin',
    });
  }
}

describe('channel registry compatibility', () => {
  test('registerChannelAdapter exposes plugin via discoverAll and manager routing', async () => {
    const unregister = registerChannelAdapter({
      name: 'plugin_echo',
      displayName: 'Plugin Echo',
      ctor: PluginEchoChannel,
    });

    try {
      expect(discoverAll().plugin_echo).toBe(PluginEchoChannel);
      expect(getChannelRegistryEntries().find((entry) => entry.name === 'plugin_echo')).toMatchObject({
        displayName: 'Plugin Echo',
        source: 'plugin',
      });

      const config = createDefaultConfig();
      (config.channels as Record<string, unknown>).plugin_echo = {
        enabled: true,
        allowFrom: ['*'],
        greeting: 'hello from plugin',
      };

      const manager = new ChannelManager({
        config,
        agentProcessor: {
          async processDirect(input: string, sessionKey: string) {
            return { content: `plugin:${sessionKey}:${input}` };
          },
        },
      });

      const accepted = await manager.handleInbound('plugin_echo', {
        senderId: 'user-1',
        chatId: 'chat-1',
        content: 'ping',
      });

      expect(accepted).toEqual({ accepted: true });
      expect(manager.getSentMessages('plugin_echo')[0]?.content).toBe('plugin:plugin_echo:chat-1:ping');
    } finally {
      unregister();
    }
  });
});
