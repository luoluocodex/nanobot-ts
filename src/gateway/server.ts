import { createServer, type Server as HttpServer } from 'node:http';

import { WebSocketServer, WebSocket, type RawData } from 'ws';

import { MessageBus, type OutboundMessage } from '../bus/index.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import {
  parseGatewayClientFrame,
  parseGatewayInboundPayload,
  toGatewayOutboundPayload,
  toInboundMessage,
  type GatewayErrorEvent,
  type GatewayErrorPayload,
  type GatewayEvent,
  type GatewayEventName,
  type GatewayEventEnvelope,
  type GatewayHeartbeatEvent,
  type GatewayInboundEvent,
  type GatewayOutboundEvent,
} from './types.js';

/**
 * GatewayServer 构造参数。
 */
export interface GatewayServerOptions {
  host: string;
  port: number;
  heartbeatIntervalMs?: number;
  bus: MessageBus;
}

/**
 * 网关事件订阅函数。
 */
export type GatewayEventHandler = (event: GatewayEvent) => void;

function isErrorWithMessage(error: unknown): error is Error {
  return error instanceof Error;
}

/**
 * 网关服务：提供 WebSocket 事件桥接，将 inbound_message 注入 bus，并把 outbound_message 广播给客户端。
 */
export class GatewayServer {
  private readonly host: string;
  private readonly port: number;
  private readonly heartbeatIntervalMs: number;
  private readonly bus: MessageBus;
  private readonly handlers = new Set<GatewayEventHandler>();
  private httpServer: HttpServer | null = null;
  private wsServer: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private detachOutboundListener: (() => void) | null = null;
  private started = false;

  /**
   * 初始化网关服务。
   */
  constructor(options: GatewayServerOptions) {
    this.host = options.host;
    this.port = options.port;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15000;
    this.bus = options.bus;
  }

  /**
   * 订阅网关事件（包含 inbound/outbound/heartbeat/error）。
   */
  onEvent(handler: GatewayEventHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /**
   * 返回当前监听端口（port=0 时用于获取系统分配端口）。
   */
  getBoundPort(): number | null {
    if (!this.httpServer) {
      return null;
    }
    const address = this.httpServer.address();
    if (!address || typeof address === 'string') {
      return null;
    }
    return address.port;
  }

  /**
   * 启动网关服务。
   */
  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.httpServer = createServer();
    this.wsServer = new WebSocketServer({
      server: this.httpServer,
      path: '/ws',
    });
    this.wsServer.on('connection', (socket) => {
      this.handleConnection(socket);
    });
    this.detachOutboundListener = this.bus.onOutbound(async (message) => {
      await this.handleBusOutbound(message);
    });

    await new Promise<void>((resolve, reject) => {
      if (!this.httpServer) {
        reject(new Error('http_server_not_initialized'));
        return;
      }
      const onError = (error: Error): void => {
        reject(error);
      };
      this.httpServer.once('error', onError);
      this.httpServer.listen(this.port, this.host, () => {
        this.httpServer?.off('error', onError);
        resolve();
      });
    });

    this.started = true;
    this.startHeartbeatLoop();
    logInfo({
      module: 'gateway.server',
      action: 'server_started',
      detail: `host=${this.host} port=${this.getBoundPort() ?? this.port} heartbeatMs=${this.heartbeatIntervalMs}`,
    });
  }

