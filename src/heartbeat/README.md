# src/heartbeat

## 目录职责
`heartbeat` 目录实现周期唤醒机制，用于按固定间隔触发 Agent 检查 `HEARTBEAT.md` 任务。

## 核心功能
- 读取 workspace 下 `HEARTBEAT.md`，识别是否存在可执行任务。
- 周期触发 heartbeat 检查，空任务时跳过，避免无效调用。
- Phase 1：通过 provider + 虚拟 `heartbeat` tool 决策 `skip/run`，并把当前时间注入决策 prompt。
- Phase 2：仅在 `run` 时执行 `onExecute()`；若拿到结果，再用通知评估器决定是否通过 `onNotify()` 投递结果。
- 提供手动触发接口，便于调试与回归测试。

## 关键类与函数
- `HeartbeatService`
- `isHeartbeatEmpty()`
- 常量：`HEARTBEAT_PROMPT`、`HEARTBEAT_OK_TOKEN`

## Keywords
heartbeat, periodic wake-up, HEARTBEAT.md, current time, decision tool, notification evaluator, execute notify, runtime scheduler, task check
