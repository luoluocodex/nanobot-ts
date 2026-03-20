import type { InboundMessage, OutboundMessage } from '../bus/index.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickString(value: Record<string, unknown>, key: string): string | null {
  const target = value[key];
  if (typeof target !== 'string' || target.trim().length === 0) {
    return null;
  }
  return target;
}

function toMediaItem(input: unknown): GatewayInboundMediaItem | null {
  if (!isRecord(input)) {
    return null;
  }
  const type = pickString(input, 'type');
  if (type !== 'image' && type !== 'voice' && type !== 'audio' && type !== 'file' && type !== 'attachment') {
    return null;
  }
  const path = pickString(input, 'path');
  const url = pickString(input, 'url');
  const name = pickString(input, 'name');
  const transcription = pickString(input, 'transcription');
  const rawSizeBytes = input.sizeBytes;
  const sizeBytes = typeof rawSizeBytes === 'number' && Number.isFinite(rawSizeBytes) ? rawSizeBytes : undefined;
  const item: GatewayInboundMediaItem = {
    type,
  };
  if (path) {
    item.path = path;
  }
  if (url) {
    item.url = url;
  }
  if (name) {
    item.name = name;
  }
  if (transcription) {
    item.transcription = transcription;
  }
  if (typeof sizeBytes === 'number') {
    item.sizeBytes = sizeBytes;
  }
  return item;
}

/**
 * 网关事件名：与迁移契约保持一致。
 */
export type GatewayEventName = 'inbound_message' | 'outbound_message' | 'heartbeat' | 'error';

/**
 * inbound_message 事件 payload。
 */
export interface GatewayInboundMediaItem {
  type: 'image' | 'voice' | 'audio' | 'file' | 'attachment';
  path?: string;
  url?: string;
  name?: string;
  transcription?: string;
  sizeBytes?: number;
}

/**
 * inbound_message 事件 payload。
 */
export interface GatewayInboundPayload {
  channel: string;
  senderId: string;
  chatId: string;
  content: string;
  media?: GatewayInboundMediaItem[];
  metadata: Record<string, unknown>;
}

/**
 * outbound_message 事件 payload。
 */
export interface GatewayOutboundPayload {
  channel: string;
  chatId: string;
  content: string;
  media?: string[];
  metadata: Record<string, unknown>;
}

/**
 * heartbeat 事件 payload。
 */
export interface GatewayHeartbeatPayload {
  intervalMs: number;
  serverTime: string;
}

/**
 * error 事件 payload：遵循 code/type/message/details 契约。
 */
export interface GatewayErrorPayload {
  code: string;
  type: string;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * 网关统一事件包结构。
 */
export interface GatewayEventEnvelope<TEvent extends GatewayEventName, TPayload> {
  event: TEvent;
  timestamp: string;
  requestId?: string;
  payload: TPayload;
}

/**
 * 网关 inbound 事件包。
 */
export type GatewayInboundEvent = GatewayEventEnvelope<'inbound_message', GatewayInboundPayload>;

/**
 * 网关 outbound 事件包。
 */
export type GatewayOutboundEvent = GatewayEventEnvelope<'outbound_message', GatewayOutboundPayload>;

/**
 * 网关 heartbeat 事件包。
 */
export type GatewayHeartbeatEvent = GatewayEventEnvelope<'heartbeat', GatewayHeartbeatPayload>;

/**
 * 网关 error 事件包。
 */
export type GatewayErrorEvent = GatewayEventEnvelope<'error', GatewayErrorPayload>;

/**
 * 网关事件联合类型。
 */
export type GatewayEvent = GatewayInboundEvent | GatewayOutboundEvent | GatewayHeartbeatEvent | GatewayErrorEvent;

/**
 * 客户端发送到网关的原始帧结构。
 */
export interface GatewayClientFrame {
  event: string;
  requestId?: string;
  payload: unknown;
}

/**
 * 校验并解析客户端帧。
 */
export function parseGatewayClientFrame(raw: string): GatewayClientFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  if (typeof parsed.event !== 'string' || parsed.event.length === 0) {
    return null;
  }
  if (parsed.requestId !== undefined && typeof parsed.requestId !== 'string') {
    return null;
  }
  const requestId = parsed.requestId;
  if (typeof requestId === 'string') {
    return {
      event: parsed.event,
      requestId,
      payload: parsed.payload,
    };
  }
  return {
    event: parsed.event,
    payload: parsed.payload,
  };
}

/**
 * 校验并解析 inbound payload。
 */
export function parseGatewayInboundPayload(payload: unknown): GatewayInboundPayload | null {
  if (!isRecord(payload)) {
    return null;
  }
  const channel = pickString(payload, 'channel');
  const senderId = pickString(payload, 'senderId');
  const chatId = pickString(payload, 'chatId');
  const content = pickString(payload, 'content');
  if (!channel || !senderId || !chatId || !content) {
    return null;
  }
  const metadata = isRecord(payload.metadata) ? payload.metadata : {};
  const media = Array.isArray(payload.media)
    ? payload.media
        .map((item) => toMediaItem(item))
        .filter((item): item is GatewayInboundMediaItem => item !== null)
    : undefined;
  const inbound: GatewayInboundPayload = {
    channel,
    senderId,
    chatId,
    content,
    metadata,
  };
  if (media && media.length > 0) {
    inbound.media = media;
  }
  return inbound;
}

/**
 * 将网关 inbound payload 转换为内部总线 InboundMessage。
 */
export function toInboundMessage(payload: GatewayInboundPayload): InboundMessage {
  const inbound: InboundMessage = {
    channel: payload.channel,
    senderId: payload.senderId,
    chatId: payload.chatId,
    content: payload.content,
    timestamp: new Date().toISOString(),
    metadata: payload.metadata,
  };
  if (payload.media && payload.media.length > 0) {
    inbound.media = payload.media;
  }
  return inbound;
}

/**
 * 将内部总线 OutboundMessage 转换为网关 outbound payload。
 */
export function toGatewayOutboundPayload(message: OutboundMessage): GatewayOutboundPayload {
  const outbound: GatewayOutboundPayload = {
    channel: message.channel,
    chatId: message.chatId,
    content: message.content,
    metadata: message.metadata,
  };
  if (message.media && message.media.length > 0) {
    outbound.media = [...message.media];
  }
  return outbound;
}
