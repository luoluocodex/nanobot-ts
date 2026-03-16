# src/tools/impl

## 目录职责
`impl` 目录包含具体工具实现，负责将模型 tool call 转换为实际执行。

## 核心功能
- `filesystem`：workspace 范围内读写/编辑/分页读取/递归列目录/存在性检查；`read_file` 可只读放行内置技能目录。
- `web`：拆分为 `WebSearchTool` 与 `WebFetchTool`；搜索支持多 provider，抓取支持 Jina Reader fallback，并保留 `WebTool` 兼容包装。
- `cron`：定时任务增删改查。
- `shell`：白名单命令执行（相对工作目录、单次超时、头尾截断输出、元字符拦截）。
- `message`：向当前会话或指定通道发送消息。
- `spawn`：创建后台子任务并异步回传结果。
- `mcp`：MCP 配置占位工具与已连接工具包装器，支持 `enabledTools` 过滤，未接入时返回显式错误。

## 关键类
- `FilesystemTool`
- `WebSearchTool`
- `WebFetchTool`
- `WebTool`
- `CronTool`
- `ShellTool`
- `MessageTool`
- `SpawnTool`
- `McpPlaceholderTool`

## Keywords
filesystem, read file, edit file, recursive list, web search, web fetch, jina fallback, cron jobs, shell allowlist, timeout override, working directory, message send, subagent spawn, mcp placeholder, enabled tools, workspace boundary
