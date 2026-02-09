# src/onboard

## 目录职责
`onboard` 目录负责首次初始化流程：生成配置与 workspace 模板。

## 核心功能
- 执行 `runOnboard()` 完成初始化。
- 生成 `AGENTS.md/SOUL.md/USER.md` 与 `memory/MEMORY.md` 模板。
- 支持 `--force` 覆盖配置。

## 关键函数与常量
- `runOnboard()`
- `WORKSPACE_FILE_TEMPLATES`
- `MEMORY_TEMPLATE`

## Keywords
onboard, bootstrap, workspace templates, initialization
