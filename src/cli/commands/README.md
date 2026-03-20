# src/cli/commands

## 目录职责
`commands` 目录定义各 CLI 子命令行为与参数处理。

## 核心功能
- `onboard`：初始化配置与 workspace。
- `agent`：运行 AgentLoop（单次与交互），支持 `/new` 重置与退出前后台任务收口。
- `gateway`：启动 WebSocket 网关并桥接 bus/channels/agent/cron/heartbeat；heartbeat 采用 provider 决策 + Agent 执行两阶段路径，关闭时会收口 AgentLoop。
- `channels status`：通过通道注册表动态查看多通道启用与 allowFrom 状态。
- `channels simulate`：按注册表支持列表模拟入站消息验证通道闭环（支持媒体 JSON，包含 `wecom`）。
- `plugins list`：列出内置通道与已注册插件通道，并显示启用状态。
- `provider login`：执行 OAuth provider 登录并写入兼容 token store。
- `cron`：管理调度任务（`list/add/remove/enable/run`）。
- `status`：输出当前配置、workspace 与 provider 解析结果。

## 关键函数
- `registerOnboardCommand()`
- `registerAgentCommand()`
- `registerGatewayCommand()`
- `registerChannelsCommand()`
- `registerPluginsCommand()`
- `registerProviderCommand()`
- `registerCronCommand()`
- `registerStatusCommand()`

## Keywords
command handlers, agent loop, gateway websocket, channels status, channels simulate, plugins list, channel registry, provider login, cron schedule, provider resolve
