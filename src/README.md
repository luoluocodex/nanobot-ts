# src

## 目录职责
`src` 是 nanobot-ts 的核心源码目录，承载 CLI、配置、agent、tools、会话、定时任务、通道与 Provider 等模块实现。

## 核心功能
- 提供 `nanobot` 命令入口与子命令装配。
- 维护配置加载、迁移、环境变量覆盖与持久化。
- 提供上游兼容的数据层（`sessions/*.jsonl`、`cron/jobs.json`）。
- 提供 OpenAI-compatible Provider 解析能力。
- 提供 AgentLoop + Tools 执行闭环。

## 关键模块
- `cli/`：命令行入口与命令注册。
- `config/`：配置 schema 与 loader。
- `providers/`：provider 解析与 OpenAI-compatible 客户端。
- `agent/`：AgentLoop 与工具调用闭环。
- `tools/`：工具注册与实现。
- `session/`：会话 JSONL 持久化。
- `cron/`：定时任务存储与管理。

## Keywords
nanobot-ts, cli, config, providers, agent loop, tools, session, cron, compatibility, typescript
