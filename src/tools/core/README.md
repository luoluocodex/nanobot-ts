# src/tools/core

## 目录职责
`core` 目录定义工具系统的基础协议与运行时结构。

## 核心功能
- 定义 `AgentTool`、`ToolDefinition`、`ToolExecutionContext`、`ToolExecutionResult`。
- 定义 `message/spawn` 的上下文回调协议（出站消息与后台任务触发）。
- 定义标准工具错误结构。
- 实现 `ToolRegistry` 统一注册与执行分发。
- 实现 `validator.ts`，对齐上游 `validate_params` 的 JSON Schema 参数校验语义。

## 关键类与函数
- `ToolRegistry`
- `createToolError()`
- `validateToolParameters()`

## Keywords
tool interfaces, tool context, tool result, tool error, message callback, spawn callback, registry
