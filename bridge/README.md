# bridge

## 目录职责
`bridge` 目录提供与上游同名的 WhatsApp Bridge 独立运行时（Node.js 22）。

## 核心功能
- 通过 Baileys 建立 WhatsApp Web 连接。
- 通过 WebSocket 与 NanoBot 主进程通信（消息转发/状态上报/发送指令）。
- Bridge 仅监听 `127.0.0.1`，支持可选 `BRIDGE_TOKEN` 鉴权握手。
- 提供独立构建与运行入口。

## 关键文件
- `src/index.ts`
- `src/server.ts`
- `src/whatsapp.ts`
- `src/types.d.ts`

## Keywords
whatsapp bridge, baileys, websocket, runtime wrapper
