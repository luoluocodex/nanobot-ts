import { describe, expect, test } from 'vitest';

import { createDefaultConfig, parseConfig } from '../../src/config/schema.js';

describe('config compatibility', () => {
  test('default config contains upstream-compatible core fields', () => {
    const config = createDefaultConfig();

    expect(config.agents.defaults.workspace).toBe('~/.nanobot/workspace');
    expect(config.agents.defaults.model).toBe('anthropic/claude-opus-4-5');
    expect(config.tools.restrictToWorkspace).toBe(false);
    expect(config.gateway.port).toBe(18790);
    expect(config.providers.openrouter.apiKey).toBe('');
    expect(config.providers.volcengine.apiKey).toBe('');
    expect(config.providers.doubao.apiKey).toBe('');
    expect(config.providers.gemini.location).toBe('us-central1');
    expect(config.channels.telegram.allowFrom).toEqual([]);
  });

  test('parser keeps unknown fields for forward compatibility', () => {
    const config = parseConfig({
      providers: {
        openrouter: {
          apiKey: 'test-key',
          customFlag: true,
        },
      },
      customRootField: 'preserve-me',
    });

    expect(config.providers.openrouter.apiKey).toBe('test-key');
    expect((config.providers.openrouter as Record<string, unknown>).customFlag).toBe(true);
    expect((config as Record<string, unknown>).customRootField).toBe('preserve-me');
  });
});
