import { afterEach, describe, expect, test } from 'vitest';
import { WebSocket } from 'ws';

import { MessageBus } from '../../src/bus/index.js';
import { ChannelManager } from '../../src/channels/index.js';
import { createDefaultConfig } from '../../src/config/schema.js';
import { GatewayServer, type GatewayEvent } from '../../src/gateway/index.js';

function waitForSocketEvent(
  socket: WebSocket,
  predicate: (event: GatewayEvent) => boolean,
  timeoutMs = 2000,
): Promise<GatewayEvent> {
  return new Promise<GatewayEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error(`wait_for_socket_event_timeout_${timeoutMs}`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData): void => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString()) as unknown;
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      const event = parsed as GatewayEvent;
      if (!predicate(event)) {
        return;
      }
      clearTimeout(timer);
      socket.off('message', onMessage);
      resolve(event);
    };

    socket.on('message', onMessage);
  });
}

function connectGateway(url: string): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(url);
    const onOpen = (): void => {
      socket.off('error', onError);
      resolve(socket);
    };
    const onError = (error: Error): void => {
      socket.off('open', onOpen);
      reject(error);
    };
    socket.once('open', onOpen);
    socket.once('error', onError);
  });
}

describe('gateway websocket compatibility', () => {
  const servers: GatewayServer[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const socket of sockets) {
      socket.terminate();
    }
    sockets.length = 0;

    for (const server of servers) {
      await server.stop();
    }
    servers.length = 0;
  });

  test('inbound_message can trigger outbound_message through agent loop', async () => {
    const bus = new MessageBus();
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.telegram.allowFrom = ['*'];

    const manager = new ChannelManager({
      config,
      bus,
      agentProcessor: {
        async processDirect(input: string) {
          return { content: `echo:${input}` };
        },
      },
    });
    const server = new GatewayServer({
      host: '127.0.0.1',
      port: 0,
      heartbeatIntervalMs: 1000,
      bus,
    });

    servers.push(server);
    await server.start();
    const port = server.getBoundPort();
    expect(port).not.toBeNull();

    const socket = await connectGateway(`ws://127.0.0.1:${port!}/ws`);
    sockets.push(socket);

    socket.send(
      JSON.stringify({
        event: 'inbound_message',
        requestId: 'req-inbound-1',
        payload: {
          channel: 'telegram',
          senderId: 'u-001',
          chatId: 'chat-001',
          content: 'hello',
          metadata: {
            source: 'gateway_test',
          },
        },
      }),
    );

    const outboundEvent = await waitForSocketEvent(socket, (event) => event.event === 'outbound_message');
    expect(outboundEvent.payload.channel).toBe('telegram');
    expect(outboundEvent.payload.chatId).toBe('chat-001');
    expect(outboundEvent.payload.content).toBe('echo:hello');
    expect(manager.getSentMessages('telegram')).toHaveLength(1);
  });

  test('gateway inbound media is preserved and reaches channel media normalization', async () => {
    const bus = new MessageBus();
    const config = createDefaultConfig();
    config.channels.telegram.enabled = true;
    config.channels.telegram.allowFrom = ['*'];

    const inputs: string[] = [];
    const manager = new ChannelManager({
      config,
      bus,
      agentProcessor: {
        async processDirect(input: string) {
          inputs.push(input);
          return { content: `echo:${input}` };
        },
      },
    });
    const server = new GatewayServer({
      host: '127.0.0.1',
      port: 0,
      heartbeatIntervalMs: 1000,
      bus,
    });

    servers.push(server);
    await server.start();
    const port = server.getBoundPort();
    expect(port).not.toBeNull();

    const socket = await connectGateway(`ws://127.0.0.1:${port!}/ws`);
    sockets.push(socket);

    socket.send(
      JSON.stringify({
        event: 'inbound_message',
        requestId: 'req-inbound-media-1',
        payload: {
          channel: 'telegram',
          senderId: 'u-002',
          chatId: 'chat-002',
          content: 'hello media',
          media: [
            { type: 'voice', transcription: 'meeting starts at nine' },
            { type: 'attachment', name: 'slides.pdf', sizeBytes: 25 * 1024 * 1024 },
          ],
          metadata: {
            source: 'gateway_media_test',
          },
        },
      }),
    );

    const outboundEvent = await waitForSocketEvent(socket, (event) => event.event === 'outbound_message');
    expect(outboundEvent.payload.channel).toBe('telegram');
    expect(inputs[0]).toContain('[transcription: meeting starts at nine]');
    expect(inputs[0]).toContain('[attachment: slides.pdf - too large]');
    expect(manager.getSentMessages('telegram')).toHaveLength(1);
  });

  test('gateway outbound event preserves optional media paths', async () => {
    const bus = new MessageBus();
    const server = new GatewayServer({
      host: '127.0.0.1',
      port: 0,
      heartbeatIntervalMs: 1000,
      bus,
    });

    servers.push(server);
    await server.start();
    const port = server.getBoundPort();
    expect(port).not.toBeNull();

    const socket = await connectGateway(`ws://127.0.0.1:${port!}/ws`);
    sockets.push(socket);

    await bus.publishOutbound({
      channel: 'matrix',
      chatId: '!room:matrix.org',
      content: 'done',
      media: ['/tmp/report.pdf'],
      metadata: {
        source: 'gateway_outbound_media_test',
      },
    });

    const outboundEvent = await waitForSocketEvent(socket, (event) => event.event === 'outbound_message');
    expect(outboundEvent.payload.channel).toBe('matrix');
    expect(outboundEvent.payload.media).toEqual(['/tmp/report.pdf']);
  });

  test('server pushes heartbeat event', async () => {
    const server = new GatewayServer({
      host: '127.0.0.1',
      port: 0,
      heartbeatIntervalMs: 40,
      bus: new MessageBus(),
    });

    servers.push(server);
    await server.start();
    const port = server.getBoundPort();
    expect(port).not.toBeNull();

    const socket = await connectGateway(`ws://127.0.0.1:${port!}/ws`);
    sockets.push(socket);

    const heartbeatEvent = await waitForSocketEvent(socket, (event) => event.event === 'heartbeat');
    expect(heartbeatEvent.payload.intervalMs).toBe(40);
    expect(typeof heartbeatEvent.payload.serverTime).toBe('string');
  });

  test('unsupported event returns error contract', async () => {
    const server = new GatewayServer({
      host: '127.0.0.1',
      port: 0,
      heartbeatIntervalMs: 1000,
      bus: new MessageBus(),
    });
    servers.push(server);
    await server.start();
    const port = server.getBoundPort();
    expect(port).not.toBeNull();

    const socket = await connectGateway(`ws://127.0.0.1:${port!}/ws`);
    sockets.push(socket);

    socket.send(
      JSON.stringify({
        event: 'unknown_event',
        requestId: 'req-error-1',
        payload: {},
      }),
    );

    const errorEvent = await waitForSocketEvent(socket, (event) => event.event === 'error');
    expect(errorEvent.requestId).toBe('req-error-1');
    expect(errorEvent.payload).toMatchObject({
      code: 'gateway_unsupported_event',
      type: 'validation_error',
    });
    expect(typeof errorEvent.payload.message).toBe('string');
  });
});
