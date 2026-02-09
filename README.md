# nanobot-ts

`HKUDS/nanobot` 的 TypeScript 迁移工程。

## 1. 项目目标（结果导向）
本项目目标是对上游 `HKUDS/nanobot` 做到：
1. 模块与文件命名尽可能 1:1 对齐。
2. 在 1:1 基础上实现运行语义一致。
3. 仅在 TS/Node 约束下允许非 1:1，并要求可追溯登记。

## 2. 运行环境
- Node.js 22.x
- Linux 优先，支持 Docker

## 3. 对齐基线与治理入口
- 上游仓库：`HKUDS/nanobot`
- 当前基线：`migration/baseline.json`
- 文件映射台账：`migration/file-map.yml`
- 契约规范：`migration/api-compat.spec.yml`
- 迁移结果计划：`Nanobot_TS_Migration_Plan.md`

## 4. 上线准入标准
1. `migration/file-map.yml` 无未解释的 non-1:1 或 missing。
2. 关键域 `agent/channels/providers/gateway/tools` 完成语义对齐。
3. 兼容测试、回归测试、容器验证通过。

## 5. 快速验证命令
```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run regression:linux
npm run regression:docker
npm run drift:check
bash tests/test_docker.sh
```

## 5.1 与 Upstream 同名场景映射测试
- `tests/upstream-mapped/tool-validation.spec.ts` 对齐上游 `tests/test_tool_validation.py`
- `tests/upstream-mapped/email-channel.spec.ts` 对齐上游 `tests/test_email_channel.py`
- `tests/test_docker.sh` 对齐上游 `tests/test_docker.sh`

## 6. 飞书联调路径（上线前必测）
1. 执行 `nanobot onboard` 生成配置。
2. 在飞书开放平台创建应用，开启机器人权限与长连接接收事件。
3. 配置 `appId/appSecret`，并设置 `channels.feishu.enabled=true`。
4. 启动 `nanobot channels`。
5. 在飞书发送文本、图片、语音消息，验证回包与日志链路。
