# src/cli

## 目录职责
`cli` 目录实现 `nanobot` 命令行入口与子命令注册。

## 核心功能
- 创建 CLI 主程序并注册命令。
- 提供 `onboard/agent/gateway/channels/status` 命令入口。
- `status` 命令集成 provider 解析展示，便于 Phase 2 验收。

## 关键文件
- `index.ts`：CLI 入口，负责装配命令。
- `commands/`：各子命令实现。

## Keywords
commander, cli entry, command registry, status, provider resolution, nanobot command
