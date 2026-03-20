import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, test } from 'vitest';

import type { OutboundMessage } from '../../src/bus/index.js';
import {
  DownloadError,
  MATRIX_HTML_CLEANER,
  MATRIX_HTML_FORMAT,
  MATRIX_MEDIA_EVENT_FILTER,
  MatrixChannel,
  type MatrixClientFactoryOptions,
  type MatrixClientLike,
  type MatrixDownloadRequest,
  type MatrixRoomLike,
  type MatrixRoomSendRequest,
  type MatrixTypingRequest,
  type MatrixUploadRequest,
  MemoryDownloadResponse,
  TYPING_NOTICE_TIMEOUT_MS,
} from '../../src/channels/matrix.js';
import type { MatrixChannelConfig } from '../../src/channels/types.js';

class FakeMatrixClient implements MatrixClientLike {
  userId: string | null = null;
  accessToken: string | null = null;
  deviceId: string | null = null;
  rooms: Record<string, MatrixRoomLike> = {};
  readonly eventCallbacks: Array<{ callback: (...args: unknown[]) => Promise<void> | void; eventType: unknown }> = [];
  readonly responseCallbacks: Array<{ callback: (...args: unknown[]) => Promise<void> | void; responseType: unknown }> = [];
  readonly joinCalls: string[] = [];
  readonly roomSendCalls: MatrixRoomSendRequest[] = [];
  readonly typingCalls: MatrixTypingRequest[] = [];
  readonly downloadCalls: MatrixDownloadRequest[] = [];
  readonly uploadCalls: MatrixUploadRequest[] = [];
  downloadResponse: unknown = new MemoryDownloadResponse({
    body: Buffer.from('media'),
    contentType: 'application/octet-stream',
  });
  uploadResponse: unknown = { content_uri: 'mxc://example.org/uploaded' };
  contentRepositoryConfigResponse: unknown = { upload_size: null };
  loadStoreCalled = false;
  stopSyncForeverCalled = false;
  closeCalled = false;
  raiseOnSend = false;
  raiseOnTyping = false;
  raiseOnUpload = false;

  addEventCallback(callback: (...args: unknown[]) => Promise<void> | void, eventType: unknown): void {
    this.eventCallbacks.push({ callback, eventType });
  }

  addResponseCallback(callback: (...args: unknown[]) => Promise<void> | void, responseType: unknown): void {
    this.responseCallbacks.push({ callback, responseType });
  }

  loadStore(): void {
    this.loadStoreCalled = true;
  }

  stopSyncForever(): void {
    this.stopSyncForeverCalled = true;
  }

  async join(roomId: string): Promise<void> {
    this.joinCalls.push(roomId);
  }

  async roomSend(request: MatrixRoomSendRequest): Promise<void> {
    this.roomSendCalls.push(request);
    if (this.raiseOnSend) {
      throw new Error('send failed');
    }
  }

  async roomTyping(request: MatrixTypingRequest): Promise<void> {
    this.typingCalls.push(request);
    if (this.raiseOnTyping) {
      throw new Error('typing failed');
    }
  }

  async download(request: MatrixDownloadRequest): Promise<unknown> {
    this.downloadCalls.push(request);
    return this.downloadResponse;
  }

  async upload(request: MatrixUploadRequest): Promise<unknown> {
    if (this.raiseOnUpload) {
      throw new Error('upload failed');
    }
    this.uploadCalls.push(request);
    return this.uploadResponse;
  }

  async contentRepositoryConfig(): Promise<unknown> {
    return this.contentRepositoryConfigResponse;
  }

  async close(): Promise<void> {
    this.closeCalled = true;
  }

  async syncForever(): Promise<void> {
    return;
  }
}

function makeConfig(overrides: Partial<MatrixChannelConfig> = {}): MatrixChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    homeserver: 'https://matrix.org',
    accessToken: 'token',
    userId: '@bot:matrix.org',
    deviceId: 'DEVICE',
    e2eeEnabled: true,
    syncStopGraceSeconds: 0,
    maxMediaBytes: 20 * 1024 * 1024,
    groupPolicy: 'open',
    groupAllowFrom: [],
    allowRoomMentions: false,
    ...overrides,
  };
}

