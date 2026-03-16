import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { BaseChannelAdapter, registerChannelAdapter } from '../../src/channels/index.js';
import { runOnboard } from '../../src/onboard/service.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('onboard compatibility', () => {
  test('creates config and workspace templates under ~/.nanobot', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-home-'));
    tempDirs.push(homeDir);

    const result = await runOnboard({ homeDir });

    expect(result.skippedBecauseConfigExists).toBe(false);
    expect(result.configPath).toBe(path.join(homeDir, '.nanobot', 'config.json'));
    expect(result.workspacePath).toBe(path.join(homeDir, '.nanobot', 'workspace'));

    const configText = await readFile(result.configPath, 'utf8');
    const config = JSON.parse(configText) as {
      providers: { openrouter: { apiKey: string } };
      tools: { restrictToWorkspace: boolean };
    };

    expect(config.providers.openrouter.apiKey).toBe('');
    expect(config.tools.restrictToWorkspace).toBe(false);

    expect(result.createdWorkspaceFiles).toContain('AGENTS.md');
    expect(result.createdWorkspaceFiles).toContain('SOUL.md');
    expect(result.createdWorkspaceFiles).toContain('TOOLS.md');
    expect(result.createdWorkspaceFiles).toContain('USER.md');
    expect(result.createdWorkspaceFiles).toContain('HEARTBEAT.md');
    expect(result.createdWorkspaceFiles).toContain('memory/MEMORY.md');
    expect(result.createdWorkspaceFiles).toContain('memory/HISTORY.md');
  });

  test('does not overwrite existing config without --force', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-home-'));
    tempDirs.push(homeDir);

    await runOnboard({ homeDir });
    const second = await runOnboard({ homeDir });

    expect(second.skippedBecauseConfigExists).toBe(true);
    expect(second.createdConfig).toBe(false);
  });

  test('includes registered plugin default config in generated config', async () => {
    class OnboardPluginChannel extends BaseChannelAdapter<{
      enabled: boolean;
      allowFrom: string[];
      endpoint: string;
    }> {
      static defaultConfig(): Record<string, unknown> {
        return {
          enabled: false,
          allowFrom: [],
          endpoint: 'https://plugin.local',
        };
      }

      constructor(config: unknown) {
        const record = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {};
        super('plugin_onboard', {
          enabled: typeof record.enabled === 'boolean' ? record.enabled : false,
          allowFrom: Array.isArray(record.allowFrom) ? record.allowFrom.filter((item): item is string => typeof item === 'string') : [],
          endpoint: typeof record.endpoint === 'string' ? record.endpoint : 'https://plugin.local',
        });
      }
    }

    const unregister = registerChannelAdapter({
      name: 'plugin_onboard',
      displayName: 'Plugin Onboard',
      ctor: OnboardPluginChannel,
    });

    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-home-'));
    tempDirs.push(homeDir);

    try {
      const result = await runOnboard({ homeDir });
      const configText = await readFile(result.configPath, 'utf8');
      const config = JSON.parse(configText) as {
        channels: {
          plugin_onboard?: {
            endpoint?: string;
            enabled?: boolean;
          };
        };
      };

      expect(config.channels.plugin_onboard).toEqual({
        enabled: false,
        allowFrom: [],
        endpoint: 'https://plugin.local',
      });
    } finally {
      unregister();
    }
  });
});
