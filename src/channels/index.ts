export { ChannelManager } from './manager.js';
export { BaseChannelAdapter } from './base.js';
export {
  createChannelAdapter,
  discoverChannelNames,
  getChannelDisplayName,
  loadChannelClass,
  type ChannelAdapterConstructor,
} from './registry.js';
export {
  TelegramChannel,
  DiscordChannel,
  FeishuChannel,
  WhatsAppChannel,
  MochatChannel,
  DingTalkChannel,
  SlackChannel,
  QQChannel,
  WecomChannel,
  MatrixChannel,
  EmailChannel,
} from './adapters.js';
export type {
  ChannelName,
  ChannelInboundPayload,
  ChannelMediaItem,
  ChannelAgentProcessor,
  ChannelStatus,
} from './types.js';
