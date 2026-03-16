import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { getCronDir, getDataDir, getMediaDir } from '../../src/config/paths.js';
import { applyEnvOverrides, getConfigPath, loadConfig, migrateLegacyConfig } from '../../src/config/loader.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('config loader compatibility', () => {
  test('migrates tools.exec.restrictToWorkspace to tools.restrictToWorkspace', () => {
    const migrated = migrateLegacyConfig({
      tools: {
        exec: {
          timeout: 120,
          restrictToWorkspace: true,
        },
      },
    });

    expect(migrated.migrated).toBe(true);
    const value = migrated.value as {
      tools: {
        restrictToWorkspace: boolean;
        exec: { timeout: number; restrictToWorkspace?: boolean };
      };
    };
    expect(value.tools.restrictToWorkspace).toBe(true);
    expect(value.tools.exec.timeout).toBe(120);
    expect(value.tools.exec.restrictToWorkspace).toBeUndefined();
  });

  test('falls back to default config when file is invalid json', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-config-home-'));
    tempDirs.push(homeDir);

    const configPath = path.join(homeDir, '.nanobot', 'config.json');
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, '{ invalid json', 'utf8');

    const loaded = await loadConfig(undefined, { homeDir });
    expect(loaded.exists).toBe(true);
    expect(loaded.fallbackToDefault).toBe(true);
    expect(loaded.config.agents.defaults.workspace).toBe('~/.nanobot/workspace');
  });

  test('marks migration when loading legacy field from file', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-config-home-'));
    tempDirs.push(homeDir);

    const configDir = path.join(homeDir, '.nanobot');
    await mkdir(configDir, { recursive: true });
    const configPath = path.join(configDir, 'config.json');
    await writeFile(
      configPath,
      JSON.stringify({ tools: { exec: { timeout: 30, restrictToWorkspace: true } } }, null, 2),
      'utf8',
    );

    const loaded = await loadConfig(undefined, { homeDir });
    expect(loaded.migrated).toBe(true);
    expect(loaded.config.tools.restrictToWorkspace).toBe(true);
  });

  test('migrates legacy web search provider fields into nested search config', () => {
    const migrated = migrateLegacyConfig({
      tools: {
        web: {
          tavilyApiKey: 'tv-key',
          searxngBaseUrl: 'https://searx.example',
        },
      },
    });

    expect(migrated.migrated).toBe(true);
    const value = migrated.value as {
      tools: {
        web: {
          search: {
            provider: string;
            apiKey: string;
            baseUrl: string;
          };
          tavilyApiKey?: string;
          searxngBaseUrl?: string;
        };
      };
    };
    expect(value.tools.web.search.provider).toBe('tavily');
    expect(value.tools.web.search.apiKey).toBe('tv-key');
    expect(value.tools.web.search.baseUrl).toBe('https://searx.example');
    expect(value.tools.web.tavilyApiKey).toBeUndefined();
    expect(value.tools.web.searxngBaseUrl).toBeUndefined();
  });

  test('keeps deprecated memoryWindow while defaulting contextWindowTokens', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-config-home-'));
    tempDirs.push(homeDir);

    const configDir = path.join(homeDir, '.nanobot');
    await mkdir(configDir, { recursive: true });
    const configPath = path.join(configDir, 'config.json');
    await writeFile(
      configPath,
      JSON.stringify({ agents: { defaults: { memoryWindow: 120 } } }, null, 2),
      'utf8',
    );

    const loaded = await loadConfig(undefined, { homeDir });
    expect(loaded.config.agents.defaults.memoryWindow).toBe(120);
    expect(loaded.config.agents.defaults.contextWindowTokens).toBe(65_536);
  });

  test('applies NANOBOT__ environment overrides with nested paths', async () => {
    const overridden = applyEnvOverrides(
      { agents: { defaults: { model: 'base-model' } }, tools: { restrictToWorkspace: false } },
      {
        NANOBOT__AGENTS__DEFAULTS__MODEL: 'override-model',
        NANOBOT__TOOLS__RESTRICT_TO_WORKSPACE: 'true',
      },
    );

    const value = overridden.value as {
      agents: { defaults: { model: string } };
      tools: { restrictToWorkspace: boolean };
    };
    expect(overridden.count).toBe(2);
    expect(value.agents.defaults.model).toBe('override-model');
    expect(value.tools.restrictToWorkspace).toBe(true);
  });

  test('tracks active config path for instance-level runtime directories', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-config-home-'));
    tempDirs.push(homeDir);

    const configPath = path.join(homeDir, 'instances', 'demo-a', 'config.json');
    const loaded = await loadConfig(configPath, { homeDir });

    expect(loaded.configPath).toBe(configPath);
    expect(getConfigPath()).toBe(configPath);
    expect(getDataDir()).toBe(path.join(homeDir, 'instances', 'demo-a'));
    expect(getCronDir()).toBe(path.join(homeDir, 'instances', 'demo-a', 'cron'));
    expect(getMediaDir('telegram')).toBe(path.join(homeDir, 'instances', 'demo-a', 'media', 'telegram'));
  });
});
