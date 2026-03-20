import { describe, expect, test } from 'vitest';

import { createDefaultConfig, parseConfig } from '../../src/config/schema.js';

describe('config compatibility', () => {
  test('default config contains upstream-compatible core fields', () => {
    const config = createDefaultConfig();

    expect(config.agents.defaults.workspace).toBe('~/.nanobot/workspace');
    expect(config.agents.defaults.model).toBe('anthropic/claude-opus-4-5');
    expect(config.agents.defaults.provider).toBe('auto');
    expect(config.agents.defaults.temperature).toBe(0.1);
    expect(config.agents.defaults.maxToolIterations).toBe(40);
    expect(config.agents.defaults.contextWindowTokens).toBe(65_536);
    expect(config.agents.defaults.memoryWindow).toBeUndefined();
    expect(config.agents.defaults.reasoningEffort).toBeNull();
    expect(config.tools.restrictToWorkspace).toBe(false);
    expect(config.tools.exec.pathAppend).toBe('');
    expect(config.tools.web.proxy).toBeNull();
    expect(config.tools.web.search.provider).toBe('brave');
    expect(config.tools.web.search.baseUrl).toBe('');
    expect(config.tools.mcpServers).toEqual({});
    expect(config.gateway.port).toBe(18790);
    expect(config.gateway.heartbeat.enabled).toBe(true);
    expect(config.gateway.heartbeat.intervalS).toBe(30 * 60);
    expect(config.providers.custom.apiKey).toBe('');
    expect(config.providers.azureOpenai.apiKey).toBe('');
    expect(config.providers.openrouter.apiKey).toBe('');
    expect(config.providers.volcengine.apiKey).toBe('');
    expect(config.providers.ollama.apiKey).toBe('');
    expect(config.providers.openaiCodex.apiKey).toBe('');
    expect(config.providers.gemini.location).toBe('us-central1');
    expect(config.channels.sendProgress).toBe(true);
    expect(config.channels.sendToolHints).toBe(false);
    expect(config.channels.feishu.reactEmoji).toBe('THUMBSUP');
    expect(config.channels.feishu.replyToMessage).toBe(false);
    expect(config.channels.slack.doneEmoji).toBe('white_check_mark');
    expect(config.channels.telegram.allowFrom).toEqual([]);
    expect(config.channels.telegram.replyToMessage).toBe(false);
    expect(config.channels.telegram.groupPolicy).toBe('mention');
    expect(config.channels.qq.msgFormat).toBe('plain');
    expect(config.channels.whatsapp.bridgeToken).toBe('');
    expect(config.channels.wecom.botId).toBe('');
    expect(config.channels.wecom.secret).toBe('');
    expect(config.channels.wecom.welcomeMessage).toBe('');
    expect(config.channels.matrix.homeserver).toBe('https://matrix.org');
    expect(config.channels.matrix.e2eeEnabled).toBe(true);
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
