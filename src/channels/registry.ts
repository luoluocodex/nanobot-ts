import type { NanobotConfig } from '../config/schema.js';
import { getChannelConfig, type ChannelName } from './types.js';
import { DingTalkChannel } from './dingtalk.js';
import { DiscordChannel } from './discord.js';
import { EmailChannel } from './email.js';
import { FeishuChannel } from './feishu.js';
import { MatrixChannel } from './matrix.js';
import { MochatChannel } from './mochat.js';
import { QQChannel } from './qq.js';
import { SlackChannel } from './slack.js';
import { TelegramChannel } from './telegram.js';
import { WecomChannel } from './wecom.js';
import { WhatsAppChannel } from './whatsapp.js';
import type { BaseChannelAdapter } from './base.js';

/**
 * 通道构造函数接口。
 *
 * 说明：
 * 1. TypeScript 运行时不适合像 Python 一样直接扫描包目录。
 * 2. 因此这里用显式注册表模拟上游 `registry.py` 的“统一发现入口”语义。
 */
export interface ChannelAdapterConstructor {
  new (config: unknown): BaseChannelAdapter;
}

interface ChannelRegistryEntry {
  displayName: string;
  create: (config: NanobotConfig) => BaseChannelAdapter;
  ctor: ChannelAdapterConstructor;
}

const CHANNEL_REGISTRY: Record<ChannelName, ChannelRegistryEntry> = {
  telegram: {
    displayName: 'Telegram',
    create: (config) => new TelegramChannel(getChannelConfig(config, 'telegram')),
    ctor: TelegramChannel as ChannelAdapterConstructor,
  },
  discord: {
    displayName: 'Discord',
    create: (config) => new DiscordChannel(getChannelConfig(config, 'discord')),
    ctor: DiscordChannel as ChannelAdapterConstructor,
  },
  feishu: {
    displayName: 'Feishu',
    create: (config) => new FeishuChannel(getChannelConfig(config, 'feishu')),
    ctor: FeishuChannel as ChannelAdapterConstructor,
  },
  whatsapp: {
    displayName: 'WhatsApp',
    create: (config) => new WhatsAppChannel(getChannelConfig(config, 'whatsapp')),
    ctor: WhatsAppChannel as ChannelAdapterConstructor,
  },
  mochat: {
    displayName: 'Mochat',
    create: (config) => new MochatChannel(getChannelConfig(config, 'mochat')),
    ctor: MochatChannel as ChannelAdapterConstructor,
  },
  dingtalk: {
    displayName: 'DingTalk',
    create: (config) => new DingTalkChannel(getChannelConfig(config, 'dingtalk')),
    ctor: DingTalkChannel as ChannelAdapterConstructor,
  },
  slack: {
    displayName: 'Slack',
    create: (config) => new SlackChannel(getChannelConfig(config, 'slack')),
    ctor: SlackChannel as ChannelAdapterConstructor,
  },
  qq: {
    displayName: 'QQ',
    create: (config) => new QQChannel(getChannelConfig(config, 'qq')),
    ctor: QQChannel as ChannelAdapterConstructor,
  },
  wecom: {
    displayName: 'WeCom',
    create: (config) => new WecomChannel(getChannelConfig(config, 'wecom')),
    ctor: WecomChannel as ChannelAdapterConstructor,
  },
  matrix: {
    displayName: 'Matrix',
    create: (config) => new MatrixChannel(getChannelConfig(config, 'matrix')),
    ctor: MatrixChannel as ChannelAdapterConstructor,
  },
  email: {
    displayName: 'Email',
    create: (config) => new EmailChannel(getChannelConfig(config, 'email')),
    ctor: EmailChannel as ChannelAdapterConstructor,
  },
};

/**
 * 返回全部可发现通道名称。
 */
export function discoverChannelNames(): ChannelName[] {
  return Object.keys(CHANNEL_REGISTRY) as ChannelName[];
}

/**
 * 返回通道显示名。
 */
export function getChannelDisplayName(name: ChannelName): string {
  return CHANNEL_REGISTRY[name].displayName;
}

/**
 * 加载通道构造函数。
 */
export function loadChannelClass(name: ChannelName): ChannelAdapterConstructor {
  return CHANNEL_REGISTRY[name].ctor;
}

/**
 * 根据配置实例化通道适配器。
 */
export function createChannelAdapter(config: NanobotConfig, name: ChannelName): BaseChannelAdapter {
  return CHANNEL_REGISTRY[name].create(config);
}
