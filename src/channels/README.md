# src/channels

## 目录职责
`channels` 目录实现 Telegram/Discord/Feishu/WhatsApp/DingTalk/Email 通道接入，并统一通过 `bus` 与 `agent` 交互。

## 核心功能
- 定义通道适配器基类与六通道适配器。
- 通过 `ChannelManager` 统一处理入站、allowFrom 校验、sessionKey 构建、出站分发。
- 提供 `startAll()/stopAll()` 运行态生命周期，统一管理通道启停。
- 对 Telegram/Discord 入站媒体执行统一内容归一化（附件与语音转写标记）。
- 统一收敛为“收消息 -> agent -> 回消息”闭环。

## 关键类与函数
- `ChannelManager`
- `BaseChannelAdapter`
- `TelegramChannelAdapter` / `DiscordChannelAdapter` / `FeishuChannelAdapter` / `WhatsAppChannelAdapter`
- `DingTalkChannelAdapter` / `EmailChannelAdapter`
- `getChannelConfig()`

## Keywords
telegram, discord, feishu, whatsapp, dingtalk, email, media pipeline, allowFrom, channel manager, inbound outbound
