# src/tools

## 目录职责
`tools` 目录实现工具执行体系，包括工具接口、注册分发和具体工具实现。

## 核心功能
- 统一定义工具协议（definition/execute/result/error）。
- 提供 `ToolRegistry` 执行分发。
- 提供默认工具集：`filesystem`、`web_search`、`web_fetch`、`cron`、`shell`、`message`、`spawn`。
- `cron` 列表结果现在同时保留结构化 `jobs[]` 数据和人类可读 `summary`，并补齐 schedule/state 的可读格式化辅助方法，方便直接对齐上游展示语义。
- `filesystem` 已补齐分页读取、精确编辑、递归列目录等上游新能力，并允许 `read_file` 只读访问内置技能目录。
- `web` 能力已按上游拆成 `web_search` 与 `web_fetch`；搜索支持 `brave/tavily/duckduckgo/searxng/jina`，抓取会先做 SSRF 目标校验，再优先走 Jina Reader 并在输出中标记不可信外部内容。
- `shell` 已补齐相对工作目录、单次超时覆盖与头尾截断输出，并会阻断包含内网/保留地址 URL 的命令。
- MCP：已支持把已连接 session 包装成 `mcp_<server>_<tool>` 真实工具，并支持 `enabledTools` 白名单过滤；仅有配置但未接上 session 时仍注册 `mcp_*_unavailable` 占位工具。
- `ToolExecutionContext` 现支持 `AbortSignal`，供 `/stop` 和长耗时工具协作式取消。

## 关键模块
- `core/`：工具接口、错误结构、注册器。
- `impl/`：具体工具实现。
- `factory.ts`：默认工具注册工厂。

## Keywords
tool registry, filesystem tool, paged read, file edit, recursive list, web search, web fetch, jina reader, shell tool, working directory, timeout override, message tool, spawn tool, mcp wrapper, enabled tools, abort signal, cancellation, safety
