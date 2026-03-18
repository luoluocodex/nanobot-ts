# src

## 目录职责
`src` 是 nanobot-ts 的核心源码目录，承载 CLI、配置、agent、tools、通道、消息总线、会话、定时任务与 Provider 等模块实现。

## 核心功能
- 提供 `nanobot` 命令入口与子命令装配。
- 提供顶层 `index.ts` 统一导出入口（对齐上游 `nanobot/__init__.py` 语义）。
- 维护配置加载、迁移、环境变量覆盖与持久化。
- 提供上游兼容的数据层（`sessions/*.jsonl`、`cron/jobs.json`）。
- 提供 Provider 原生优先（OpenRouter/Anthropic/Gemini Vertex）+ OpenAI-compatible 兜底的解析与调用能力。
- 提供 AgentLoop + Tools（含 `message/spawn`）执行闭环。
- 提供跨工具复用的网络安全校验能力（`src/security`，用于 SSRF 与内部 URL 检测）。
- 提供内置技能目录与技能文档加载基础能力（`src/skills`）。
- 提供多通道接入与统一消息总线闭环。
- 提供 gateway WebSocket 事件桥接与心跳/错误事件协议。
- 提供 heartbeat runtime 周期唤醒与任务检查。

## 关键模块
- `cli/`：命令行入口与命令注册。
- `config/`：配置 schema 与 loader。
- `providers/`：provider 解析、原生 SDK 适配与 OpenAI-compatible 兜底。
- `agent/`：AgentLoop 与工具调用闭环。
- `skills/`：内置技能文档与辅助脚本。
- `tools/`：工具注册与实现。
- `security/`：网络安全校验与内部 URL 检测。
- `channels/`：多通道适配器与管理器。
- `bus/`：统一消息协议与事件总线。
- `gateway/`：WebSocket 网关事件桥接实现。
- `session/`：会话 JSONL 持久化。
- `cron/`：定时任务存储与管理。
- `heartbeat/`：周期唤醒与 HEARTBEAT.md 检查。

## Keywords
nanobot-ts, cli, config, providers, agent loop, skills, tools, security, channels, gateway websocket, message bus, session, cron, heartbeat
