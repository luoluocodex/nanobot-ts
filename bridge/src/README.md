# bridge/src

## 目录职责
`bridge/src` 目录实现 WhatsApp Bridge 的运行时代码，与上游 `bridge/src` 文件结构保持 1:1 对齐。

## 核心功能
- `index.ts`：进程入口与生命周期管理。
- `server.ts`：WebSocket server，负责 Python/TS 主进程通信（localhost 绑定 + token 鉴权）。
- `whatsapp.ts`：Baileys 客户端封装，负责 WhatsApp 入站/出站。
- `types.d.ts`：第三方类型补充声明。

## Keywords
bridge entrypoint, websocket server, whatsapp client, baileys adapter
