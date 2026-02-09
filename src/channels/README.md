# src/channels

## 目录职责
`channels` 目录用于接入 Telegram/Discord/Feishu/WhatsApp 通道。当前阶段为占位实现。

## 核心功能
- 预留通道适配器实现位置。
- 后续统一接入 `bus`，避免直接耦合 agent/provider。

## 关键函数
- `channelsModuleStatus()`：返回当前模块阶段状态。

## Keywords
telegram, discord, feishu, whatsapp, adapter, channel gateway
