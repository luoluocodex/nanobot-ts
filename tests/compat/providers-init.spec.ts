import { afterEach, describe, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.resetModules();
  vi.unmock('../../src/providers/litellm-provider.js');
});

describe('providers package entry', () => {
  test('package entry stays lightweight and does not eagerly import LiteLLMProvider', async () => {
    let loaded = false;

    vi.doMock('../../src/providers/litellm-provider.js', () => {
      loaded = true;
      return {
        LiteLLMProvider: class LiteLLMProvider {},
      };
    });

    const providers = await import('../../src/providers/index.js');

    expect(loaded).toBe(false);
    expect(typeof providers.ProviderRegistry).toBe('function');
    expect('LiteLLMProvider' in providers).toBe(false);
  });

  test('direct module import for LiteLLMProvider still works', async () => {
    const providers = await import('../../src/providers/litellm-provider.js');
    expect(typeof providers.LiteLLMProvider).toBe('function');
  });
});
