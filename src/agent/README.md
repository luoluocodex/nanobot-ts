# src/agent

## 目录职责
`agent` 目录实现 Agent 主循环与消息编排逻辑，是 LLM 与工具执行之间的核心闭环。

## 核心功能
- 执行 `messages -> LLM -> tool_calls -> tools -> LLM` 迭代流程。
- 结合会话存储持久化用户消息、工具执行结果与最终回复。
- 按 `maxToolIterations` 控制工具调用循环上限。
- 提供 `spawn` 后台子任务路径，并通过 `SubagentManager` 管理生命周期与异步回传。
- 子任务完成后按 system-announce 语义触发主代理总结，再回传用户会话。

## 关键类与类型
- `AgentLoop`
- `SubagentManager`
- 类型：`AgentLoopOptions`、`AgentLoopResult`、`AgentToolCallTrace`

## Keywords
agent loop, tool calling, orchestration, session persistence, max tool iterations, subagent spawn, system announce
