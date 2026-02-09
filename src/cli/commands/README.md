# src/cli/commands

## 目录职责
`commands` 目录定义各 CLI 子命令行为与参数处理。

## 核心功能
- `onboard`：初始化配置与 workspace。
- `agent`：Agent 命令占位。
- `gateway`：网关命令占位。
- `channels`：通道命令占位。
- `status`：输出当前配置、workspace 与 provider 解析结果。

## 关键函数
- `registerOnboardCommand()`
- `registerAgentCommand()`
- `registerGatewayCommand()`
- `registerChannelsCommand()`
- `registerStatusCommand()`

## Keywords
command handlers, onboard, gateway, channels, status, provider resolve, commander actions
