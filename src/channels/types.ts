import type { NanobotConfig } from '../config/schema.js';

/**
 * 当前支持的通道名称。
 */
export type ChannelName = 'telegram' | 'discord' | 'feishu' | 'whatsapp' | 'dingtalk' | 'email';

/**
 * 通道媒体项。
 */
export interface ChannelMediaItem {
  type: 'image' | 'voice' | 'audio' | 'file' | 'attachment';
  path?: string;
  url?: string;
  name?: string;
  transcription?: string;
  sizeBytes?: number;
}

/**
 * 通道入站 payload（原始输入的统一形态）。
 */
export interface ChannelInboundPayload {
  senderId: string;
  chatId: string;
  content: string;
  media?: ChannelMediaItem[];
  metadata?: Record<string, unknown>;
}

/**
 * 通道配置提取结果。
 */
export interface ChannelConfig {
  enabled: boolean;
  allowFrom: string[];
}

/**
 * 通过最小接口解耦 AgentLoop 与 ChannelManager。
 */
export interface ChannelAgentProcessor {
  processDirect(input: string, sessionKey: string): Promise<{ content: string }>;
}

/**
 * 通道状态摘要。
 */
export interface ChannelStatus {
  name: ChannelName;
  enabled: boolean;
  running: boolean;
  allowFromCount: number;
  sentCount: number;
}

/**
 * 从配置对象中提取单个通道配置。
 */
export function getChannelConfig(config: NanobotConfig, name: ChannelName): ChannelConfig {
  const target = config.channels[name];
  return {
    enabled: target.enabled,
    allowFrom: [...target.allowFrom],
  };
}
