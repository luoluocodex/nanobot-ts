# src/utils

## 目录职责
`utils` 目录提供跨模块复用的基础能力：文件、路径、日志。

## 核心功能
- `fs.ts`：目录/文件读写与权限辅助。
- `paths.ts`：`~/.nanobot` 相关路径解析。
- `helpers.ts`：对齐上游 `utils/helpers.py` 的常用工具函数（日期、字符串、安全文件名、会话键解析等）。
- `logger.ts`：英文 ASCII 结构化日志输出，默认附带 `source=文件:行号` 定位字段（可通过 `NANOBOT_LOG_SOURCE=0` 关闭）。
- `index.ts`：工具模块统一导出入口（对齐上游 `__init__.py` 语义）。

## 关键函数
- `index.ts`（统一导出入口）
- `ensureDir()`、`pathExists()`
- `resolveConfigPath()`、`resolveWorkspacePath()`、`resolveSessionsDir()`、`resolveCronStorePath()`
- `todayDate()`、`timestamp()`、`truncateString()`、`safeFilename()`、`parseSessionKey()`
- `logInfo()`、`logWarn()`、`logError()`

## Keywords
filesystem utils, path resolver, structured logging, helper functions
