# src/agent

## 目录职责
`agent` 目录实现 Agent 主循环与消息编排逻辑，是 LLM 与工具执行之间的核心闭环。

## 核心功能
- 执行 `messages -> LLM -> tool_calls -> tools -> LLM` 迭代流程。
- 结合会话存储持久化用户消息、assistant tool_call 回合、工具结果与最终回复。
- 通过 `LiteLLMProvider.chatWithRetry()` 对瞬态 provider 错误执行指数退避重试。
- provider 默认 generation 参数已下沉到 `LiteLLMProvider.generation`，避免 loop/system-announce/memory 重复透传。
- 通过 `ContextBuilder` 统一组装 system prompt、bootstrap 文件、平台策略与记忆上下文；当前回合的动态时间/通道元数据会注入到 user message，避免破坏 system prompt cache。
- 通过 `MemoryStore` 维护 `MEMORY.md`、`HISTORY.md` 与每日记忆文件。
- 通过 `MemoryConsolidator` 按 `contextWindowTokens` 估算 prompt 大小，并在 user turn 边界执行归档；归档时显式要求模型调用 `save_memory`，若 provider 不支持强制 `toolChoice` 则自动回退到 `auto`。
- 通过 `SkillsLoader` 枚举与加载技能文档（支持 always 技能与摘要模式）。
- 默认工具注册会把内置技能目录以只读方式放给 `read_file`，并把 `tools.web.search`/`tools.web.proxy` 配置透传给 Web 工具。
- 提供 `spawn` 后台子任务路径，并通过 `SubagentManager` 管理生命周期与异步回传。
- 子任务完成后按 system-announce 语义触发主代理总结，再回传用户会话。
- `processDirect()` 现带全局串行锁和 session 级 active task 跟踪，`/stop` 可取消当前 session 的前台任务与后台 subagent，`/restart` 会显式复用当前 Node 入口脚本触发进程级重启。
- `processDirect()` 还支持 `/new` 清空当前 session，并把未归档消息放到后台归档；`close()` 会在 CLI/gateway 退出前收口这些后台任务。

## 关键类与类型
- `AgentLoop`
- `SubagentManager`
- `ContextBuilder`
- `MemoryStore`
- `MemoryConsolidator`
- `SkillsLoader`
- 类型：`AgentLoopOptions`、`AgentLoopResult`、`AgentToolCallTrace`

## Keywords
agent loop, context builder, memory store, memory consolidator, save_memory, token window, provider retry, builtin skills dir, web search config, tool calling, orchestration, session persistence, subagent spawn, system announce, task cancel, stop command, restart command
