# src/tools

## 目录职责
`tools` 目录实现工具执行体系，包括工具接口、注册分发和具体工具实现。

## 核心功能
- 统一定义工具协议（definition/execute/result/error）。
- 提供 `ToolRegistry` 执行分发。
- 提供默认工具集：`filesystem`、`web`、`cron`、`shell`、`message`、`spawn`。
- 当检测到 `tools.mcpServers` 配置时，注册 `mcp_*_unavailable` 占位工具并返回显式错误。

## 关键模块
- `core/`：工具接口、错误结构、注册器。
- `impl/`：具体工具实现。
- `factory.ts`：默认工具注册工厂。

## Keywords
tool registry, filesystem tool, web tool, cron tool, shell tool, message tool, spawn tool, mcp placeholder, safety
