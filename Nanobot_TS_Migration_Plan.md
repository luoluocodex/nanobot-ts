# NanoBot（HKUDS/nanobot）TypeScript 迁移执行计划（V2）

更新时间：2026-02-09

## 0. 文档定位
本文件是 `nanobot-ts` 的唯一迁移执行计划，按 Phase 管理实现、验证、回滚与上线准入。
所有迁移动作必须以本文件为准执行，禁止使用“建议性”语句替代执行项。

## 1. 固定输入与边界
1. 上游仓库：`HKUDS/nanobot`
2. 当前基线 commit：`cbca6297d61b71039a6b9a3b6e9090fb98b02b60`
3. Provider 路线：统一 OpenAI-compatible
4. Qwen 固定 endpoint：`/v1/chat/completions`
5. 治理文件固定为：
   - `migration/baseline.json`
   - `migration/file-map.yml`
   - `migration/api-compat.spec.yml`
6. 运行环境：Linux + Docker + Node.js 22.x

## 2. 执行原则（强约束）
1. 以上游运行语义为准，不以 mock 闭环替代真实运行链路。
2. 关键域 `channels/agent/providers/gateway/tools` 必须维持 Python -> TS 文件级映射；若命名不同，必须登记在 `migration/file-map.yml`。
3. 数据契约必须与上游一致：`config/workspace/session/cron/gateway/provider_resolve/error`。
4. 每次实现必须同步更新受影响目录的 `README.md`。
5. 每次交付必须包含：文件清单、验证命令、行为影响、未对齐项。

## 3. Phase 总览（当前执行看板）
| Phase | 名称 | 状态 | 结果 |
|---|---|---|---|
| Phase 0 | 工程壳与 Docker 对齐 | Completed | CLI/Docker 入口可用 |
| Phase 1 | 数据格式兼容 | Completed | config/workspace/session/cron 兼容 |
| Phase 2 | Provider 与统一调用 | Completed | OpenAI-compatible + registry |
| Phase 3 | AgentLoop + Tools 闭环 | Completed | tool_calls 与安全边界落地 |
| Phase 4 | 四通道接入 | Completed | Telegram/Discord/Feishu/WhatsApp 入总线 |
| Phase 5 | 发布与回归 | Completed | Linux/Docker 回归脚本落地 |
| Phase 6 | 上游功能差异补齐 | In Progress | 真实运行链路对齐与差异清零 |
| Phase 7 | 上线准入与观察 | Pending | 生产前准入检查 |

## 4. Phase 6：上游功能差异补齐（执行中）

### 4.1 执行目标
将“当前差异清单”全部转为可验证实现，达到上游运行语义等价。

### 4.2 当前差异执行清单（由 README 迁入）
1. `Feishu WebSocket` 长连接入站语义全量对齐。
2. `Telegram/Discord` 真实 SDK 入站循环与媒体下载/转写链路对齐。
3. `DingTalk/Email` 从 fallback 发送入口升级为真实运行时。
4. `Subagent` 完成结果注入改为上游等价 `system inbound announce` 语义。
5. `Gateway` 入站媒体字段从协议层贯通到通道层处理链路。

### 4.3 工作包与验收

#### WP-6A 通道真实运行链路
执行：
1. Telegram：实现 long polling 入站、真实发送、附件/语音下载。
2. Discord：实现 gateway 入站、真实发送、附件处理。
3. Feishu：实现 OpenAPI 发送 + 长连接事件入站。
4. WhatsApp：保持 bridge 入站/出站一致语义。

验收：
1. 四通道满足“收消息 -> bus -> agent -> 回消息”。
2. 通道日志字段包含 `channel/action/sessionId/chatId`。

回滚点：
1. 通道实现文件可按模块回滚（`src/channels/*.ts`）。
2. 不回滚治理文件中已登记的完成状态。

#### WP-6B 媒体链路贯通
执行：
1. Gateway 协议保留 `media` 字段并透传到 `channels/manager`。
2. 通道侧统一媒体归一化与下载接口。
3. 语音转写统一走可配置转写 provider（Groq）。

