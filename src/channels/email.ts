import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';

import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, EmailChannelConfig } from './types.js';

/**
 * Email 通道实现：IMAP 轮询入站 + SMTP 出站。
 */
export class EmailChannel extends BaseChannelAdapter<EmailChannelConfig> {
  private imapClient: ImapFlow | null = null;
  private readonly lastSubjectByChat = new Map<string, string>();
  private readonly lastMessageIdByChat = new Map<string, string>();
  private readonly processedUids = new Set<number>();

  constructor(config: EmailChannelConfig) {
    super('email', config);
  }

  /**
   * 启动 IMAP 轮询。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    if (!this.config.consentGranted) {
      logWarn({
        module: 'channels.email',
        action: 'runtime_not_started',
        detail: 'reason=consent_not_granted',
      });
      await super.stop();
      return;
    }

    if (!this.hasRequiredConfig()) {
      await super.stop();
      return;
    }

    const pollMs = Math.max(5000, this.config.pollIntervalSeconds * 1000);
    while (this.isRunning()) {
      try {
        await this.pollUnreadMessages();
      } catch (error) {
        logWarn({
          module: 'channels.email',
          action: 'poll_failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
        await this.resetImapClient();
      }

      await new Promise((resolve) => {
        setTimeout(resolve, pollMs);
      });
    }
  }

  /**
   * 停止 Email 运行时。
   */
  async stop(): Promise<void> {
    await this.resetImapClient();
    await super.stop();
  }

  /**
   * 发送邮件回复。
   */
  async send(message: OutboundMessage): Promise<void> {
    if (!this.config.consentGranted) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.email',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=consent_not_granted',
      });
      return;
    }

    const forceSend = message.metadata.force_send === true;
    if (!this.config.autoReplyEnabled && !forceSend) {
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.email',
        action: 'send_skipped',
        chatId: message.chatId,
        detail: 'reason=auto_reply_disabled',
      });
      return;
    }

    const toAddress = message.chatId.trim().toLowerCase();
    if (!toAddress || !toAddress.includes('@')) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.email',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=invalid_recipient',
      });
      return;
    }

    const transporter = nodemailer.createTransport({
      host: this.config.smtpHost,
      port: this.config.smtpPort,
      secure: this.config.smtpUseSsl,
      requireTLS: this.config.smtpUseTls,
      auth: {
        user: this.config.smtpUsername,
        pass: this.config.smtpPassword,
      },
    });

    const baseSubject = this.lastSubjectByChat.get(toAddress) ?? 'nanobot reply';
    const subject = this.buildReplySubject(baseSubject);
    const inReplyTo = this.lastMessageIdByChat.get(toAddress);

    await transporter.sendMail({
      from: this.config.fromAddress || this.config.smtpUsername || this.config.imapUsername,
      to: toAddress,
      subject,
      text: message.content,
      inReplyTo,
      references: inReplyTo,
    });

    this.recordSentMessage(message);
    logInfo({
      module: 'channels.email',
      action: 'send_message',
      chatId: message.chatId,
      detail: 'transport=smtp',
    });
  }

  /**
   * 轮询并处理未读邮件。
   */
  private async pollUnreadMessages(): Promise<void> {
    const client = await this.ensureImapClient();
    const unseenResult = await client.search({ seen: false }, { uid: true });
    if (!Array.isArray(unseenResult)) {
      return;
    }
    const unseen = unseenResult;
    for (const uid of unseen) {
      if (this.processedUids.has(uid)) {
        continue;
      }

      for await (const message of client.fetch(String(uid), { uid: true, envelope: true, source: true }, { uid: true })) {
        const source = (message as { source?: unknown }).source;
        if (!source || !(source instanceof Buffer)) {
          continue;
        }
        const parsed = await simpleParser(source);
        const senderAddress = parsed.from?.value?.[0]?.address?.trim().toLowerCase() ?? '';
        if (!senderAddress || !senderAddress.includes('@')) {
          continue;
        }
        if (!this.isAllowedSender(senderAddress)) {
          continue;
        }

        const subject = (parsed.subject ?? '').trim();
        const messageId = typeof parsed.messageId === 'string' ? parsed.messageId : '';
        const dateText = parsed.date ? parsed.date.toISOString() : '';
        const textBody = (parsed.text ?? '').trim().slice(0, this.config.maxBodyChars);
        const content = [
          'Email received.',
          `From: ${senderAddress}`,
          `Subject: ${subject}`,
          `Date: ${dateText}`,
          '',
          textBody || '(empty email body)',
        ].join('\n');

        if (subject) {
          this.lastSubjectByChat.set(senderAddress, subject);
        }
        if (messageId) {
          this.lastMessageIdByChat.set(senderAddress, messageId);
        }

        await this.publishInbound({
          senderId: senderAddress,
          chatId: senderAddress,
          content,
          metadata: {
            messageId,
            subject,
            date: dateText,
            senderEmail: senderAddress,
            uid,
          },
        });
      }

      if (this.config.markSeen) {
        await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
      }
      this.processedUids.add(uid);
      if (this.processedUids.size > 100000) {
        this.processedUids.clear();
      }
    }
  }

  /**
   * 获取已连接的 IMAP 客户端。
   */
  private async ensureImapClient(): Promise<ImapFlow> {
    if (this.imapClient) {
      return this.imapClient;
    }

    const client = new ImapFlow({
      host: this.config.imapHost,
      port: this.config.imapPort,
      secure: this.config.imapUseSsl,
      auth: {
        user: this.config.imapUsername,
        pass: this.config.imapPassword,
      },
      logger: false,
    });

    await client.connect();
    await client.mailboxOpen(this.config.imapMailbox || 'INBOX');
    this.imapClient = client;
    logInfo({
      module: 'channels.email',
      action: 'imap_connected',
      detail: `mailbox=${this.config.imapMailbox || 'INBOX'}`,
    });
    return client;
  }

  /**
   * 释放 IMAP 客户端。
   */
  private async resetImapClient(): Promise<void> {
    if (!this.imapClient) {
      return;
    }
    try {
      await this.imapClient.logout();
    } catch {
      // ignore
    }
    this.imapClient = null;
  }

  /**
   * 校验 Email 必要配置。
   */
  private hasRequiredConfig(): boolean {
    const required = [
      ['imapHost', this.config.imapHost],
      ['imapUsername', this.config.imapUsername],
      ['imapPassword', this.config.imapPassword],
      ['smtpHost', this.config.smtpHost],
      ['smtpUsername', this.config.smtpUsername],
      ['smtpPassword', this.config.smtpPassword],
    ] as const;

    const missing = required
      .filter((item) => !item[1] || item[1].trim().length === 0)
      .map((item) => item[0]);

    if (missing.length === 0) {
      return true;
    }

    logWarn({
      module: 'channels.email',
      action: 'runtime_not_started',
      detail: `reason=missing_config fields=${missing.join(',')}`,
    });
    return false;
  }

  /**
   * 构建回复邮件主题。
   */
  private buildReplySubject(baseSubject: string): string {
    const prefix = this.config.subjectPrefix || 'Re: ';
    const normalized = baseSubject.trim() || 'nanobot reply';
    if (normalized.toLowerCase().startsWith('re:')) {
      return normalized;
    }
    return `${prefix}${normalized}`;
  }
}
