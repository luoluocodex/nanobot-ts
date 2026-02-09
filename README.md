# nanobot-ts

`HKUDS/nanobot` 的 TypeScript 迁移工程。

## 1. 运行环境
- Node.js 22.x
- Linux 优先，支持 Docker

## 2. 上游一致性基线
- 上游仓库：`HKUDS/nanobot`
- 当前对齐基线（baseline）：`cbca6297d61b71039a6b9a3b6e9090fb98b02b60`
- 基线文件：`migration/baseline.json`
- 契约文件：`migration/api-compat.spec.yml`
- 覆盖映射：`migration/file-map.yml`

## 3. 上游功能一致性核对结论（2026-02-09）
以下结论基于对上游 Python 源码与本仓库 TS 源码逐项对照：

### 3.1 已对齐（当前实现）
- 配置结构与加载：
路径：`nanobot/config/schema.py`、`nanobot/config/loader.py` -> `src/config/schema.ts`、`src/config/loader.ts`
- Provider 核心解析与 OpenAI-compatible 路径（`/v1/chat/completions`）：
路径：`nanobot/providers/registry.py` -> `src/providers/registry.ts`、`src/providers/openai-compat-client.ts`
- Agent Loop 主闭环（messages -> tool_calls -> tools -> final）：
路径：`nanobot/agent/loop.py` -> `src/agent/loop.ts`
- 会话与 Cron 存储格式：
路径：`nanobot/session/manager.py`、`nanobot/cron/service.py` -> `src/session/manager.ts`、`src/cron/store.ts`
- 六通道统一总线接入契约与会话隔离：
路径：`nanobot/channels/*.py`、`nanobot/bus/*` -> `src/channels/*`、`src/bus/*`
- Gateway 事件契约：
路径：`bridge/*` + `nanobot/cli/commands.py(gateway)` -> `src/gateway/*`、`src/cli/commands/gateway.ts`
- Heartbeat 与 Cron 运行时语义：
路径：`nanobot/heartbeat/service.py`、`nanobot/cron/service.py` -> `src/heartbeat/service.ts`、`src/cron/service.ts`
- Agent 默认工具链补齐 `message/spawn`：
路径：`nanobot/agent/tools/message.py`、`nanobot/agent/tools/spawn.py` -> `src/tools/impl/message.ts`、`src/tools/impl/spawn.ts`
- Gateway 入站媒体字段贯通：
路径：`bridge/*` -> `src/gateway/types.ts`、`src/gateway/server.ts`、`src/channels/manager.ts`
- 通道真实发送链路（已落地）：
路径：`nanobot/channels/telegram.py`、`nanobot/channels/discord.py`、`nanobot/channels/feishu.py`、`nanobot/channels/whatsapp.py` -> `src/channels/telegram.ts`、`src/channels/discord.ts`、`src/channels/feishu.ts`、`src/channels/whatsapp.ts`
- 子代理管理器拆分（已落地）：
路径：`nanobot/agent/subagent.py` -> `src/agent/subagent.ts`

### 3.2 仍待补齐（Phase 6 持续项）
- Feishu WebSocket 长连接入站语义（当前为直连 OpenAPI 出站 + gateway 入站）。
- Telegram/Discord 真实 SDK 入站循环与媒体下载/转写全链路（当前媒体链路已在 gateway + manager 契约可用，SDK 入站仍待补齐）。
- DingTalk/Email 真实发送与入站运行时（当前为可追踪 fallback 发送入口）。
- Subagent 完成结果注入路径仍为 outbound-direct，尚未完全收敛到上游的 system inbound announce 语义。

### 3.3 差异文档与执行入口
- 白名单差异文档：`migration/allowlist-differences.md`
- 功能差异执行 Phase：`Nanobot_TS_Migration_Plan.md` -> `Phase 6：上游功能差异补齐`

## 4. 功能完成性测试检验方法（步骤 + 路径）

### 4.1 快速全量检查（本地）
```bash
npm ci
npm run typecheck
npm test
npm run build
```

### 4.2 兼容测试（按模块）
- 配置：`tests/compat/config.spec.ts`、`tests/compat/config-loader.spec.ts`
- Provider：`tests/compat/providers.spec.ts`
- Agent/Tools：`tests/compat/agent-loop.spec.ts`、`tests/compat/tools.spec.ts`
- Subagent：`tests/compat/subagent-manager.spec.ts`
- Session/Cron：`tests/compat/session.spec.ts`、`tests/compat/cron.spec.ts`
- Heartbeat：`tests/compat/heartbeat.spec.ts`
- Onboard：`tests/compat/onboard.spec.ts`
- Channels/Gateway：`tests/compat/channels.spec.ts`、`tests/compat/gateway.spec.ts`

执行：
```bash
npm test
```

### 4.3 发布回归（Linux + Docker）
脚本路径：
- `scripts/regression/linux-regression.sh`
- `scripts/regression/docker-regression.sh`

执行：
```bash
npm run regression:linux
npm run regression:docker
```

### 4.4 上游漂移检查（持续对齐）
脚本路径：
- `migration/scripts/check-upstream-drift.sh`
CI 路径：
- `.github/workflows/upstream-drift.yml`

执行：
```bash
npm run drift:check
```

### 4.5 运行态与容器检查
Docker 文件路径：
- `Dockerfile`
- `docker/Dockerfile`
- `docker/compose.runtime.yml`
- `docker/healthcheck.sh`

执行：
```bash
docker build -t nanobot-ts:latest -f Dockerfile .
docker run -d --name nanobot-ts \
  --restart unless-stopped \
  -p 18790:18790 \
  nanobot-ts:latest gateway --host 0.0.0.0 --port 18790
docker inspect --format '{{.State.Health.Status}}' nanobot-ts
docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' nanobot-ts
```

## 5. 常用命令
```bash
npm run regression:linux
npm run regression:docker
npm run drift:check
docker compose -f docker/compose.runtime.yml up -d --build
```