验收：
1. 文本、图片、语音三类输入均可进入 agent 处理路径。
2. 无媒体时不影响原文本链路。

回滚点：
1. `src/gateway/*` 与 `src/channels/media.ts` 可独立回滚。

#### WP-6C DingTalk/Email 真实运行时
执行：
1. DingTalk：stream 入站 + OpenAPI 出站。
2. Email：IMAP 收件 + SMTP 回发。

验收：
1. DingTalk、Email 均可完成至少一轮真实收发。
2. 无凭据时进入可观测降级（明确错误码与日志）。

回滚点：
1. `src/channels/dingtalk.ts`、`src/channels/email.ts` 独立回滚。

#### WP-6D Subagent 语义对齐
执行：
1. 拆分子代理管理器并管理生命周期。
2. 子代理完成后按 `system announce` 语义回注主代理上下文。

验收：
1. `spawn` 触发子代理后，主代理可读取结构化完成摘要并继续推理。
2. 子代理异常不污染主会话状态。

回滚点：
1. `src/agent/subagent.ts` 与 `src/agent/loop.ts` 独立回滚。

#### WP-6E 治理同步
执行：
1. 更新 `migration/file-map.yml`：补齐文件级映射与命名说明。
2. 更新 `migration/api-compat.spec.yml`：补齐媒体与通道运行时契约。
3. 更新受影响目录 `README.md`。

验收：
1. 治理文件可追溯每项差异对应实现文件与状态。

## 5. Phase 6 固定验证矩阵

### 5.1 静态检查
```bash
npm run lint
npm run typecheck
```

### 5.2 单元与兼容测试
```bash
npm test
```
重点路径：
- `tests/compat/channels.spec.ts`
- `tests/compat/gateway.spec.ts`
- `tests/compat/subagent-manager.spec.ts`
- `tests/compat/agent-loop.spec.ts`

### 5.3 Linux 与 Docker 回归
```bash
npm run build
npm run regression:linux
npm run regression:docker
```

### 5.4 上游漂移检查
```bash
npm run drift:check
```

### 5.5 Stage 通过标准
1. 所有命令返回码为 0。
2. 失败项需给出可复现命令与修复 commit。
3. 失败项未修复前不得将 Phase 状态改为 Completed。

## 6. 上线测试路径（含飞书）

### 6.1 预置配置
1. 执行 `nanobot onboard` 生成 `~/.nanobot/config.json`。
2. 配置 provider（OpenAI-compatible）与目标模型。
3. 配置通道凭据（至少 Feishu + 一个对照通道）。

### 6.2 飞书联调路径
1. 在飞书开放平台创建应用并开启机器人权限。
2. 开启“长连接接收事件”，填入 `appId/appSecret`。
3. 在 `~/.nanobot/config.json` 配置：`channels.feishu.enabled=true`。
4. 启动：`nanobot channels`（或容器命令等价入口）。
5. 在飞书会话发送文本、图片、语音各一条，确认均能回包。
6. 验证日志中存在 `feishu inbound/outbound` 与会话 ID。

### 6.3 对照通道回归
1. Telegram 或 Discord 任选其一执行同样三类消息回归。
2. 确认 gateway 入站媒体事件可在日志中追踪。

## 7. Phase 7：上线准入（待执行）
执行条件：Phase 6 全部工作包通过。

准入动作：
1. 运行 24 小时稳定性观察（无崩溃、无会话串线）。
2. 执行容器重启恢复验证（会话与 cron 状态可恢复）。
3. 输出上线报告：通过项/风险项/回滚指令。

## 8. 交付与提交规范
1. 每完成一个可验收工作包提交一次 commit。
2. commit message 模板：`feat(phase6): <module> <action>`。
3. 交付报告固定五项：
   - 文件清单
   - 关键改动
   - 验证命令与结论
   - 行为影响与回滚点
   - 尚未对齐项（无则写“无”）

## 9. 文档联动规则
1. 本文件变更后，必须同步检查 `AGENTS.md` 与 `README.md` 的引用一致性。
2. `README.md` 仅保留基线与测试入口，不再维护“当前差异清单”。
3. “当前差异清单”只在本文件 `4.2` 维护。
