import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';

import { describe, expect, test, vi } from 'vitest';

import {
  OpenAICodexFileTokenStorage,
  getOpenAICodexToken,
  resolveOpenAICodexTokenPath,
} from '../../src/providers/openai-codex-auth.js';

function createJwt(accountId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      'https://api.openai.com/auth': {
        chatgpt_account_id: accountId,
      },
    }),
  ).toString('base64url');
  return `${header}.${payload}.signature`;
}

describe('openai codex oauth compatibility', () => {
  test('imports legacy codex cli auth into oauth-cli-kit compatible path', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-codex-home-'));
    const legacyDir = path.join(homeDir, '.codex');
    await mkdir(legacyDir, { recursive: true });
    await writeFile(
      path.join(legacyDir, 'auth.json'),
      JSON.stringify({
        tokens: {
          access_token: 'legacy-access-token',
          refresh_token: 'legacy-refresh-token',
          account_id: 'acct_legacy',
        },
      }),
      'utf8',
    );

    const storage = new OpenAICodexFileTokenStorage({ homeDir });
    const token = await storage.load();

    expect(token).not.toBeNull();
    expect(token?.access).toBe('legacy-access-token');
    expect(token?.refresh).toBe('legacy-refresh-token');
    expect(token?.accountId).toBe('acct_legacy');

    const persisted = JSON.parse(await readFile(resolveOpenAICodexTokenPath({ homeDir }), 'utf8')) as {
      access: string;
      refresh: string;
      account_id: string;
    };
    expect(persisted.access).toBe('legacy-access-token');
    expect(persisted.refresh).toBe('legacy-refresh-token');
    expect(persisted.account_id).toBe('acct_legacy');
  });

  test('refreshes expiring oauth token and decodes account id from jwt payload', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-codex-home-'));
    const storage = new OpenAICodexFileTokenStorage({
      homeDir,
      importLegacyCodexCli: false,
    });
    await storage.save({
      access: 'stale-access-token',
      refresh: 'stale-refresh-token',
      expires: Date.now() - 1000,
      accountId: 'acct_old',
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          access_token: createJwt('acct_new'),
          refresh_token: 'fresh-refresh-token',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const token = await getOpenAICodexToken({
      storage,
      fetchImpl: fetchMock,
      minTtlSeconds: 60,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(token.accountId).toBe('acct_new');
    expect(token.refresh).toBe('fresh-refresh-token');

    const persisted = JSON.parse(await readFile(resolveOpenAICodexTokenPath({ homeDir }), 'utf8')) as {
      refresh: string;
      account_id: string;
    };
    expect(persisted.refresh).toBe('fresh-refresh-token');
    expect(persisted.account_id).toBe('acct_new');
  });
});
