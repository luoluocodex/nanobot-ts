import { WebSocket, WebSocketServer } from 'ws';

import { type InboundMessage, WhatsAppClient } from './whatsapp.js';

interface SendCommand {
  type: 'send';
  to: string;
  text: string;
}

interface BridgeMessage {
  type: 'message' | 'status' | 'qr' | 'error' | 'sent';
  [key: string]: unknown;
}

/**
 * Bridge WebSocket Server。
 * 职责：把 WhatsApp 事件广播给客户端，并接收发送指令回写到 WhatsApp。
 */
export class BridgeServer {
  private wss: WebSocketServer | null = null;
  private wa: WhatsAppClient | null = null;
  private readonly clients = new Set<WebSocket>();
  private readonly port: number;
  private readonly authDir: string;

  constructor(port: number, authDir: string) {
    this.port = port;
    this.authDir = authDir;
  }

  /**
   * 启动服务并连接 WhatsApp。
   */
  async start(): Promise<void> {
    this.wss = new WebSocketServer({ port: this.port });
    console.log(`Bridge server listening on ws://localhost:${this.port}`);

    this.wa = new WhatsAppClient({
      authDir: this.authDir,
      onMessage: (msg) => this.broadcast(this.wrapMessage(msg)),
      onQR: (qr) => this.broadcast({ type: 'qr', qr }),
      onStatus: (status) => this.broadcast({ type: 'status', status }),
    });

    this.wss.on('connection', (ws) => {
      this.clients.add(ws);
      console.log('Bridge client connected');

      ws.on('message', async (data) => {
        try {
          const cmd = JSON.parse(data.toString()) as SendCommand;
          await this.handleCommand(cmd);
          ws.send(JSON.stringify({ type: 'sent', to: cmd.to } as BridgeMessage));
        } catch (error) {
          const message = error instanceof Error ? error.message : 'unknown_error';
          ws.send(JSON.stringify({ type: 'error', error: message } as BridgeMessage));
        }
      });

      ws.on('close', () => {
        this.clients.delete(ws);
        console.log('Bridge client disconnected');
      });

      ws.on('error', () => {
        this.clients.delete(ws);
      });
    });

    await this.wa.connect();
  }

  /**
   * 停止服务并断开 WhatsApp。
   */
  async stop(): Promise<void> {
    for (const client of this.clients) {
      client.close();
    }
    this.clients.clear();

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }

    if (this.wa) {
      await this.wa.disconnect();
      this.wa = null;
    }
  }

  /**
   * 处理客户端下发命令。
   */
  private async handleCommand(cmd: SendCommand): Promise<void> {
    if (cmd.type === 'send' && this.wa) {
      await this.wa.sendMessage(cmd.to, cmd.text);
    }
  }

  /**
   * 广播事件给所有在线连接。
   */
  private broadcast(message: BridgeMessage): void {
    const data = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  /**
   * 封装入站消息为桥接消息体。
   */
  private wrapMessage(message: InboundMessage): BridgeMessage {
    return {
      type: 'message',
      ...message,
    };
  }
}
