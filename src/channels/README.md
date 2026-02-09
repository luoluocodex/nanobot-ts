# src/channels

## 目录职责
`channels` 目录实现 Telegram/Discord/Feishu/WhatsApp 四通道接入，并统一通过 `bus` 与 `agent` 交互。

## 核心功能
- 定义通道适配器基类与四通道适配器。
- 通过 `ChannelManager` 统一处理入站、allowFrom 校验、sessionKey 构建、出站分发。
- 统一收敛为“收消息 -> agent -> 回消息”闭环。

## 关键类与函数
- `ChannelManager`
- `BaseChannelAdapter`
- `TelegramChannelAdapter` / `DiscordChannelAdapter` / `FeishuChannelAdapter` / `WhatsAppChannelAdapter`
- `getChannelConfig()`

## Keywords
telegram, discord, feishu, whatsapp, allowFrom, channel manager, inbound outbound
