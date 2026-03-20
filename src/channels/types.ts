import type { NanobotConfig } from '../config/schema.js';
import type { InboundMessage } from '../bus/index.js';

/**
 * 当前支持的通道名称。
 */
export type BuiltinChannelName =
  | 'telegram'
  | 'discord'
  | 'feishu'
  | 'whatsapp'
  | 'mochat'
  | 'dingtalk'
  | 'slack'
  | 'qq'
  | 'wecom'
  | 'matrix'
  | 'email';

/**
 * 通道名称。
 *
 * 说明：
 * 1. 内置通道保留字面量联合，便于类型提示。
 * 2. 额外字符串用于承接注册表扩展出来的插件通道。
 */
export type ChannelName = BuiltinChannelName | (string & {});

/**
 * 各通道配置类型映射（直接对齐配置 schema）。
 */
interface ChannelConfigBase {
  enabled: boolean;
  allowFrom: string[];
}

export interface PluginChannelConfig extends ChannelConfigBase {
  [key: string]: unknown;
}

export interface TelegramChannelConfig extends ChannelConfigBase {
  token: string;
  proxy?: string | null;
  replyToMessage: boolean;
  groupPolicy: 'open' | 'mention';
}

export interface DiscordChannelConfig extends ChannelConfigBase {
  token: string;
  gatewayUrl: string;
  intents: number;
  groupPolicy: 'mention' | 'open';
}

export interface FeishuChannelConfig extends ChannelConfigBase {
  appId: string;
  appSecret: string;
  encryptKey: string;
  verificationToken: string;
  reactEmoji: string;
  groupPolicy: 'open' | 'mention';
  replyToMessage: boolean;
}

export interface WhatsAppChannelConfig extends ChannelConfigBase {
  bridgeUrl: string;
  bridgeToken: string;
}

export interface MochatMentionConfig {
  requireInGroups: boolean;
}

export interface MochatGroupRuleConfig {
  requireMention: boolean;
}

export interface MochatChannelConfig extends ChannelConfigBase {
  baseUrl: string;
  socketUrl: string;
  socketPath: string;
  socketDisableMsgpack: boolean;
  socketReconnectDelayMs: number;
  socketMaxReconnectDelayMs: number;
  socketConnectTimeoutMs: number;
  refreshIntervalMs: number;
  watchTimeoutMs: number;
  watchLimit: number;
  retryDelayMs: number;
  maxRetryAttempts: number;
  clawToken: string;
  agentUserId: string;
  sessions: string[];
  panels: string[];
  mention: MochatMentionConfig;
  groups: Record<string, MochatGroupRuleConfig>;
  replyDelayMode: string;
  replyDelayMs: number;
}

export interface DingTalkChannelConfig extends ChannelConfigBase {
  clientId: string;
  clientSecret: string;
}

export interface SlackDmConfig {
  enabled: boolean;
  policy: string;
  allowFrom: string[];
}

export interface SlackChannelConfig extends ChannelConfigBase {
  mode: string;
  webhookPath: string;
  botToken: string;
  appToken: string;
  userTokenReadOnly: boolean;
  replyInThread: boolean;
  reactEmoji: string;
  doneEmoji: string;
  groupPolicy: string;
  groupAllowFrom: string[];
  dm: SlackDmConfig;
}

export interface QQChannelConfig extends ChannelConfigBase {
  appId: string;
  secret: string;
  msgFormat: 'plain' | 'markdown';
}

export interface WecomChannelConfig extends ChannelConfigBase {
  botId: string;
  secret: string;
  welcomeMessage: string;
}

export interface MatrixChannelConfig extends ChannelConfigBase {
  homeserver: string;
  accessToken: string;
  userId: string;
  deviceId: string;
  e2eeEnabled: boolean;
  syncStopGraceSeconds: number;
  maxMediaBytes: number;
  groupPolicy: 'open' | 'mention' | 'allowlist';
  groupAllowFrom: string[];
  allowRoomMentions: boolean;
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
  mochat: MochatChannelConfig;
  dingtalk: DingTalkChannelConfig;
  slack: SlackChannelConfig;
  qq: QQChannelConfig;
  wecom: WecomChannelConfig;
  matrix: MatrixChannelConfig;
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
export type ChannelConfig = ChannelConfigMap[BuiltinChannelName] | PluginChannelConfig;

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
  processDirect(
    input: string,
    sessionKey: string,
  ): Promise<{
    content: string;
    suppressOutbound?: boolean;
  }>;
}

/**
 * 通道状态摘要。
 */
