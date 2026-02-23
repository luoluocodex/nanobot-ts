# src/skills/memory

## 目录职责
`memory` 技能定义双层记忆策略：长期事实与历史事件分层存储。

## 核心功能
- 约定 `memory/MEMORY.md` 存放长期事实并常驻上下文。
- 约定 `memory/HISTORY.md` 作为追加式事件日志，通过 grep 检索。
- 规范何时写入长期记忆，降低上下文污染风险。

## 关键文件
- `SKILL.md`

## Keywords
memory, history, long-term facts, grep, recall
