# src/session

## 目录职责
`session` 目录实现会话历史持久化与读取，兼容上游 JSONL 格式。

## 核心功能
- 将会话保存到 `~/.nanobot/sessions/*.jsonl`。
- 首行写入 metadata，后续按行写入消息对象。
- 提供会话加载、保存、删除、列表与历史裁剪能力。

## 关键类与类型
- `Session`
- `SessionManager`
- 类型：`SessionMessage`、`SessionSummary`

## Keywords
session manager, jsonl, conversation history, metadata line, compatibility
