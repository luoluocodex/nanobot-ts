export { ChannelManager } from './manager.js';
export { BaseChannelAdapter } from './base.js';
export {
  createChannelAdapter,
  discoverAll,
  discoverBuiltinChannelNames,
  discoverChannelNames,
  getChannelDisplayName,
  getChannelRegistryEntries,
  loadChannelClass,
  registerChannelAdapter,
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
  BuiltinChannelName,
  ChannelName,
  ChannelInboundPayload,
  ChannelMediaItem,
  ChannelAgentProcessor,
  ChannelStatus,
} from './types.js';