export interface ChannelStatus {
  name: string;
  enabled: boolean;
  running: boolean;
  allowFromCount: number;
  sentCount: number;
}

/**
 * 从配置对象中提取内置通道配置。
 */
export function getChannelConfig<TName extends BuiltinChannelName>(config: NanobotConfig, name: TName): ChannelConfigMap[TName] {
  const target = config.channels[name];
  if (name === 'telegram') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      token: typeof target.token === 'string' ? target.token : '',
      proxy: typeof target.proxy === 'string' || target.proxy === null ? target.proxy : undefined,
      replyToMessage: typeof target.replyToMessage === 'boolean' ? target.replyToMessage : false,
      groupPolicy: target.groupPolicy === 'open' ? 'open' : 'mention',
    } as ChannelConfigMap[TName];
  }
  if (name === 'discord') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      token: typeof target.token === 'string' ? target.token : '',
      gatewayUrl: typeof target.gatewayUrl === 'string' ? target.gatewayUrl : '',
      intents: typeof target.intents === 'number' ? target.intents : 0,
      groupPolicy: target.groupPolicy === 'open' ? 'open' : 'mention',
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
      reactEmoji: typeof target.reactEmoji === 'string' ? target.reactEmoji : 'THUMBSUP',
      groupPolicy: target.groupPolicy === 'open' ? 'open' : 'mention',
      replyToMessage: typeof target.replyToMessage === 'boolean' ? target.replyToMessage : false,
    } as ChannelConfigMap[TName];
  }
  if (name === 'whatsapp') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      bridgeUrl: typeof target.bridgeUrl === 'string' ? target.bridgeUrl : '',
      bridgeToken: typeof target.bridgeToken === 'string' ? target.bridgeToken : '',
    } as ChannelConfigMap[TName];
  }
  if (name === 'mochat') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      baseUrl: typeof target.baseUrl === 'string' ? target.baseUrl : 'https://mochat.io',
      socketUrl: typeof target.socketUrl === 'string' ? target.socketUrl : '',
      socketPath: typeof target.socketPath === 'string' ? target.socketPath : '/socket.io',
      socketDisableMsgpack: typeof target.socketDisableMsgpack === 'boolean' ? target.socketDisableMsgpack : false,
      socketReconnectDelayMs:
        typeof target.socketReconnectDelayMs === 'number' ? target.socketReconnectDelayMs : 1000,
      socketMaxReconnectDelayMs:
        typeof target.socketMaxReconnectDelayMs === 'number' ? target.socketMaxReconnectDelayMs : 10000,
      socketConnectTimeoutMs:
        typeof target.socketConnectTimeoutMs === 'number' ? target.socketConnectTimeoutMs : 10000,
      refreshIntervalMs: typeof target.refreshIntervalMs === 'number' ? target.refreshIntervalMs : 30000,
      watchTimeoutMs: typeof target.watchTimeoutMs === 'number' ? target.watchTimeoutMs : 25000,
      watchLimit: typeof target.watchLimit === 'number' ? target.watchLimit : 100,
      retryDelayMs: typeof target.retryDelayMs === 'number' ? target.retryDelayMs : 500,
      maxRetryAttempts: typeof target.maxRetryAttempts === 'number' ? target.maxRetryAttempts : 0,
      clawToken: typeof target.clawToken === 'string' ? target.clawToken : '',
      agentUserId: typeof target.agentUserId === 'string' ? target.agentUserId : '',
      sessions: Array.isArray(target.sessions) ? target.sessions.filter((item) => typeof item === 'string') : [],
      panels: Array.isArray(target.panels) ? target.panels.filter((item) => typeof item === 'string') : [],
      mention:
        target.mention && typeof target.mention === 'object'
          ? {
              requireInGroups:
                typeof (target.mention as Record<string, unknown>).requireInGroups === 'boolean'
                  ? (target.mention as Record<string, unknown>).requireInGroups
                  : false,
            }
          : { requireInGroups: false },
      groups:
        target.groups && typeof target.groups === 'object' && !Array.isArray(target.groups)
          ? Object.fromEntries(
              Object.entries(target.groups as Record<string, unknown>).map(([groupId, value]) => [
                groupId,
                {
                  requireMention:
                    !!value &&
                    typeof value === 'object' &&
                    typeof (value as Record<string, unknown>).requireMention === 'boolean'
                      ? (value as Record<string, unknown>).requireMention
                      : false,
                },
              ]),
            )
          : {},
      replyDelayMode: typeof target.replyDelayMode === 'string' ? target.replyDelayMode : 'non-mention',
      replyDelayMs: typeof target.replyDelayMs === 'number' ? target.replyDelayMs : 120000,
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
  if (name === 'slack') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      mode: typeof target.mode === 'string' ? target.mode : 'socket',
      webhookPath: typeof target.webhookPath === 'string' ? target.webhookPath : '/slack/events',
      botToken: typeof target.botToken === 'string' ? target.botToken : '',
      appToken: typeof target.appToken === 'string' ? target.appToken : '',
      userTokenReadOnly: typeof target.userTokenReadOnly === 'boolean' ? target.userTokenReadOnly : true,
      replyInThread: typeof target.replyInThread === 'boolean' ? target.replyInThread : true,
      reactEmoji: typeof target.reactEmoji === 'string' ? target.reactEmoji : 'eyes',
      groupPolicy: typeof target.groupPolicy === 'string' ? target.groupPolicy : 'mention',
      groupAllowFrom: Array.isArray(target.groupAllowFrom)
        ? target.groupAllowFrom.filter((item) => typeof item === 'string')
        : [],
      dm:
        target.dm && typeof target.dm === 'object'
          ? {
              enabled:
                typeof (target.dm as Record<string, unknown>).enabled === 'boolean'
                  ? (target.dm as Record<string, unknown>).enabled
                  : true,
              policy:
                typeof (target.dm as Record<string, unknown>).policy === 'string'
                  ? (target.dm as Record<string, unknown>).policy
                  : 'open',
              allowFrom: Array.isArray((target.dm as Record<string, unknown>).allowFrom)
                ? ((target.dm as Record<string, unknown>).allowFrom as unknown[]).filter(
                    (item): item is string => typeof item === 'string',
                  )
                : [],
            }
          : {
              enabled: true,
              policy: 'open',
              allowFrom: [],
            },
    } as ChannelConfigMap[TName];
  }
  if (name === 'qq') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      appId: typeof target.appId === 'string' ? target.appId : '',
      secret: typeof target.secret === 'string' ? target.secret : '',
      msgFormat: target.msgFormat === 'markdown' ? 'markdown' : 'plain',
    } as ChannelConfigMap[TName];
  }
  if (name === 'wecom') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      botId: typeof target.botId === 'string' ? target.botId : '',
      secret: typeof target.secret === 'string' ? target.secret : '',
      welcomeMessage: typeof target.welcomeMessage === 'string' ? target.welcomeMessage : '',
    } as ChannelConfigMap[TName];
  }
  if (name === 'matrix') {
    return {
      enabled: target.enabled,
      allowFrom: [...target.allowFrom],
      homeserver: typeof target.homeserver === 'string' ? target.homeserver : 'https://matrix.org',
      accessToken: typeof target.accessToken === 'string' ? target.accessToken : '',
      userId: typeof target.userId === 'string' ? target.userId : '',
      deviceId: typeof target.deviceId === 'string' ? target.deviceId : '',
      e2eeEnabled: typeof target.e2eeEnabled === 'boolean' ? target.e2eeEnabled : true,
      syncStopGraceSeconds: typeof target.syncStopGraceSeconds === 'number' ? target.syncStopGraceSeconds : 2,
      maxMediaBytes: typeof target.maxMediaBytes === 'number' ? target.maxMediaBytes : 20 * 1024 * 1024,
      groupPolicy:
        target.groupPolicy === 'mention' || target.groupPolicy === 'allowlist' ? target.groupPolicy : 'open',
      groupAllowFrom: Array.isArray(target.groupAllowFrom)
        ? target.groupAllowFrom.filter((item) => typeof item === 'string')
        : [],
      allowRoomMentions: typeof target.allowRoomMentions === 'boolean' ? target.allowRoomMentions : false,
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

/**
 * 从配置对象中提取插件通道原始配置。
 *
 * 说明：
 * 1. 插件通道不走内置 schema 精细映射，直接保留原始字段。
 * 2. 这里仍补齐 `enabled/allowFrom`，让基类权限语义保持一致。
 */
export function getRawChannelConfig(config: NanobotConfig, name: string): PluginChannelConfig {
  const channels = config.channels as Record<string, unknown>;
  const target = channels[name];
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    return {
      enabled: false,
      allowFrom: [],
    };
  }

  const record = target as Record<string, unknown>;
  return {
    ...record,
    enabled: typeof record.enabled === 'boolean' ? record.enabled : false,
    allowFrom: Array.isArray(record.allowFrom) ? record.allowFrom.filter((item): item is string => typeof item === 'string') : [],
  };
}