  /**
   * 停止网关服务。
   */
  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.started = false;
    if (this.detachOutboundListener) {
      this.detachOutboundListener();
      this.detachOutboundListener = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    await new Promise<void>((resolve, reject) => {
      if (!this.wsServer) {
        resolve();
        return;
      }
      this.wsServer.close((error?: Error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    this.wsServer = null;

    await new Promise<void>((resolve, reject) => {
      if (!this.httpServer) {
        resolve();
        return;
      }
      this.httpServer.close((error?: Error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    this.httpServer = null;
    logInfo({
      module: 'gateway.server',
      action: 'server_stopped',
    });
  }

  /**
   * 处理新建 WebSocket 连接。
   */
  private handleConnection(socket: WebSocket): void {
    logInfo({
      module: 'gateway.server',
      action: 'client_connected',
    });
    socket.on('message', async (raw: RawData) => {
      await this.handleClientMessage(socket, raw.toString());
    });
    socket.on('close', () => {
      logInfo({
        module: 'gateway.server',
        action: 'client_disconnected',
      });
    });
    socket.on('error', (error: Error) => {
      logWarn({
        module: 'gateway.server',
        action: 'client_socket_error',
        errorType: isErrorWithMessage(error) ? error.name : 'SocketError',
      });
    });
  }

  /**
   * 处理客户端消息帧。
   */
  private async handleClientMessage(socket: WebSocket, raw: string): Promise<void> {
    const frame = parseGatewayClientFrame(raw);
    if (!frame) {
      this.sendError(socket, {
        code: 'gateway_invalid_json',
        type: 'validation_error',
        message: 'Invalid gateway frame',
        details: {
          rawLength: raw.length,
        },
      });
      return;
    }

    if (frame.event !== 'inbound_message') {
      this.sendError(socket, {
        code: 'gateway_unsupported_event',
        type: 'validation_error',
        message: `Unsupported event: ${frame.event}`,
      }, frame.requestId);
      return;
    }

    const inboundPayload = parseGatewayInboundPayload(frame.payload);
    if (!inboundPayload) {
      this.sendError(socket, {
        code: 'gateway_invalid_inbound_payload',
        type: 'validation_error',
        message: 'Invalid inbound_message payload',
      }, frame.requestId);
      return;
    }

    const inboundPayloadForEvent: {
      channel: string;
      senderId: string;
      chatId: string;
      content: string;
      media?: import('./types.js').GatewayInboundMediaItem[];
      metadata: Record<string, unknown>;
    } = {
      channel: inboundPayload.channel,
      senderId: inboundPayload.senderId,
      chatId: inboundPayload.chatId,
      content: inboundPayload.content,
      metadata: inboundPayload.metadata,
    };
    if (inboundPayload.media && inboundPayload.media.length > 0) {
      inboundPayloadForEvent.media = inboundPayload.media;
    }
    const inboundEvent = this.createEvent('inbound_message', inboundPayloadForEvent, frame.requestId);
    this.dispatchEvent(inboundEvent);

    try {
      await this.bus.publishInbound(toInboundMessage(inboundPayload));
    } catch (error) {
      const payload: GatewayErrorPayload = {
        code: 'gateway_inbound_dispatch_failed',
        type: isErrorWithMessage(error) ? error.name : 'GatewayDispatchError',
        message: 'Failed to publish inbound message to bus',
      };
      if (isErrorWithMessage(error)) {
        payload.details = {
          cause: error.message,
        };
      }
      this.sendError(socket, payload, frame.requestId);
      const context: {
        module: string;
        action: string;
        errorType: string;
        requestId?: string;
      } = {
        module: 'gateway.server',
        action: 'inbound_dispatch_failed',
        errorType: payload.type,
      };
      if (frame.requestId) {
        context.requestId = frame.requestId;
      }
      logError(context);
    }
  }

  /**
   * 处理 bus 出站消息并广播给所有客户端。
   */
  private async handleBusOutbound(message: OutboundMessage): Promise<void> {
    const outboundEvent = this.createEvent('outbound_message', toGatewayOutboundPayload(message));
    this.broadcastEvent(outboundEvent);
    this.dispatchEvent(outboundEvent);
  }

  /**
   * 开启心跳循环。
   */
  private startHeartbeatLoop(): void {
    this.heartbeatTimer = setInterval(() => {
      const heartbeatEvent: GatewayHeartbeatEvent = this.createEvent('heartbeat', {
        intervalMs: this.heartbeatIntervalMs,
        serverTime: new Date().toISOString(),
      });
      this.broadcastEvent(heartbeatEvent);
      this.dispatchEvent(heartbeatEvent);
    }, this.heartbeatIntervalMs);
  }

  /**
   * 广播事件到所有在线客户端。
   */
  private broadcastEvent(event: GatewayEvent): void {
    if (!this.wsServer) {
      return;
    }
    const serialized = JSON.stringify(event);
    for (const socket of this.wsServer.clients) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(serialized);
      }
    }
  }

  /**
   * 向指定客户端发送 error 事件。
   */
  private sendError(socket: WebSocket, payload: GatewayErrorPayload, requestId?: string): void {
    const errorEvent: GatewayErrorEvent = this.createEvent('error', payload, requestId);
    this.dispatchEvent(errorEvent);
    const serialized = JSON.stringify(errorEvent);
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(serialized);
    }
  }

  /**
   * 分发事件到订阅器。
   */
  private dispatchEvent(event: GatewayEvent): void {
    for (const handler of this.handlers) {
      handler(event);
    }
  }

  /**
   * 创建标准网关事件包。
   */
  private createEvent<TEvent extends GatewayEventName, TPayload>(
    event: TEvent,
    payload: TPayload,
    requestId?: string,
  ): GatewayEventEnvelope<TEvent, TPayload> {
    const base = {
      event,
      timestamp: new Date().toISOString(),
      payload,
    };
    if (requestId) {
      return {
        ...base,
        requestId,
      };
    }
    return base;
  }
}
