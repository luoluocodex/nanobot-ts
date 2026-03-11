# src/gateway

## 目录职责
`gateway` 目录实现网关协议与 WebSocket 事件桥接，负责把客户端消息转换为内部总线消息，并把内部出站消息回推给网关客户端。

## 核心功能
- 定义网关四类事件：`inbound_message`、`outbound_message`、`heartbeat`、`error`。
- 启动 WebSocket 服务并接入 `MessageBus`。
- 校验客户端入站 payload（含可选 `media` 字段），错误时返回统一错误契约（`code/type/message/details`）。
- 将 bus 的出站消息广播为网关 `outbound_message` 事件，并透传可选附件路径数组。
- 周期性发送 `heartbeat` 事件。

## 关键函数
- `GatewayServer.start()`：启动网关 WebSocket 服务并绑定 bus。
- `GatewayServer.stop()`：停止服务并释放定时器与监听器。
- `parseGatewayClientFrame()`：解析网关客户端原始帧。
- `parseGatewayInboundPayload()`：校验 inbound payload 必填字段并解析媒体项。

## Keywords
gateway, websocket, event bridge, inbound_message, outbound_message, heartbeat, error contract, media payload
