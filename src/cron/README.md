# src/cron

## 目录职责
`cron` 目录实现定时任务持久化与基础任务管理。

## 核心功能
- 对齐上游 `~/.nanobot/cron/jobs.json` 存储结构。
- 提供任务加载、保存、增删、启停与列表能力。
- 统一维护 `schedule/payload/state` 字段模型。

## 关键类与函数
- `CronStoreRepository`
- `createEmptyCronStore()`
- 类型：`CronJob`、`CronSchedule`、`CronPayload`、`CronJobState`、`CronStore`

## Keywords
cron, jobs.json, scheduler store, recurring tasks, compatibility
