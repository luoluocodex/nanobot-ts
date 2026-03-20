# src/cli

## 目录职责
`cli` 目录实现 `nanobot` 命令行入口与子命令注册。

## 核心功能
- 创建 CLI 主程序并注册命令。
- 提供 `onboard/agent/gateway/channels/plugins/cron/status` 命令入口。
- `agent` 命令接入 AgentLoop 和工具闭环执行，并在退出前收口后台任务。
- `gateway` 命令启动 WebSocket 网关，并接入 cron/heartbeat 运行时，关闭时会同步收口 AgentLoop。
- `channels` 命令接入多通道状态与模拟入站流程（含 `mochat/slack/qq`）。
- `plugins` 命令显示当前内置通道与已注册插件通道。
- `cron` 命令组提供 `list/add/remove/enable/run` 调度管理。

## 关键文件
- `index.ts`：CLI 入口，负责装配命令。
- `commands/`：各子命令实现。

## Keywords
commander, cli entry, agent command, gateway command, channels command, plugins command, cron command, command registry
