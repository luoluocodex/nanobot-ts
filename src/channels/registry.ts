import { createDefaultConfig, type NanobotConfig } from '../config/schema.js';
import { getChannelConfig, getRawChannelConfig, type BuiltinChannelName } from './types.js';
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
  defaultConfig?: () => Record<string, unknown>;
}

interface ChannelRegistryEntry {
  name: string;
  displayName: string;
  source: 'builtin' | 'plugin';
  create: (config: NanobotConfig) => BaseChannelAdapter;
  ctor: ChannelAdapterConstructor;
  defaultConfig: () => Record<string, unknown>;
}

const BUILTIN_CHANNEL_NAMES: BuiltinChannelName[] = [
  'telegram',
  'discord',
  'feishu',
  'whatsapp',
  'mochat',
  'dingtalk',
  'slack',
  'qq',
  'wecom',
  'matrix',
  'email',
];

const CHANNEL_REGISTRY = new Map<string, ChannelRegistryEntry>();

function cloneDefaultConfig(value: Record<string, unknown>): Record<string, unknown> {
  return structuredClone(value);
}

function cloneDefaultConfigRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return structuredClone(value) as Record<string, unknown>;
}

function registerBuiltinChannel(
  name: BuiltinChannelName,
  displayName: string,
  ctor: ChannelAdapterConstructor,
): void {
  CHANNEL_REGISTRY.set(name, {
    name,
    displayName,
    source: 'builtin',
    create: (config) => new ctor(getChannelConfig(config, name)),
    ctor,
    // 内置通道默认配置仍以 schema 为准，这里只做对象克隆，避免注册表调用方意外共享引用。
    defaultConfig: () => cloneDefaultConfigRecord(getChannelConfig(createDefaultConfig(), name)),
  });
}

registerBuiltinChannel('telegram', 'Telegram', TelegramChannel as ChannelAdapterConstructor);
registerBuiltinChannel('discord', 'Discord', DiscordChannel as ChannelAdapterConstructor);
registerBuiltinChannel('feishu', 'Feishu', FeishuChannel as ChannelAdapterConstructor);
registerBuiltinChannel('whatsapp', 'WhatsApp', WhatsAppChannel as ChannelAdapterConstructor);
registerBuiltinChannel('mochat', 'Mochat', MochatChannel as ChannelAdapterConstructor);
registerBuiltinChannel('dingtalk', 'DingTalk', DingTalkChannel as ChannelAdapterConstructor);
registerBuiltinChannel('slack', 'Slack', SlackChannel as ChannelAdapterConstructor);
registerBuiltinChannel('qq', 'QQ', QQChannel as ChannelAdapterConstructor);
registerBuiltinChannel('wecom', 'WeCom', WecomChannel as ChannelAdapterConstructor);
registerBuiltinChannel('matrix', 'Matrix', MatrixChannel as ChannelAdapterConstructor);
registerBuiltinChannel('email', 'Email', EmailChannel as ChannelAdapterConstructor);

/**
 * 注册插件通道。
 *
 * 说明：
 * 1. TS 侧不做 Python `entry_points` 扫描，而是提供显式注册 hook。
 * 2. 返回 unregister，便于测试或运行时卸载。
 */
export function registerChannelAdapter(options: {
  name: string;
  displayName: string;
  ctor: ChannelAdapterConstructor;
  defaultConfig?: () => Record<string, unknown>;
}): () => void {
  CHANNEL_REGISTRY.set(options.name, {
    name: options.name,
    displayName: options.displayName,
    source: 'plugin',
    create: (config) => new options.ctor(getRawChannelConfig(config, options.name)),
    ctor: options.ctor,
    defaultConfig:
      options.defaultConfig ??
      (() => cloneDefaultConfigRecord(options.ctor.defaultConfig?.() ?? { enabled: false, allowFrom: [] })),
  });
  return () => {
    CHANNEL_REGISTRY.delete(options.name);
  };
}

/**
 * 返回全部可发现通道名称。
 */
export function discoverChannelNames(): string[] {
  return [...CHANNEL_REGISTRY.keys()];
}

/**
 * 返回全部可发现通道构造器。
 */
export function discoverAll(): Record<string, ChannelAdapterConstructor> {
  return Object.fromEntries([...CHANNEL_REGISTRY.entries()].map(([name, entry]) => [name, entry.ctor]));
}

/**
 * 返回内置通道名称集合。
 */
export function discoverBuiltinChannelNames(): BuiltinChannelName[] {
  return [...BUILTIN_CHANNEL_NAMES];
}

/**
 * 返回注册表条目摘要。
 */
export function getChannelRegistryEntries(): Array<{
  name: string;
  displayName: string;
  source: 'builtin' | 'plugin';
  defaultConfig: Record<string, unknown>;
}> {
  return [...CHANNEL_REGISTRY.values()].map((entry) => ({
    name: entry.name,
    displayName: entry.displayName,
    source: entry.source,
    defaultConfig: entry.defaultConfig(),
  }));
}

/**
 * 返回通道显示名。
 */
export function getChannelDisplayName(name: string): string {
  return CHANNEL_REGISTRY.get(name)?.displayName ?? name;
}

/**
 * 加载通道构造函数。
 */
export function loadChannelClass(name: string): ChannelAdapterConstructor {
  const entry = CHANNEL_REGISTRY.get(name);
  if (!entry) {
    throw new Error(`unknown_channel:${name}`);
  }
  return entry.ctor;
}

/**
 * 根据配置实例化通道适配器。
 */
export function createChannelAdapter(config: NanobotConfig, name: string): BaseChannelAdapter {
  const entry = CHANNEL_REGISTRY.get(name);
  if (!entry) {
    throw new Error(`unknown_channel:${name}`);
  }
  return entry.create(config);
}
