import WebSocket from 'ws';

import type { OutboundMessage } from '../bus/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { BaseChannelAdapter } from './base.js';
import type { WhatsAppChannelConfig } from './types.js';

/**
 * WhatsApp 通道实现：通过上游同款 bridge WebSocket 发送消息。
 */
export class WhatsAppChannel extends BaseChannelAdapter<WhatsAppChannelConfig> {
  private socket: WebSocket | null = null;

  constructor(config: WhatsAppChannelConfig) {
    super('whatsapp', config);
  }

  /**
   * 启动时尝试连接 bridge，但失败不阻塞进程。
   */
  async start(): Promise<void> {
    await super.start();
    await this.ensureConnected();
  }

  /**
   * 停止时关闭 bridge 连接。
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

    const connected = await this.ensureConnected();
    if (!connected || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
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
   * 建立或复用 bridge 连接。
   */
  private async ensureConnected(): Promise<boolean> {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      return true;
    }

    const bridgeUrl = this.config.bridgeUrl.trim();
    if (!bridgeUrl) {
      return false;
    }

    return await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(bridgeUrl);
      const onOpen = (): void => {
        socket.off('error', onError);
        this.socket = socket;
        socket.on('close', () => {
          if (this.socket === socket) {
            this.socket = null;
          }
        });
        resolve(true);
      };
      const onError = (): void => {
        socket.off('open', onOpen);
        try {
          socket.close();
        } catch {
          // ignore
        }
        resolve(false);
      };
      socket.once('open', onOpen);
      socket.once('error', onError);
    });
  }
}
