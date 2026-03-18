import { z } from 'zod';

const ProviderConfigSchema = z
  .object({
    apiKey: z.string().default(''),
    apiBase: z.string().nullable().optional(),
    extraHeaders: z.record(z.string()).nullable().optional(),
  })
  .passthrough();

const GeminiProviderConfigSchema = ProviderConfigSchema.extend({
  project: z.string().default(''),
  location: z.string().default('us-central1'),
}).passthrough();

const ChannelBasicSchema = z
  .object({
    enabled: z.boolean().default(false),
    allowFrom: z.array(z.string()).default([]),
  })
  .passthrough();

const MochatMentionConfigSchema = z
  .object({
    requireInGroups: z.boolean().default(false),
  })
  .passthrough();

const MochatGroupRuleSchema = z
  .object({
    requireMention: z.boolean().default(false),
  })
  .passthrough();

const SlackDmConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    policy: z.string().default('open'),
    allowFrom: z.array(z.string()).default([]),
  })
  .passthrough();

const MatrixConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    homeserver: z.string().default('https://matrix.org'),
    accessToken: z.string().default(''),
    userId: z.string().default(''),
    deviceId: z.string().default(''),
    e2eeEnabled: z.boolean().default(true),
    syncStopGraceSeconds: z.number().int().default(2),
    maxMediaBytes: z.number().int().default(20 * 1024 * 1024),
    allowFrom: z.array(z.string()).default([]),
    groupPolicy: z.enum(['open', 'mention', 'allowlist']).default('open'),
    groupAllowFrom: z.array(z.string()).default([]),
    allowRoomMentions: z.boolean().default(false),
  })
  .passthrough();

const McpServerConfigSchema = z
  .object({
    type: z.enum(['stdio', 'sse', 'streamableHttp']).nullable().optional(),
    command: z.string().default(''),
    args: z.array(z.string()).default([]),
    env: z.record(z.string()).default({}),
    url: z.string().default(''),
    headers: z.record(z.string()).default({}),
    toolTimeout: z.number().int().default(30),
    enabledTools: z.array(z.string()).default(['*']),
  })
  .passthrough();

const AgentsDefaultsSchema = z
  .object({
    workspace: z.string().default('~/.nanobot/workspace'),
    model: z.string().default('anthropic/claude-opus-4-5'),
    provider: z.string().default('auto'),
    maxTokens: z.number().int().default(8192),
    contextWindowTokens: z.number().int().default(65_536),
    temperature: z.number().default(0.1),
    maxToolIterations: z.number().int().default(40),
    // 兼容旧配置中的 memoryWindow；新模板不再输出该字段。
    memoryWindow: z.number().int().nullable().optional(),
    reasoningEffort: z.string().nullable().default(null),
  })
  .passthrough();

