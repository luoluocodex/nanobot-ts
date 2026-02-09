import type { NanobotConfig } from '../config/schema.js';
import type { InboundMessage } from '../bus/index.js';

/**
 * 当前支持的通道名称。
 */
export type ChannelName = 'telegram' | 'discord' | 'feishu' | 'whatsapp' | 'dingtalk' | 'email';

/**
 * 各通道配置类型映射（直接对齐配置 schema）。
 */
interface ChannelConfigBase {
  enabled: boolean;
  allowFrom: string[];
}

export interface TelegramChannelConfig extends ChannelConfigBase {
  token: string;
  proxy?: string | null;
}

export interface DiscordChannelConfig extends ChannelConfigBase {
  token: string;
  gatewayUrl: string;
  intents: number;
}

export interface FeishuChannelConfig extends ChannelConfigBase {
  appId: string;
  appSecret: string;
  encryptKey: string;
  verificationToken: string;
}

export interface WhatsAppChannelConfig extends ChannelConfigBase {
  bridgeUrl: string;
}

export interface DingTalkChannelConfig extends ChannelConfigBase {
  clientId: string;
  clientSecret: string;
}

export interface EmailChannelConfig extends ChannelConfigBase {
  consentGranted: boolean;
  imapHost: string;
  imapPort: number;
  imapUsername: string;
  imapPassword: string;
  imapMailbox: string;
  imapUseSsl: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  smtpPassword: string;
  smtpUseTls: boolean;
  smtpUseSsl: boolean;
  fromAddress: string;
  autoReplyEnabled: boolean;
  pollIntervalSeconds: number;
  markSeen: boolean;
  maxBodyChars: number;
  subjectPrefix: string;
}

export interface ChannelConfigMap {
  telegram: TelegramChannelConfig;
  discord: DiscordChannelConfig;
  feishu: FeishuChannelConfig;
  whatsapp: WhatsAppChannelConfig;
  dingtalk: DingTalkChannelConfig;
  email: EmailChannelConfig;
}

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
export type ChannelConfig = ChannelConfigMap[ChannelName];

/**
 * 通道运行时上下文：用于发布入站消息与共享运行参数。
 */
export interface ChannelRuntimeContext {
  publishInbound: (message: InboundMessage) => Promise<void>;
  mediaRootDir: string;
  groqApiKey?: string;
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
export function getChannelConfig<TName extends ChannelName>(config: NanobotConfig, name: TName): ChannelConfigMap[TName] {
  const target = config.channels[name];
  if (name === 'telegram') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      token: typeof target.token === 'string' ? target.token : '',
      proxy: typeof target.proxy === 'string' || target.proxy === null ? target.proxy : undefined,
    } as ChannelConfigMap[TName];
  }
  if (name === 'discord') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      token: typeof target.token === 'string' ? target.token : '',
      gatewayUrl: typeof target.gatewayUrl === 'string' ? target.gatewayUrl : '',
      intents: typeof target.intents === 'number' ? target.intents : 0,
    } as ChannelConfigMap[TName];
  }
  if (name === 'feishu') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      appId: typeof target.appId === 'string' ? target.appId : '',
      appSecret: typeof target.appSecret === 'string' ? target.appSecret : '',
      encryptKey: typeof target.encryptKey === 'string' ? target.encryptKey : '',
      verificationToken: typeof target.verificationToken === 'string' ? target.verificationToken : '',
    } as ChannelConfigMap[TName];
  }
  if (name === 'whatsapp') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      bridgeUrl: typeof target.bridgeUrl === 'string' ? target.bridgeUrl : '',
    } as ChannelConfigMap[TName];
  }
  if (name === 'dingtalk') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      clientId: typeof target.clientId === 'string' ? target.clientId : '',
      clientSecret: typeof target.clientSecret === 'string' ? target.clientSecret : '',
    } as ChannelConfigMap[TName];
  }
  return {
    enabled: target.enabled,
    allowFrom: [...target.allowFrom],
    consentGranted: typeof target.consentGranted === 'boolean' ? target.consentGranted : false,
    imapHost: typeof target.imapHost === 'string' ? target.imapHost : '',
    imapPort: typeof target.imapPort === 'number' ? target.imapPort : 993,
    imapUsername: typeof target.imapUsername === 'string' ? target.imapUsername : '',
    imapPassword: typeof target.imapPassword === 'string' ? target.imapPassword : '',
    imapMailbox: typeof target.imapMailbox === 'string' ? target.imapMailbox : 'INBOX',
    imapUseSsl: typeof target.imapUseSsl === 'boolean' ? target.imapUseSsl : true,
    smtpHost: typeof target.smtpHost === 'string' ? target.smtpHost : '',
    smtpPort: typeof target.smtpPort === 'number' ? target.smtpPort : 587,
    smtpUsername: typeof target.smtpUsername === 'string' ? target.smtpUsername : '',
    smtpPassword: typeof target.smtpPassword === 'string' ? target.smtpPassword : '',
    smtpUseTls: typeof target.smtpUseTls === 'boolean' ? target.smtpUseTls : true,
    smtpUseSsl: typeof target.smtpUseSsl === 'boolean' ? target.smtpUseSsl : false,
    fromAddress: typeof target.fromAddress === 'string' ? target.fromAddress : '',
    autoReplyEnabled: typeof target.autoReplyEnabled === 'boolean' ? target.autoReplyEnabled : true,
    pollIntervalSeconds: typeof target.pollIntervalSeconds === 'number' ? target.pollIntervalSeconds : 30,
    markSeen: typeof target.markSeen === 'boolean' ? target.markSeen : true,
    maxBodyChars: typeof target.maxBodyChars === 'number' ? target.maxBodyChars : 12000,
    subjectPrefix: typeof target.subjectPrefix === 'string' ? target.subjectPrefix : 'Re: ',
  } as ChannelConfigMap[TName];
}
