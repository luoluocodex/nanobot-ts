import WebSocket from 'ws';

import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { ChannelRuntimeContext, WhatsAppChannelConfig } from './types.js';

/**
 * WhatsApp 通道实现：通过上游同款 bridge WebSocket 收发消息。
 */
export class WhatsAppChannel extends BaseChannelAdapter<WhatsAppChannelConfig> {
  private socket: WebSocket | null = null;

  constructor(config: WhatsAppChannelConfig) {
    super('whatsapp', config);
  }

  /**
   * 启动 bridge 长连接并处理入站事件。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    await super.start(runtimeContext);
    const bridgeUrl = this.config.bridgeUrl.trim();
    if (!bridgeUrl) {
      logWarn({
        module: 'channels.whatsapp',
        action: 'runtime_not_started',
        detail: 'reason=missing_bridge_url',
      });
      await super.stop();
      return;
    }

    while (this.isRunning()) {
      try {
        await this.runBridgeSession(bridgeUrl);
      } catch (error) {
        logWarn({
          module: 'channels.whatsapp',
          action: 'bridge_session_failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
      if (!this.isRunning()) {
        break;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 3000);
      });
    }
  }

  /**
   * 停止 bridge 连接。
   */
  async stop(): Promise<void> {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    await super.stop();
  }

  /**
   * 通过 bridge 发送消息；不可达时回退本地记录。
   */
  async send(message: OutboundMessage): Promise<void> {
    const bridgeUrl = this.config.bridgeUrl.trim();
    if (!bridgeUrl) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.whatsapp',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=missing_bridge_url',
      });
      return;
    }

    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.whatsapp',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        detail: 'reason=bridge_not_connected',
      });
      return;
    }

    try {
      this.socket.send(
        JSON.stringify({
          type: 'send',
          to: message.chatId,
          text: message.content,
        }),
      );
      this.recordSentMessage(message);
      logInfo({
        module: 'channels.whatsapp',
        action: 'send_message',
        chatId: message.chatId,
        detail: 'transport=whatsapp_bridge_ws',
      });
    } catch (error) {
      this.recordSentMessage(message);
      logWarn({
        module: 'channels.whatsapp',
        action: 'send_fallback_recorded',
        chatId: message.chatId,
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: 'reason=bridge_send_error',
      });
    }
  }

  /**
   * 执行单次 bridge 会话。
   */
  private async runBridgeSession(bridgeUrl: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(bridgeUrl);
      this.socket = socket;

      socket.on('open', () => {
        const bridgeToken = this.config.bridgeToken.trim();
        if (bridgeToken.length > 0) {
          socket.send(
            JSON.stringify({
              type: 'auth',
              token: bridgeToken,
            }),
          );
        }
        logInfo({
          module: 'channels.whatsapp',
          action: 'bridge_connected',
          detail: `auth=${bridgeToken.length > 0 ? 'token' : 'none'}`,
        });
      });

      socket.on('message', async (raw) => {
        await this.handleBridgeMessage(raw.toString());
      });

      socket.on('close', () => {
        this.socket = null;
        resolve();
      });

      socket.on('error', (error) => {
        this.socket = null;
        reject(error);
      });
    });
  }

  /**
   * 处理 bridge 入站消息。
   */
  private async handleBridgeMessage(raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      return;
    }

    const payload = parsed as Record<string, unknown>;
    const type = typeof payload.type === 'string' ? payload.type : '';

    if (type === 'status') {
      const status = typeof payload.status === 'string' ? payload.status : 'unknown';
      logInfo({
        module: 'channels.whatsapp',
        action: 'bridge_status',
        detail: `status=${status}`,
      });
      return;
    }

    if (type !== 'message') {
      return;
    }

    const senderRaw = typeof payload.sender === 'string' ? payload.sender : '';
    const phoneRaw = typeof payload.pn === 'string' ? payload.pn : '';
    const sender = phoneRaw || senderRaw;
    if (!sender) {
      return;
    }
    const senderId = sender.includes('@') ? sender.split('@')[0] ?? sender : sender;
    if (!this.isAllowedSender(senderId)) {
      return;
    }

    const contentRaw = typeof payload.content === 'string' ? payload.content : '';
    const content = contentRaw || '[empty message]';
    await this.publishInbound({
      senderId,
      chatId: senderRaw || sender,
      content,
      metadata: {
        messageId: typeof payload.id === 'string' ? payload.id : undefined,
        timestamp: payload.timestamp,
        isGroup: payload.isGroup === true,
      },
    });
  }
}
