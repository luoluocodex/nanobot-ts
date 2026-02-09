# src/cli/commands

## 目录职责
`commands` 目录定义各 CLI 子命令行为与参数处理。

## 核心功能
- `onboard`：初始化配置与 workspace。
- `agent`：运行 AgentLoop（单次与交互）。
- `gateway`：网关命令占位。
- `channels status`：查看四通道启用与 allowFrom 状态。
- `channels simulate`：模拟入站消息验证通道闭环。
- `status`：输出当前配置、workspace 与 provider 解析结果。

## 关键函数
- `registerOnboardCommand()`
- `registerAgentCommand()`
- `registerGatewayCommand()`
- `registerChannelsCommand()`
- `registerStatusCommand()`

## Keywords
command handlers, agent loop, channels status, channels simulate, provider resolve
