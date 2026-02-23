# src/skills

## 目录职责
`skills` 目录存放内置技能文档（`SKILL.md`）与配套脚本资源，供 Agent 在运行时按需加载。

## 核心功能
- 提供可检索的技能说明（frontmatter + markdown body）。
- 支持 `SkillsLoader` 枚举与按需读取。
- 提供 tmux 等技能的辅助脚本资源。
- 内置技能包含 `cron/github/weather/summarize/tmux/clawhub/memory/skill-creator`。

## 关键文件
- `*/SKILL.md`：技能主文档。
- `tmux/scripts/*.sh`：tmux 辅助脚本。

## Keywords
skills, SKILL.md, builtin skills, progressive loading, tmux scripts
