import { Buffer } from 'node:buffer';

import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { InboundMessage, OutboundMessage } from '../../src/bus/index.js';
import { createDefaultConfig } from '../../src/config/schema.js';
import { EmailChannel } from '../../src/channels/email.js';
import type { EmailChannelConfig } from '../../src/channels/types.js';

const { sendMailMock, createTransportMock } = vi.hoisted(() => {
  const sendMail = vi.fn();
  const createTransport = vi.fn(() => ({ sendMail }));
  return {
    sendMailMock: sendMail,
    createTransportMock: createTransport,
  };
});

vi.mock('nodemailer', () => {
  return {
    default: {
      createTransport: createTransportMock,
    },
  };
});

function makeConfig(): EmailChannelConfig {
  const config = createDefaultConfig();
  return {
    ...config.channels.email,
    enabled: true,
    consentGranted: true,
    imapHost: 'imap.example.com',
    imapPort: 993,
    imapUsername: 'bot@example.com',
    imapPassword: 'secret',
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpUsername: 'bot@example.com',
    smtpPassword: 'secret',
    markSeen: true,
    allowFrom: ['*'],
  };
}

describe('upstream mapped: test_email_channel.py', () => {
  beforeEach(() => {
    sendMailMock.mockReset();
    createTransportMock.mockClear();
  });

  test('start returns immediately without consent', async () => {
    const config = makeConfig();
    config.consentGranted = false;
    const channel = new EmailChannel(config);
    await channel.start();
    expect(channel.isRunning()).toBe(false);
  });

  test('send uses smtp and reply subject', async () => {
    const channel = new EmailChannel(makeConfig());
    const unsafe = channel as unknown as {
      lastSubjectByChat: Map<string, string>;
      lastMessageIdByChat: Map<string, string>;
    };
    unsafe.lastSubjectByChat.set('alice@example.com', 'Invoice #42');
    unsafe.lastMessageIdByChat.set('alice@example.com', '<m1@example.com>');

    await channel.send({
      channel: 'email',
      chatId: 'alice@example.com',
      content: 'Acknowledged.',
      metadata: {},
    } satisfies OutboundMessage);

    expect(createTransportMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const payload = sendMailMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.subject).toBe('Re: Invoice #42');
    expect(payload.to).toBe('alice@example.com');
    expect(payload.inReplyTo).toBe('<m1@example.com>');
  });

  test('send skips when auto reply disabled unless force_send', async () => {
    const config = makeConfig();
    config.autoReplyEnabled = false;
    const channel = new EmailChannel(config);

    await channel.send({
      channel: 'email',
      chatId: 'alice@example.com',
      content: 'Should not send.',
      metadata: {},
    } satisfies OutboundMessage);
    expect(sendMailMock).toHaveBeenCalledTimes(0);

    await channel.send({
      channel: 'email',
      chatId: 'alice@example.com',
      content: 'Force send.',
      metadata: { force_send: true },
    } satisfies OutboundMessage);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });

  test('send skips when consent not granted', async () => {
    const config = makeConfig();
    config.consentGranted = false;
    const channel = new EmailChannel(config);

    await channel.send({
      channel: 'email',
      chatId: 'alice@example.com',
      content: 'blocked',
      metadata: {},
    } satisfies OutboundMessage);

    expect(sendMailMock).toHaveBeenCalledTimes(0);
    expect(channel.getSentMessages()).toHaveLength(1);
  });

  test('fetch unread parses message and marks seen, duplicate uid is deduped', async () => {
    const channel = new EmailChannel(makeConfig());
    const published: InboundMessage[] = [];
    (channel as unknown as { runtimeContext: unknown }).runtimeContext = {
      publishInbound: async (message: InboundMessage) => {
        published.push(message);
      },
      mediaRootDir: '/tmp/media',
    };

    const source = Buffer.from(
      [
        'From: Alice <alice@example.com>',
        'To: bot@example.com',
        'Subject: Invoice',
        'Message-ID: <m1@example.com>',
        'Date: Tue, 09 Feb 2026 12:00:00 +0000',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        'Please pay',
      ].join('\r\n'),
      'utf8',
    );

    const fakeClient = {
      search: vi.fn(async () => [1]),
      fetch: vi.fn(() => {
        return (async function* () {
          yield { source };
        })();
      }),
      messageFlagsAdd: vi.fn(async () => undefined),
    };

    (channel as unknown as { ensureImapClient: () => Promise<unknown> }).ensureImapClient = async () => fakeClient;

    const poll = (channel as unknown as { pollUnreadMessages: () => Promise<void> }).pollUnreadMessages;
    await poll.call(channel);
    await poll.call(channel);

    expect(published).toHaveLength(1);
    expect(published[0]?.chatId).toBe('alice@example.com');
    expect(published[0]?.content).toContain('Subject: Invoice');
    expect(fakeClient.messageFlagsAdd).toHaveBeenCalledTimes(1);
  });
});
