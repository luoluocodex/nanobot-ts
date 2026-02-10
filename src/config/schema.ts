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

const AgentsDefaultsSchema = z
  .object({
    workspace: z.string().default('~/.nanobot/workspace'),
    model: z.string().default('anthropic/claude-opus-4-5'),
    maxTokens: z.number().int().default(8192),
    temperature: z.number().default(0.7),
    maxToolIterations: z.number().int().default(20),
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
        whatsapp: ChannelBasicSchema.extend({
          bridgeUrl: z.string().default('ws://localhost:3001'),
        }).default({}),
        telegram: ChannelBasicSchema.extend({
          token: z.string().default(''),
          proxy: z.string().nullable().optional(),
        }).default({}),
        discord: ChannelBasicSchema.extend({
          token: z.string().default(''),
          gatewayUrl: z.string().default('wss://gateway.discord.gg/?v=10&encoding=json'),
          intents: z.number().int().default(37377),
        }).default({}),
        feishu: ChannelBasicSchema.extend({
          appId: z.string().default(''),
          appSecret: z.string().default(''),
          encryptKey: z.string().default(''),
          verificationToken: z.string().default(''),
        }).default({}),
        dingtalk: ChannelBasicSchema.extend({
          clientId: z.string().default(''),
          clientSecret: z.string().default(''),
        }).default({}),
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
        anthropic: ProviderConfigSchema.default({}),
        openai: ProviderConfigSchema.default({}),
        openrouter: ProviderConfigSchema.default({}),
        volcengine: ProviderConfigSchema.default({}),
        deepseek: ProviderConfigSchema.default({}),
        doubao: ProviderConfigSchema.default({}),
        groq: ProviderConfigSchema.default({}),
        zhipu: ProviderConfigSchema.default({}),
        dashscope: ProviderConfigSchema.default({}),
        vllm: ProviderConfigSchema.default({}),
        gemini: GeminiProviderConfigSchema.default({}),
        moonshot: ProviderConfigSchema.default({}),
        aihubmix: ProviderConfigSchema.default({}),
      })
      .passthrough()
      .default({}),
    gateway: z
      .object({
        host: z.string().default('0.0.0.0'),
        port: z.number().int().default(18790),
      })
      .passthrough()
      .default({}),
    tools: z
      .object({
        web: z
          .object({
            search: z
              .object({
                apiKey: z.string().default(''),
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
          })
          .passthrough()
          .default({}),
        restrictToWorkspace: z.boolean().default(false),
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
