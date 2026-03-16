import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { registerPluginsCommand } from '../../src/cli/commands/plugins.js';
import { BaseChannelAdapter, registerChannelAdapter } from '../../src/channels/index.js';
import { getConfigPath, setConfigPath } from '../../src/config/loader.js';
import { runOnboard } from '../../src/onboard/service.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('plugins command compatibility', () => {
  test('plugins list prints built-in and registered plugin channels', async () => {
    class PluginEchoChannel extends BaseChannelAdapter<{
      enabled: boolean;
      allowFrom: string[];
    }> {
      constructor(config: unknown) {
        const record =
          config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {};
        super('plugin_echo', {
          enabled: typeof record.enabled === 'boolean' ? record.enabled : false,
          allowFrom: Array.isArray(record.allowFrom)
            ? record.allowFrom.filter((item): item is string => typeof item === 'string')
            : [],
        });
      }
    }

    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-home-'));
    tempDirs.push(homeDir);

    const onboarded = await runOnboard({ homeDir });
    const previousConfigPath = getConfigPath();
    const unregister = registerChannelAdapter({
      name: 'plugin_echo',
      displayName: 'Plugin Echo',
      ctor: PluginEchoChannel,
      defaultConfig: () => ({
        enabled: false,
        allowFrom: [],
      }),
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      setConfigPath(onboarded.configPath);

      const program = new Command();
      registerPluginsCommand(program);
      await program.parseAsync(['node', 'test', 'plugins', 'list']);

      const lines = consoleSpy.mock.calls.map((args) => args.join(' '));
      expect(lines).toContain('channel plugins');
      expect(lines.some((line) => line.includes('Telegram (telegram) | source=builtin'))).toBe(true);
      expect(lines.some((line) => line.includes('Plugin Echo (plugin_echo) | source=plugin | enabled=no'))).toBe(true);
    } finally {
      consoleSpy.mockRestore();
      unregister();
      setConfigPath(previousConfigPath);
    }
  });
});