function outbound(overrides: Partial<OutboundMessage> = {}): OutboundMessage {
  return {
    channel: 'matrix',
    chatId: '!room:matrix.org',
    content: 'Hi',
    metadata: {},
    ...overrides,
  };
}

function room(overrides: Partial<MatrixRoomLike> = {}): MatrixRoomLike {
  return {
    roomId: '!room:matrix.org',
    displayName: 'Test room',
    memberCount: 3,
    ...overrides,
  };
}

describe('matrix channel compat', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'nanobot-matrix-'));
  });

  test('start initializes injected client and registers callbacks', async () => {
    const client = new FakeMatrixClient();
    const calls: MatrixClientFactoryOptions[] = [];
    const channel = new MatrixChannel(makeConfig({ deviceId: '' }), {
      dataDir: tempRoot,
      mediaDir: path.join(tempRoot, 'media'),
      clientFactory(options) {
        calls.push(options);
        return client;
      },
    });

    await channel.start();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.config.encryptionEnabled).toBe(true);
    expect(client.loadStoreCalled).toBe(false);
    expect(client.eventCallbacks).toHaveLength(3);
    expect(client.eventCallbacks[1]?.eventType).toBe(MATRIX_MEDIA_EVENT_FILTER);
    expect(client.responseCallbacks).toHaveLength(3);

    await channel.stop();
    expect(client.stopSyncForeverCalled).toBe(true);
    expect(client.closeCalled).toBe(true);
  });

  test('room invite respects allow list', async () => {
    const client = new FakeMatrixClient();
    const denied = new MatrixChannel(makeConfig({ allowFrom: [] }), { mediaDir: tempRoot });
    denied.client = client;
    await denied.onRoomInvite(room(), { sender: '@alice:matrix.org' });
    expect(client.joinCalls).toEqual([]);

    const allowed = new MatrixChannel(makeConfig({ allowFrom: ['@alice:matrix.org'] }), { mediaDir: tempRoot });
    allowed.client = client;
    await allowed.onRoomInvite(room(), { sender: '@alice:matrix.org' });
    expect(client.joinCalls).toEqual(['!room:matrix.org']);
  });

  test('onMessage sets typing for allowed sender', async () => {
    const client = new FakeMatrixClient();
    const channel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    channel.client = client;
    await channel.start();

    const handled: unknown[] = [];
    (channel as unknown as { handleMessage: (message: unknown) => Promise<void> }).handleMessage = async (message) => {
      handled.push(message);
    };

    await channel.onMessage(room(), {
      sender: '@alice:matrix.org',
      body: 'Hello',
      source: {},
    });

    expect(handled).toHaveLength(1);
    expect(client.typingCalls).toContainEqual({
      roomId: '!room:matrix.org',
      typingState: true,
      timeout: TYPING_NOTICE_TIMEOUT_MS,
    });

    await channel.stop();
  });

  test('mention policy requires bot mention in group rooms but allows direct rooms', async () => {
    const client = new FakeMatrixClient();
    const channel = new MatrixChannel(makeConfig({ groupPolicy: 'mention' }), { mediaDir: tempRoot });
    channel.client = client;
    await channel.start();

    const handled: unknown[] = [];
    (channel as unknown as { handleMessage: (message: unknown) => Promise<void> }).handleMessage = async (message) => {
      handled.push(message);
    };

    await channel.onMessage(room(), {
      sender: '@alice:matrix.org',
      body: 'Hello',
      source: { content: {} },
    });
    expect(handled).toHaveLength(0);

    await channel.onMessage(room({ memberCount: 2, roomId: '!dm:matrix.org' }), {
      sender: '@alice:matrix.org',
      body: 'Hi DM',
      source: { content: {} },
    });
    expect(handled).toHaveLength(1);

    await channel.onMessage(room(), {
      sender: '@alice:matrix.org',
      body: 'Hello bot',
      source: { content: { 'm.mentions': { user_ids: ['@bot:matrix.org'] } } },
    });
    expect(handled).toHaveLength(2);

    await channel.stop();
  });

  test('allowlist policy and room mention opt-in are enforced', async () => {
    const client = new FakeMatrixClient();
    const allowlist = new MatrixChannel(
      makeConfig({ groupPolicy: 'allowlist', groupAllowFrom: ['!allowed:matrix.org'] }),
      { mediaDir: tempRoot },
    );
    allowlist.client = client;
    await allowlist.start();

    const handled: unknown[] = [];
    (allowlist as unknown as { handleMessage: (message: unknown) => Promise<void> }).handleMessage = async (message) => {
      handled.push(message);
    };

    await allowlist.onMessage(room({ roomId: '!denied:matrix.org' }), {
      sender: '@alice:matrix.org',
      body: 'Denied',
      source: { content: {} },
    });
    await allowlist.onMessage(room({ roomId: '!allowed:matrix.org' }), {
      sender: '@alice:matrix.org',
      body: 'Allowed',
      source: { content: {} },
    });
    expect(handled).toHaveLength(1);

    const mentionOnly = new MatrixChannel(makeConfig({ groupPolicy: 'mention' }), { mediaDir: tempRoot });
    mentionOnly.client = client;
    await mentionOnly.start();
    (mentionOnly as unknown as { handleMessage: (message: unknown) => Promise<void> }).handleMessage = async (message) => {
      handled.push(message);
    };

    await mentionOnly.onMessage(room(), {
      sender: '@alice:matrix.org',
      body: 'Hello all',
      source: { content: { 'm.mentions': { room: true } } },
    });
    expect(handled).toHaveLength(1);

    const roomMentionAllowed = new MatrixChannel(
      makeConfig({ groupPolicy: 'mention', allowRoomMentions: true }),
      { mediaDir: tempRoot },
    );
    roomMentionAllowed.client = client;
    await roomMentionAllowed.start();
    (roomMentionAllowed as unknown as { handleMessage: (message: unknown) => Promise<void> }).handleMessage = async (message) => {
      handled.push(message);
    };

    await roomMentionAllowed.onMessage(room(), {
      sender: '@alice:matrix.org',
      body: 'Hello all',
      source: { content: { 'm.mentions': { room: true } } },
    });
    expect(handled).toHaveLength(2);

    await allowlist.stop();
    await mentionOnly.stop();
    await roomMentionAllowed.stop();
  });

  test('thread metadata is preserved for threaded messages', async () => {
    const client = new FakeMatrixClient();
    const channel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    channel.client = client;
    await channel.start();

    const handled: Array<Record<string, unknown>> = [];
    (channel as unknown as { handleMessage: (message: Record<string, unknown>) => Promise<void> }).handleMessage = async (
      message,
    ) => {
      handled.push(message);
    };

    await channel.onMessage(room(), {
      sender: '@alice:matrix.org',
      body: 'Thread reply',
      eventId: '$reply1',
      source: {
        content: {
          'm.relates_to': {
            rel_type: 'm.thread',
            event_id: '$root1',
          },
        },
      },
    });

    expect(handled[0]?.metadata).toMatchObject({
      thread_root_event_id: '$root1',
      thread_reply_to_event_id: '$reply1',
      event_id: '$reply1',
    });

    await channel.stop();
  });

  test('onMediaMessage downloads attachment and stores metadata', async () => {
    const client = new FakeMatrixClient();
    client.downloadResponse = new MemoryDownloadResponse({
      body: Buffer.from('image-bytes'),
      contentType: 'image/png',
    });
    const channel = new MatrixChannel(makeConfig(), { mediaDir: path.join(tempRoot, 'matrix-media') });
    channel.client = client;
    await channel.start();

    const handled: Array<Record<string, unknown>> = [];
    (channel as unknown as { handleMessage: (message: Record<string, unknown>) => Promise<void> }).handleMessage = async (
      message,
    ) => {
      handled.push(message);
    };

    await channel.onMediaMessage(room({ memberCount: 2 }), {
      sender: '@alice:matrix.org',
      body: 'photo.png',
      eventId: '$event1',
      url: 'mxc://example.org/mediaid',
      source: {
        content: {
          msgtype: 'm.image',
          info: {
            mimetype: 'image/png',
            size: 11,
          },
        },
      },
    });

    expect(client.downloadCalls).toEqual([{ mxc: 'mxc://example.org/mediaid' }]);
    expect(Array.isArray(handled[0]?.media)).toBe(true);
    const mediaPath = String((handled[0]?.media as string[])[0]);
    expect(path.basename(mediaPath)).toContain('photo');
    expect(String(handled[0]?.content)).toContain('[attachment: ');
    expect(handled[0]?.metadata).toMatchObject({
      attachments: [
        expect.objectContaining({
          type: 'image',
          mxc_url: 'mxc://example.org/mediaid',
          path: mediaPath,
        }),
      ],
    });

    await channel.stop();
  });

  test('onMediaMessage respects size limits and handles failures', async () => {
    const tooLargeClient = new FakeMatrixClient();
    tooLargeClient.contentRepositoryConfigResponse = { upload_size: 3 };
    const tooLargeChannel = new MatrixChannel(makeConfig({ maxMediaBytes: 10 }), { mediaDir: tempRoot });
    tooLargeChannel.client = tooLargeClient;
    await tooLargeChannel.start();

    const handledTooLarge: Array<Record<string, unknown>> = [];
    (tooLargeChannel as unknown as { handleMessage: (message: Record<string, unknown>) => Promise<void> }).handleMessage = async (
      message,
    ) => {
      handledTooLarge.push(message);
    };

    await tooLargeChannel.onMediaMessage(room({ memberCount: 2 }), {
      sender: '@alice:matrix.org',
      body: 'large.bin',
      eventId: '$event2',
      url: 'mxc://example.org/large',
      source: { content: { msgtype: 'm.file', info: { size: 5 } } },
    });
    expect(tooLargeClient.downloadCalls).toHaveLength(0);
    expect(String(handledTooLarge[0]?.content)).toContain('[attachment: large.bin - too large]');
    expect(handledTooLarge[0]?.metadata).toMatchObject({ attachments: [] });

    const failedClient = new FakeMatrixClient();
    failedClient.downloadResponse = new DownloadError('download failed');
    const failedChannel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    failedChannel.client = failedClient;
    await failedChannel.start();

    const handledFailed: Array<Record<string, unknown>> = [];
    (failedChannel as unknown as { handleMessage: (message: Record<string, unknown>) => Promise<void> }).handleMessage = async (
      message,
    ) => {
      handledFailed.push(message);
    };

    await failedChannel.onMediaMessage(room({ memberCount: 2 }), {
      sender: '@alice:matrix.org',
      body: 'photo.png',
      eventId: '$event3',
      url: 'mxc://example.org/mediaid',
      source: { content: { msgtype: 'm.image' } },
    });
    expect(String(handledFailed[0]?.content)).toContain('[attachment: photo.png - download failed]');

    await tooLargeChannel.stop();
    await failedChannel.stop();
  });

  test('onMediaMessage decrypts encrypted attachments and handles decrypt failure', async () => {
    const channel = new MatrixChannel(makeConfig(), {
      mediaDir: tempRoot,
      decryptAttachment: () => Buffer.from('plain'),
    });
    const client = new FakeMatrixClient();
    client.downloadResponse = new MemoryDownloadResponse({ body: Buffer.from('cipher') });
    channel.client = client;
    await channel.start();

    const handled: Array<Record<string, unknown>> = [];
    (channel as unknown as { handleMessage: (message: Record<string, unknown>) => Promise<void> }).handleMessage = async (
      message,
    ) => {
      handled.push(message);
    };

    await channel.onMediaMessage(room({ memberCount: 2 }), {
      sender: '@alice:matrix.org',
      body: 'secret.txt',
      eventId: '$event4',
      url: 'mxc://example.org/encrypted',
      key: { k: 'key' },
      hashes: { sha256: 'hash' },
      iv: 'iv',
      source: { content: { msgtype: 'm.file', info: { size: 6 } } },
    });
    expect(handled[0]?.metadata).toMatchObject({
      attachments: [expect.objectContaining({ encrypted: true, size_bytes: 5 })],
    });

    const broken = new MatrixChannel(makeConfig(), {
      mediaDir: tempRoot,
      decryptAttachment: () => {
        throw new Error('boom');
      },
    });
    broken.client = client;
    await broken.start();

    const failed: Array<Record<string, unknown>> = [];
    (broken as unknown as { handleMessage: (message: Record<string, unknown>) => Promise<void> }).handleMessage = async (
      message,
    ) => {
      failed.push(message);
    };

    await broken.onMediaMessage(room({ memberCount: 2 }), {
      sender: '@alice:matrix.org',
      body: 'secret.txt',
      eventId: '$event5',
      url: 'mxc://example.org/encrypted',
      key: { k: 'key' },
      hashes: { sha256: 'hash' },
      iv: 'iv',
      source: { content: { msgtype: 'm.file' } },
    });
    expect(String(failed[0]?.content)).toContain('[attachment: secret.txt - download failed]');

    await channel.stop();
    await broken.stop();
  });

  test('send clears typing after normal text send', async () => {
    const client = new FakeMatrixClient();
    const channel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    channel.client = client;

    await channel.send(outbound());

    expect(client.roomSendCalls).toHaveLength(1);
    expect(client.roomSendCalls[0]).toMatchObject({
      roomId: '!room:matrix.org',
      messageType: 'm.room.message',
      ignoreUnverifiedDevices: true,
      content: {
        msgtype: 'm.text',
        body: 'Hi',
        'm.mentions': {},
      },
    });
    expect(client.typingCalls.at(-1)).toEqual({
      roomId: '!room:matrix.org',
      typingState: false,
      timeout: TYPING_NOTICE_TIMEOUT_MS,
    });
  });

  test('send uploads media, preserves thread metadata, and supports encrypted rooms', async () => {
    const filePath = path.join(tempRoot, 'test.txt');
    await writeFile(filePath, 'hello', 'utf8');

    const client = new FakeMatrixClient();
    client.rooms['!encrypted:matrix.org'] = { roomId: '!encrypted:matrix.org', encrypted: true };
    client.uploadResponse = [
      { content_uri: 'mxc://example.org/uploaded' },
      {
        v: 'v2',
        iv: 'iv',
        hashes: { sha256: 'hash' },
        key: { alg: 'A256CTR', k: 'key' },
      },
    ];
    const channel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    channel.client = client;

    await channel.send(
      outbound({
        chatId: '!encrypted:matrix.org',
        content: 'Please review.',
        media: [filePath],
        metadata: {
          thread_root_event_id: '$root1',
          thread_reply_to_event_id: '$reply1',
        },
      }),
    );

    expect(client.uploadCalls).toHaveLength(1);
    expect(client.uploadCalls[0]?.filename).toBe('test.txt');
    expect(client.uploadCalls[0]?.filesize).toBe(5);
    expect(client.uploadCalls[0]?.encrypt).toBe(true);
    expect(client.roomSendCalls).toHaveLength(2);
    expect(client.roomSendCalls[0]?.content).toMatchObject({
      msgtype: 'm.file',
      file: expect.objectContaining({ url: 'mxc://example.org/uploaded' }),
      'm.relates_to': {
        rel_type: 'm.thread',
        event_id: '$root1',
        'm.in_reply_to': { event_id: '$reply1' },
        is_falling_back: true,
      },
    });
    expect(client.roomSendCalls[1]?.content).toMatchObject({
      body: 'Please review.',
      'm.relates_to': {
        rel_type: 'm.thread',
        event_id: '$root1',
        'm.in_reply_to': { event_id: '$reply1' },
        is_falling_back: true,
      },
    });
  });

  test('send reports upload failures and enforces workspace or size limits', async () => {
    const filePath = path.join(tempRoot, 'broken.txt');
    await writeFile(filePath, 'hello', 'utf8');

    const uploadErrorClient = new FakeMatrixClient();
    uploadErrorClient.raiseOnUpload = true;
    const uploadErrorChannel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    uploadErrorChannel.client = uploadErrorClient;
    await uploadErrorChannel.send(outbound({ content: 'Please review.', media: [filePath] }));
    expect(uploadErrorClient.roomSendCalls[0]?.content).toMatchObject({
      body: 'Please review.\n[attachment: broken.txt - upload failed]',
    });

    const restricted = new MatrixChannel(makeConfig(), {
      mediaDir: tempRoot,
      restrictToWorkspace: true,
      workspace: path.join(tempRoot, 'workspace'),
    });
    restricted.client = new FakeMatrixClient();
    await restricted.send(outbound({ content: '', media: [filePath] }));
    expect((restricted.client as FakeMatrixClient).roomSendCalls[0]?.content).toMatchObject({
      body: '[attachment: broken.txt - upload failed]',
    });

    const zeroLimitClient = new FakeMatrixClient();
    const zeroLimitChannel = new MatrixChannel(makeConfig({ maxMediaBytes: 0 }), { mediaDir: tempRoot });
    zeroLimitChannel.client = zeroLimitClient;
    await zeroLimitChannel.send(outbound({ content: '', media: [filePath] }));
    expect(zeroLimitClient.roomSendCalls[0]?.content).toMatchObject({
      body: '[attachment: broken.txt - too large]',
    });
  });

  test('send respects server upload limit and omits ignore_unverified_devices when e2ee is off', async () => {
    const filePath = path.join(tempRoot, 'tiny.txt');
    await writeFile(filePath, 'hello', 'utf8');

    const limitedClient = new FakeMatrixClient();
    limitedClient.contentRepositoryConfigResponse = { upload_size: 3 };
    const limitedChannel = new MatrixChannel(makeConfig({ maxMediaBytes: 10 }), { mediaDir: tempRoot });
    limitedChannel.client = limitedClient;
    await limitedChannel.send(outbound({ content: '', media: [filePath] }));
    expect(limitedClient.roomSendCalls[0]?.content).toMatchObject({
      body: '[attachment: tiny.txt - too large]',
    });

    const plainClient = new FakeMatrixClient();
    const plainChannel = new MatrixChannel(makeConfig({ e2eeEnabled: false }), { mediaDir: tempRoot });
    plainChannel.client = plainClient;
    await plainChannel.send(outbound());
    expect(plainClient.roomSendCalls[0]?.ignoreUnverifiedDevices).toBeUndefined();
  });

  test('send keeps typing alive for progress and clears it on failure', async () => {
    const client = new FakeMatrixClient();
    const channel = new MatrixChannel(makeConfig(), {
      mediaDir: tempRoot,
      typingKeepaliveIntervalMs: 10,
    });
    channel.client = client;
    await channel.start();

    await (channel as unknown as { startTypingKeepalive: (roomId: string) => Promise<void> }).startTypingKeepalive(
      '!room:matrix.org',
    );
    expect((channel as unknown as { typingTasks: Map<string, unknown> }).typingTasks.has('!room:matrix.org')).toBe(true);

    await channel.send(
      outbound({
        content: 'working...',
        metadata: { _progress: true, _progress_kind: 'reasoning' },
      }),
    );
    expect((channel as unknown as { typingTasks: Map<string, unknown> }).typingTasks.has('!room:matrix.org')).toBe(true);
    expect(client.typingCalls.at(-1)).toEqual({
      roomId: '!room:matrix.org',
      typingState: true,
      timeout: TYPING_NOTICE_TIMEOUT_MS,
    });

    client.raiseOnSend = true;
    await expect(channel.send(outbound())).rejects.toThrow('send failed');
    expect(client.typingCalls.at(-1)).toEqual({
      roomId: '!room:matrix.org',
      typingState: false,
      timeout: TYPING_NOTICE_TIMEOUT_MS,
    });

    await channel.stop();
  });

  test('send renders markdown to formatted body and sanitizes links and images', async () => {
    const client = new FakeMatrixClient();
    const channel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    channel.client = client;

    const markdownText = '# Headline\n\n- [x] done\n\n| A | B |\n| - | - |\n| 1 | 2 |';
    await channel.send(outbound({ content: markdownText }));

    const firstContent = client.roomSendCalls[0]?.content as Record<string, unknown>;
    expect(firstContent.format).toBe(MATRIX_HTML_FORMAT);
    expect(String(firstContent.formatted_body)).toContain('<h1>Headline</h1>');
    expect(String(firstContent.formatted_body)).toContain('<table>');
    expect(String(firstContent.formatted_body)).toContain('<li>[x] done</li>');

    await channel.send(outbound({ content: 'Visit https://example.com and x^2^ plus H~2~O.' }));
    const urlContent = client.roomSendCalls[1]?.content as Record<string, unknown>;
    expect(String(urlContent.formatted_body)).toContain('<a href="https://example.com" rel="noopener noreferrer">');
    expect(String(urlContent.formatted_body)).toContain('<sup>2</sup>');
    expect(String(urlContent.formatted_body)).toContain('<sub>2</sub>');

    await channel.send(outbound({ content: '[click](javascript:alert(1))' }));
    const badLinkContent = String((client.roomSendCalls[2]?.content as Record<string, unknown>).formatted_body);
    expect(badLinkContent).toContain('<a');
    expect(badLinkContent).not.toContain('javascript:');
    expect(badLinkContent).not.toContain('href=');

    await channel.send(outbound({ content: '![ok](mxc://example.org/mediaid) ![no](https://example.com/a.png)' }));
    const imageContent = String((client.roomSendCalls[3]?.content as Record<string, unknown>).formatted_body);
    expect(imageContent).toContain('src="mxc://example.org/mediaid"');
    expect(imageContent).not.toContain('https://example.com/a.png');
  });

  test('html cleaner strips scripts and plaintext stays plaintext when render is skipped', async () => {
    const dirtyHtml = '<a href="https://example.com" onclick="evil()">x</a><script>alert(1)</script>';
    const cleanedHtml = MATRIX_HTML_CLEANER.clean(dirtyHtml);
    expect(cleanedHtml).toContain('<a href="https://example.com"');
    expect(cleanedHtml).not.toContain('onclick=');
    expect(cleanedHtml).not.toContain('<script');

    const plainClient = new FakeMatrixClient();
    const plainChannel = new MatrixChannel(makeConfig(), { mediaDir: tempRoot });
    plainChannel.client = plainClient;
    await plainChannel.send(outbound({ content: 'just a normal sentence without markdown markers' }));
    expect(plainClient.roomSendCalls[0]?.content).toEqual({
      msgtype: 'm.text',
      body: 'just a normal sentence without markdown markers',
      'm.mentions': {},
    });

    const fallbackClient = new FakeMatrixClient();
    const fallbackChannel = new MatrixChannel(makeConfig(), {
      mediaDir: tempRoot,
      markdownRenderer: () => {
        throw new Error('boom');
      },
    });
    fallbackChannel.client = fallbackClient;
    await fallbackChannel.send(outbound({ content: '# Headline' }));
    expect(fallbackClient.roomSendCalls[0]?.content).toEqual({
      msgtype: 'm.text',
      body: '# Headline',
      'm.mentions': {},
    });
  });
});
