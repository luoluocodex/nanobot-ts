# src/heartbeat

## 目录职责
`heartbeat` 目录实现周期唤醒机制，用于按固定间隔触发 Agent 检查 `HEARTBEAT.md` 任务。

## 核心功能
- 读取 workspace 下 `HEARTBEAT.md`，识别是否存在可执行任务。
- 周期触发 Agent 检查，空任务时跳过，避免无效调用。
- 提供手动触发接口，便于调试与回归测试。

## 关键类与函数
- `HeartbeatService`
- `isHeartbeatEmpty()`
- 常量：`HEARTBEAT_PROMPT`、`HEARTBEAT_OK_TOKEN`

## Keywords
heartbeat, periodic wake-up, HEARTBEAT.md, runtime scheduler, task check