const NanobotConfigSchema = z
  .object({
    agents: z
      .object({
        defaults: AgentsDefaultsSchema.default({}),
      })
      .passthrough()
      .default({}),
    channels: z
      .object({
        sendProgress: z.boolean().default(true),
        sendToolHints: z.boolean().default(false),
        whatsapp: ChannelBasicSchema.extend({
          bridgeUrl: z.string().default('ws://localhost:3001'),
          bridgeToken: z.string().default(''),
        }).default({}),
        telegram: ChannelBasicSchema.extend({
          token: z.string().default(''),
          proxy: z.string().nullable().optional(),
          replyToMessage: z.boolean().default(false),
          groupPolicy: z.enum(['open', 'mention']).default('mention'),
        }).default({}),
        discord: ChannelBasicSchema.extend({
          token: z.string().default(''),
          gatewayUrl: z.string().default('wss://gateway.discord.gg/?v=10&encoding=json'),
          intents: z.number().int().default(37377),
          groupPolicy: z.enum(['mention', 'open']).default('mention'),
        }).default({}),
        feishu: ChannelBasicSchema.extend({
          appId: z.string().default(''),
          appSecret: z.string().default(''),
          encryptKey: z.string().default(''),
          verificationToken: z.string().default(''),
          reactEmoji: z.string().default('THUMBSUP'),
          groupPolicy: z.enum(['open', 'mention']).default('mention'),
          replyToMessage: z.boolean().default(false),
        }).default({}),
        mochat: ChannelBasicSchema.extend({
          baseUrl: z.string().default('https://mochat.io'),
          socketUrl: z.string().default(''),
          socketPath: z.string().default('/socket.io'),
          socketDisableMsgpack: z.boolean().default(false),
          socketReconnectDelayMs: z.number().int().default(1000),
          socketMaxReconnectDelayMs: z.number().int().default(10000),
          socketConnectTimeoutMs: z.number().int().default(10000),
          refreshIntervalMs: z.number().int().default(30000),
          watchTimeoutMs: z.number().int().default(25000),
          watchLimit: z.number().int().default(100),
          retryDelayMs: z.number().int().default(500),
          maxRetryAttempts: z.number().int().default(0),
          clawToken: z.string().default(''),
          agentUserId: z.string().default(''),
          sessions: z.array(z.string()).default([]),
          panels: z.array(z.string()).default([]),
          mention: MochatMentionConfigSchema.default({}),
          groups: z.record(MochatGroupRuleSchema).default({}),
          replyDelayMode: z.string().default('non-mention'),
          replyDelayMs: z.number().int().default(120000),
        }).default({}),
        dingtalk: ChannelBasicSchema.extend({
          clientId: z.string().default(''),
          clientSecret: z.string().default(''),
        }).default({}),
        slack: ChannelBasicSchema.extend({
          mode: z.string().default('socket'),
          webhookPath: z.string().default('/slack/events'),
          botToken: z.string().default(''),
          appToken: z.string().default(''),
          userTokenReadOnly: z.boolean().default(true),
          replyInThread: z.boolean().default(true),
          reactEmoji: z.string().default('eyes'),
          doneEmoji: z.string().default('white_check_mark'),
          groupPolicy: z.string().default('mention'),
          groupAllowFrom: z.array(z.string()).default([]),
          dm: SlackDmConfigSchema.default({}),
        }).default({}),
        qq: ChannelBasicSchema.extend({
          appId: z.string().default(''),
          secret: z.string().default(''),
          msgFormat: z.enum(['plain', 'markdown']).default('plain'),
        }).default({}),
        wecom: ChannelBasicSchema.extend({
          botId: z.string().default(''),
          secret: z.string().default(''),
          welcomeMessage: z.string().default(''),
        }).default({}),
        matrix: MatrixConfigSchema.default({}),
        email: ChannelBasicSchema.extend({
          consentGranted: z.boolean().default(false),
          imapHost: z.string().default(''),
          imapPort: z.number().int().default(993),
          imapUsername: z.string().default(''),
          imapPassword: z.string().default(''),
          imapMailbox: z.string().default('INBOX'),
          imapUseSsl: z.boolean().default(true),
          smtpHost: z.string().default(''),
          smtpPort: z.number().int().default(587),
          smtpUsername: z.string().default(''),
          smtpPassword: z.string().default(''),
          smtpUseTls: z.boolean().default(true),
          smtpUseSsl: z.boolean().default(false),
          fromAddress: z.string().default(''),
          autoReplyEnabled: z.boolean().default(true),
          pollIntervalSeconds: z.number().int().default(30),
          markSeen: z.boolean().default(true),
          maxBodyChars: z.number().int().default(12000),
          subjectPrefix: z.string().default('Re: '),
        }).default({}),
      })
      .passthrough()
      .default({}),
    providers: z
      .object({
        custom: ProviderConfigSchema.default({}),
        azureOpenai: ProviderConfigSchema.default({}),
        anthropic: ProviderConfigSchema.default({}),
        openai: ProviderConfigSchema.default({}),
        openrouter: ProviderConfigSchema.default({}),
        volcengine: ProviderConfigSchema.default({}),
        volcengineCodingPlan: ProviderConfigSchema.default({}),
        byteplus: ProviderConfigSchema.default({}),
        byteplusCodingPlan: ProviderConfigSchema.default({}),
        deepseek: ProviderConfigSchema.default({}),
        groq: ProviderConfigSchema.default({}),
        zhipu: ProviderConfigSchema.default({}),
        dashscope: ProviderConfigSchema.default({}),
        vllm: ProviderConfigSchema.default({}),
        ollama: ProviderConfigSchema.default({}),
        gemini: GeminiProviderConfigSchema.default({}),
        moonshot: ProviderConfigSchema.default({}),
        minimax: ProviderConfigSchema.default({}),
        aihubmix: ProviderConfigSchema.default({}),
        siliconflow: ProviderConfigSchema.default({}),
        openaiCodex: ProviderConfigSchema.default({}),
        githubCopilot: ProviderConfigSchema.default({}),
      })
      .passthrough()
      .default({}),
    gateway: z
      .object({
        host: z.string().default('0.0.0.0'),
        port: z.number().int().default(18790),
        heartbeat: z
          .object({
            enabled: z.boolean().default(true),
            intervalS: z.number().int().default(30 * 60),
          })
          .passthrough()
          .default({}),
      })
      .passthrough()
      .default({}),
    tools: z
      .object({
        web: z
          .object({
            proxy: z.string().nullable().default(null),
            search: z
              .object({
                provider: z.string().default('brave'),
                apiKey: z.string().default(''),
                baseUrl: z.string().default(''),
                maxResults: z.number().int().default(5),
              })
              .passthrough()
              .default({}),
          })
          .passthrough()
          .default({}),
        exec: z
          .object({
            timeout: z.number().int().default(60),
            pathAppend: z.string().default(''),
          })
          .passthrough()
          .default({}),
        restrictToWorkspace: z.boolean().default(false),
        mcpServers: z.record(McpServerConfigSchema).default({}),
      })
      .passthrough()
      .default({}),
  })
  .passthrough();

/**
 * NanoBot 配置对象类型（camelCase）。
 */
export type NanobotConfig = z.infer<typeof NanobotConfigSchema>;

/**
 * 生成默认配置。
 */
export function createDefaultConfig(): NanobotConfig {
  return NanobotConfigSchema.parse({});
}

/**
 * 解析并校验配置对象，返回补齐默认值后的结果。
 */
export function parseConfig(input: unknown): NanobotConfig {
  return NanobotConfigSchema.parse(input);
}
