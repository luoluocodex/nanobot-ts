# src/skills/clawhub

## 目录职责
`clawhub` 技能用于引导代理通过 ClawHub 公共注册表搜索、安装和更新技能。

## 核心功能
- 提供 `search/install/update/list` 的命令模板。
- 约束安装目录固定为 `~/.nanobot/workspace`，避免偏离工作区。
- 说明登录只在发布场景需要，降低误操作。

## 关键文件
- `SKILL.md`

## Keywords
clawhub, skill registry, install, update, workspace skills
