import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { FeishuChannel } from '../../src/channels/index.js';
import type { FeishuChannelConfig } from '../../src/channels/types.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

function makeConfig(overrides: Partial<FeishuChannelConfig> = {}): FeishuChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    appId: 'app',
    appSecret: 'secret',
    encryptKey: '',
    verificationToken: '',
    reactEmoji: 'THUMBSUP',
    groupPolicy: 'mention',
    replyToMessage: false,
    ...overrides,
  };
}

describe('feishu send compat', () => {
  test('send uploads image media and sends image payload', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-feishu-send-'));
    tempDirs.push(homeDir);
    const filePath = path.join(homeDir, 'shot.png');
    await writeFile(filePath, Buffer.from('fake image'));

    const channel = new FeishuChannel(makeConfig());
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            code: 0,
            tenant_access_token: 'tenant-token',
            expire: 7200,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      })
      .mockImplementationOnce(async (input) => {
        expect(String(input)).toContain('/open-apis/im/v1/images');
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              image_key: 'img_key_1',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      })
      .mockImplementationOnce(async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { msg_type?: string; content?: string };
        expect(body.msg_type).toBe('image');
        expect(body.content).toBe(JSON.stringify({ image_key: 'img_key_1' }));
        return new Response(JSON.stringify({ code: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

    vi.stubGlobal('fetch', fetchMock);
    try {
      await channel.send({
        channel: 'feishu',
        chatId: 'oc_chat_1',
        content: '',
        media: [filePath],
        metadata: {},
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('send uses post format for markdown links', async () => {
    const channel = new FeishuChannel(makeConfig());
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            code: 0,
            tenant_access_token: 'tenant-token',
            expire: 7200,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      })
      .mockImplementationOnce(async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { msg_type?: string; content?: string };
        expect(body.msg_type).toBe('post');
        expect(body.content).toContain('"href":"https://example.com"');
        expect(body.content).toContain('"text":"docs"');
        return new Response(JSON.stringify({ code: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

    vi.stubGlobal('fetch', fetchMock);
    try {
      await channel.send({
        channel: 'feishu',
        chatId: 'oc_chat_2',
        content: 'Read [docs](https://example.com)',
        metadata: {},
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
