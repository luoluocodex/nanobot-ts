# src/onboard

## 目录职责
`onboard` 目录负责首次初始化流程：生成配置与 workspace 模板。

## 核心功能
- 执行 `runOnboard()` 完成初始化。
- 按通道注册表补齐内置通道与已注册插件通道的默认配置段。
- 生成 `AGENTS.md/SOUL.md/TOOLS.md/USER.md/HEARTBEAT.md` 模板。
- 生成 `memory/MEMORY.md` 与 `memory/HISTORY.md` 模板。
- 支持 `--force` 覆盖配置。

## 关键函数与常量
- `runOnboard()`
- `WORKSPACE_FILE_TEMPLATES`
- `MEMORY_TEMPLATE`
- `HISTORY_TEMPLATE`

## Keywords
onboard, bootstrap, workspace templates, channel default config, plugin defaults, initialization
