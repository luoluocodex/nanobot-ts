# src/config

## 目录职责
`config` 目录负责配置对象定义、校验、迁移与读写。

## 核心功能
- 定义与上游兼容的配置 schema（camelCase）。
- 覆盖新增配置：`channels.telegram.groupPolicy`、`channels.discord.groupPolicy`、`channels.feishu.groupPolicy/replyToMessage`、`channels.slack.doneEmoji`、`channels.sendProgress/sendToolHints`、`channels.mochat/slack/qq/matrix/wecom`、`channels.qq.msgFormat`、`providers.custom/azureOpenai/openaiCodex/githubCopilot/ollama/volcengineCodingPlan/byteplus/byteplusCodingPlan`、`agents.defaults.provider/reasoningEffort/contextWindowTokens`、`gateway.heartbeat`、`tools.web.proxy/search.*`、`tools.exec.pathAppend`、`tools.mcpServers.*.enabledTools`。
- 保留旧配置中的 `agents.defaults.memoryWindow` 兼容解析，但新模板不再输出该字段。
- 加载 `~/.nanobot/config.json` 并处理历史字段迁移，包括 `tools.web.tavilyApiKey`/`tools.web.searxngBaseUrl` 到 `tools.web.search.*` 的迁移。
- 维护“当前实例 config 路径”上下文，支持实例级 runtime 目录解析（`data/media/cron/logs`）。
- 支持 `NANOBOT__...` 环境变量覆盖。
- 统一保存为 UTF-8 + 2 空格缩进 JSON。
- 通过 `index.ts` 提供模块级统一导出（对齐上游 `__init__.py` 语义）。

## 关键函数
- `index.ts`（统一导出入口）
- `createDefaultConfig()`
- `parseConfig()`
- `loadConfig()`
- `saveConfig()`
- `getConfigPath()/setConfigPath()`
- `getDataDir()/getRuntimeSubdir()/getMediaDir()/getCronDir()`
- `migrateLegacyConfig()`
- `applyEnvOverrides()`

## Keywords
config schema, zod, migration, env override, config loader, context window tokens, forced provider, ollama, byteplus, volcengine coding plan, wecom, telegram group policy, discord group policy, feishu reply, qq markdown, web search config, mcp enabled tools, instance runtime paths, azure openai, reasoning effort
