# src/bus

## 目录职责
`bus` 目录提供统一消息协议与发布订阅机制，作为通道与 agent 的解耦层。

## 核心功能
- 定义标准 `InboundMessage` 与 `OutboundMessage`。
- `OutboundMessage` 支持可选 `media` 路径数组，供 Matrix 等通道在发送阶段上传附件。
- 提供 `MessageBus` 处理入站/出站事件订阅与发布。
- 提供 `toSessionKey()` 统一会话 key 推导。

## 关键类与函数
- `MessageBus`
- `toSessionKey()`

## Keywords
message bus, inbound message, outbound message, session key, pub-sub
