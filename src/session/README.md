# src/session

## 目录职责
`session` 目录实现会话历史持久化与读取，兼容上游 JSONL 格式。

## 核心功能
- 将会话保存到 `~/.nanobot/sessions/*.jsonl`。
- 首行写入 metadata，包含 `key`、`metadata` 与 `last_consolidated`。
- 后续按行写入消息对象，保留 `tool_calls`、`tool_call_id`、`name`、`reasoning_content` 等字段。
- 提供会话加载、保存、删除、列表与“仅返回未归档历史”的裁剪能力。
- `getHistory(maxMessages = 500)` 默认只返回最近 500 条未归档消息，并自动裁掉前导非 user 片段，避免残缺 tool 回合进入模型。
- `invalidate()` 可清理内存缓存，配合 `/new` 等重置流程确保后续重新从磁盘加载。

## 关键类与类型
- `Session`
- `SessionManager`
- 类型：`SessionMessage`、`SessionSummary`

## Keywords
session manager, jsonl, conversation history, metadata line, last_consolidated, reasoning content, compatibility
