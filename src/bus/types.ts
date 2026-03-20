/**
 * 入站消息结构：由各通道标准化后写入 bus。
 */
export interface InboundMediaItem {
  type: string;
  path?: string;
  url?: string;
  name?: string;
  transcription?: string;
  sizeBytes?: number;
}

/**
 * 入站消息结构：由各通道标准化后写入 bus。
 */
export interface InboundMessage {
  channel: string;
  senderId: string;
  chatId: string;
  content: string;
  timestamp: string;
  media?: InboundMediaItem[];
  metadata: Record<string, unknown>;
}

/**
 * 出站消息结构：由 agent 结果写入 bus，再路由给通道发送。
 */
export interface OutboundMessage {
  channel: string;
  chatId: string;
  content: string;
  media?: string[];
  replyTo?: string;
  metadata: Record<string, unknown>;
}

/**
 * 由入站消息推导会话 key。
 */
export function toSessionKey(message: InboundMessage): string {
  return `${message.channel}:${message.chatId}`;
}
