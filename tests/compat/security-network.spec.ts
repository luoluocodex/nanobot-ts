import { describe, expect, test } from 'vitest';

import { containsInternalUrl, validateResolvedUrl, validateUrlTarget } from '../../src/security/index.js';

describe('security network compatibility', () => {
  test('validateUrlTarget blocks non-http schemes and private addresses', async () => {
    const scheme = await validateUrlTarget('ftp://example.com');
    expect(scheme.ok).toBe(false);
    expect(scheme.error).toContain('Only http/https allowed');

    const privateTarget = await validateUrlTarget('https://127.0.0.1/path');
    expect(privateTarget.ok).toBe(false);
    expect(privateTarget.error).toContain('private/internal address');
  });

  test('validateResolvedUrl blocks private redirect targets', async () => {
    const result = await validateResolvedUrl('http://[::1]/secret');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('private address');
  });

  test('containsInternalUrl detects private URLs inside shell commands', async () => {
    await expect(containsInternalUrl('curl http://127.0.0.1:8080/api')).resolves.toBe(true);
    await expect(containsInternalUrl('echo https://example.com')).resolves.toBe(false);
  });
});
