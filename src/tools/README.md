# src/tools

## 目录职责
`tools` 目录实现工具执行体系，包括工具接口、注册分发和具体工具实现。

## 核心功能
- 统一定义工具协议（definition/execute/result/error）。
- 提供 `ToolRegistry` 执行分发。
- 提供默认工具集：`filesystem`、`web`、`cron`、`shell`、`message`、`spawn`。
- MCP：已支持把已连接 session 包装成 `mcp_<server>_<tool>` 真实工具；仅有配置但未接上 session 时仍注册 `mcp_*_unavailable` 占位工具。
- `ToolExecutionContext` 现支持 `AbortSignal`，供 `/stop` 和长耗时工具协作式取消。

## 关键模块
- `core/`：工具接口、错误结构、注册器。
- `impl/`：具体工具实现。
- `factory.ts`：默认工具注册工厂。

## Keywords
tool registry, filesystem tool, web tool, cron tool, shell tool, message tool, spawn tool, mcp wrapper, abort signal, cancellation, safety
