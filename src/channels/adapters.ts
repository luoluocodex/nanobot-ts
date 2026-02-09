import type { ChannelConfig } from './types.js';
import { BaseChannelAdapter } from './base.js';

/**
 * Telegram 通道适配器。
 */
export class TelegramChannelAdapter extends BaseChannelAdapter {
  constructor(config: ChannelConfig) {
    super('telegram', config);
  }
}

/**
 * Discord 通道适配器。
 */
export class DiscordChannelAdapter extends BaseChannelAdapter {
  constructor(config: ChannelConfig) {
    super('discord', config);
  }
}

/**
 * Feishu 通道适配器。
 */
export class FeishuChannelAdapter extends BaseChannelAdapter {
  constructor(config: ChannelConfig) {
    super('feishu', config);
  }
}

/**
 * WhatsApp 通道适配器。
 */
export class WhatsAppChannelAdapter extends BaseChannelAdapter {
  constructor(config: ChannelConfig) {
    super('whatsapp', config);
  }
}

/**
 * DingTalk 通道适配器。
 */
export class DingTalkChannelAdapter extends BaseChannelAdapter {
  constructor(config: ChannelConfig) {
    super('dingtalk', config);
  }
}

/**
 * Email 通道适配器。
 */
export class EmailChannelAdapter extends BaseChannelAdapter {
  constructor(config: ChannelConfig) {
    super('email', config);
  }
}
