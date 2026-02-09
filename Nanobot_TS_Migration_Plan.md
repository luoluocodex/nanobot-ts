# NanoBot（HKUDS/nanobot）Python -> Node.js（TypeScript）迁移与长期同步执行方案（A 方案：OpenAI-compatible 统一协议）- 2026-02-09

## 0. 已确认输入（固定）

1. Qwen 通过 OpenAI-compatible 路径接入：`/v1/chat/completions`。
2. 首个上游基线直接使用 `HKUDS/nanobot` 当前 HEAD：`cbca6297d61b71039a6b9a3b6e9090fb98b02b60`。
3. 兼容样例与行为基准以 `HKUDS/nanobot` 源代码与运行结果为准。
4. 本轮先落地三个治理文件：`migration/baseline.json`、`migration/file-map.yml`、`migration/api-compat.spec.yml`。
5. 本文档文件名固定为：`Nanobot_TS_Migration_Plan.md`。

## 1. 项目目标（固定验收口径）

目标是以上游 `HKUDS/nanobot` 为准完成 TypeScript 对齐迁移：优先保证运行语义、外部契约、关键模块映射与命名可追溯一致。

必须同时满足：

1. 通道全覆盖：Telegram / Discord / Feishu / WhatsApp。
2. Provider 全覆盖：OpenRouter / DashScope(Qwen) / vLLM / 本地网关。
3. 数据格式保持一致：配置、workspace、会话、定时任务、网关协议。
4. Docker 使用体验与上游一致（入口、挂载路径、环境变量习惯一致）。
5. 主运行环境为 Linux。
6. 后续上游变更可在 CI 中被自动检测，并强制跟进。

## 1.1 对齐策略（新增固定）

1. 以上游行为语义为第一优先级，禁止以“仅可运行”为由保留长期壳实现。
2. `channels/agent/providers/gateway/tools` 关键域必须建立 Python -> TS 一一映射关系；允许目录重组，但必须在 `migration/file-map.yml` 记录对应关系与原因。
3. 关键模块命名优先保持上游同名（如 `telegram/discord/feishu/subagent`）；若不能同名，必须在映射文件登记替代命名。
4. Phase 6 结束条件为“真实运行链路对齐”，不是“测试桩闭环”。

## 2. 上游事实基线（执行依据）

1. 上游仓库：`https://github.com/HKUDS/nanobot`
2. 首次迁移锁定基线 commit：`cbca6297d61b71039a6b9a3b6e9090fb98b02b60`
3. 上游能力模型：Python 主体 + WhatsApp Node/TS bridge。
4. 上游可用通道：Telegram / Discord / Feishu / WhatsApp。
5. 上游 Provider 访问形态：可通过 OpenAI-compatible（含本地网关/vLLM）。

## 3. 兼容契约（必须严格一致）

### 3.1 必须 100% 一致

1. `~/.nanobot/config.json` 的字段名、层级、默认值、容错行为。
2. workspace 目录结构、文件名、模板变量替换规则。
3. sessions/cron 等持久化 JSON 的路径与结构。
4. gateway WebSocket 事件名、payload 字段、错误事件、心跳规则。
5. 四通道进入内部总线后的统一消息结构。
6. Provider 解析与 model resolve 结果（同一配置得到同一 provider/model/baseURL/header）。
7. 错误契约：错误 code、error type、message 字段及可选 details 结构。

### 3.2 允许差异（已纳入规格）

1. 网页正文抽取文本内容可存在差异（Python 与 JS 解析器差异）。
2. LLM 自然语言内容可存在差异。
3. 日志文本格式可不同，但关键字段必须覆盖。

## 4. TypeScript 固定工程结构

```text
nanobot-ts/
  src/
    cli/
    config/
    bus/
    providers/
    agent/
    tools/
    channels/
    session/
    cron/
    gateway/
    utils/
  migration/
    baseline.json
    file-map.yml
    api-compat.spec.yml
    fixtures/
    scripts/
      export-fixtures-for-ts.sh
  docker/
  tests/
    compat/
  .github/workflows/
```

## 5. 固定技术路线（A 方案）

1. 所有 Provider 统一走 OpenAI-compatible 协议。
2. Qwen 固定通过 `.../v1/chat/completions` 调用，不实现原生私有协议分支。
3. TS 侧只维护 `OpenAICompatClient` + `ProviderRegistry` 两层。
4. tool_calls / streaming 差异在 provider 层归一化后再进入 agent。

## 6. 治理机制（长期同步必须执行）

### 6.1 基线锁定

每次上游对齐必须先更新 `migration/baseline.json`（commit/tag + 日期），再改业务代码。

### 6.2 映射登记

`migration/file-map.yml` 必须覆盖 `cli/config/providers/agent/tools/channels` 六大 scope，并记录状态与契约要点。

### 6.3 契约规范

`migration/api-compat.spec.yml` 必须包含：

1. config/workspace/session/cron/gateway_ws/provider_resolve。
2. 成功响应与错误响应结构。
3. 允许差异白名单。

### 6.4 固定样例导出流程

必须提供并使用 `migration/scripts/export-fixtures-for-ts.sh`：

1. 检出 `baseline.json` 指定上游 commit。
2. 运行上游最小流程，导出 config/workspace/session/cron/ws 样例。
3. 写入 `migration/fixtures/`。
4. 生成导出清单与 commit 标记，保证样例可追溯。

### 6.5 upstream-drift CI（分级阻断）

CI 固定流程：

1. 读取 baseline ref 为 A。
2. 拉取 upstream 目标 ref 为 B。
3. 仅对关键目录做 `A..B` diff：`config/agent/providers/channels/tools/gateway`。
4. 按变更级别处理：
   - `blocking`：关键协议/数据格式变更，CI 失败。
   - `warning`：非关键实现细节变更，CI 警告并创建跟进任务。
5. 出现变更时，必须同时更新以下至少一项：`baseline.json`、`file-map.yml`、`fixtures`。

## 7. 执行阶段（可运行、可验收、可回滚）

### Phase 0：工程壳与 Docker 对齐

交付：

1. Node 20 + TypeScript strict 初始化。
2. CLI 占位命令：`onboard` / `agent` / `gateway` / `channels`。
3. Docker 入口与路径映射对齐上游。

验收：

1. `docker run ... nanobot onboard` 能输出与上游同结构 workspace/config。

### Phase 1：数据格式兼容

交付：

1. `config` schema + loader。
2. workspace 模板生成器。
3. session/cron store 读写。
4. fixtures 兼容测试（读写回写一致）。

验收：

1. `tests/compat` 对 fixtures 全通过。

### Phase 2：Provider 与统一调用

交付：

1. `OpenAICompatClient`（chat + tool_calls + streaming）。
2. `ProviderRegistry`（OpenRouter/Qwen/vLLM/local gateway）。
3. provider 归一化层。

验收：

1. 同一份 fixtures config，解析出的 provider/model/baseURL/header 与上游一致。

### Phase 3：内部总线与 Agent 闭环

交付：

1. 固定内部消息总线协议（先于通道实现）。
2. agent loop：messages -> llm -> tool_calls -> tools -> llm。
3. tools：filesystem -> web -> cron -> shell。
4. shell 与 filesystem 安全边界默认启用。

验收：

1. 固定 prompt 可稳定触发工具调用并得到结构化结果。

### Phase 4：四通道接入

交付：

1. Telegram、Discord、Feishu、WhatsApp 全接入统一总线。
2. allowFrom / 会话隔离规则生效。

验收：

1. 四通道均满足“收消息 -> agent -> 回消息”。

### Phase 5：发布与回归

交付：

1. Linux + Docker 回归脚本。
2. healthcheck 与重启策略。
3. 契约差异文档（仅记录白名单差异）。

验收：

1. 发布包可在 Linux 容器稳定运行。

### Phase 6：上游功能差异补齐（以上游为准）

交付：

1. 四通道从“统一适配层验证实现”升级为“真实运行实现”（Telegram / Discord / Feishu / WhatsApp），至少完成真实收发链路；Feishu 必须支持直连客户端模式。
2. 补齐上游已有运行通道：`dingtalk`、`email`。
3. 补齐与上游对齐的 `cron` CLI 命令组（`list/add/remove/enable/run`）。
4. Agent 默认工具链补齐 `message`、`spawn` 与 `subagent manager` 路径，并保持现有安全约束。
5. 实现与上游等价的 heartbeat runtime（周期唤醒与任务检查语义一致）。
6. 补齐 Telegram/Discord 的附件与语音转写等媒体处理链路；网关入站协议需支持媒体字段并贯通到通道管理器。
7. `migration/file-map.yml` 对关键模块补齐文件级映射（含命名说明与差异说明）。

验收：

1. 按同一份 fixtures 与配置，上述差异项全部通过 `tests/compat` 与回归脚本验证。
2. `migration/file-map.yml` 与 `migration/api-compat.spec.yml` 同步更新到差异补齐后的状态。
3. 发布镜像在 Linux + Docker 下持续稳定运行，healthcheck 与重启策略通过抽检。

## 8. 安全与稳定硬约束

1. filesystem 工具只允许访问 workspace 根目录。
2. shell 工具限制命令白名单、超时、输出大小。
3. 多通道并发按 `sessionId/chatId` 隔离，禁止串线。
4. WebSocket 代理与 HTTP/SOCKS 代理分别验证。
5. 任何 config 字段变更必须提供迁移器与回滚方案。

## 8.1 日志规范（Mandatory）

1. 日志内容必须使用英文（ASCII），并具备可搜索性与可定位性。
2. 日志必须优先覆盖以下位置：模块入口、外部依赖调用、异常捕获边界。
3. 日志字段必须包含稳定关键字：模块名、动作名、错误类型、上下文 ID（sessionId/chatId/requestId）。

## 8.2 注释规范（Mandatory）

1. 所有类与方法必须具备“XML 注释语义”的文档注释；在 TypeScript/Node.js 中统一使用 `/** ... */` TSDoc/JSDoc 实现。
2. 关键代码必须提供注释，说明设计意图、边界条件或非显而易见的实现原因。
3. 注释语言固定为简体中文，文件编码固定为 UTF-8，不允许出现乱码。
4. 注释内容必须以新人可理解为目标，禁止仅写缩写或上下文缺失的描述。

## 9. 里程碑提交序列（固定执行顺序）

1. `chore: init nanobot-ts skeleton + docker entrypoint`
2. `feat(config): load ~/.nanobot/config.json with schema + fixtures tests`
3. `feat(onboard): generate upstream-compatible workspace templates`
4. `feat(provider): openai-compatible client + provider registry`
5. `feat(bus): define internal message protocol`
6. `feat(agent): agent loop + tool-call executor`
7. `feat(tools): filesystem + web + cron + shell with safety limits`
8. `feat(channels): telegram`
9. `feat(channels): discord`
10. `feat(channels): feishu`
11. `feat(channels): whatsapp (bridge integration)`
12. `ci: upstream drift detection with blocking/warning levels`
13. `docs: compatibility contracts + allowed differences`
14. `feat(parity): close upstream runtime gaps (channels/cron/heartbeat/media/subagent)`

## 9.1 构建与验证补充要求（每个 Phase 必执行）

1. 每个 Phase 在构建与验证时，必须执行注释完整性检查（类/方法文档注释与关键代码注释）。
2. 每个 Phase 在提交前，必须复核注释与实现一致，防止文档注释与代码行为偏离。

## 10. 本轮立即执行项（已确定）

1. 先完成“关键模块对齐改造”：`channels` 真实发送链路、`gateway` 媒体字段贯通、`agent/subagent` 语义收敛。
2. 同步更新 `migration/file-map.yml` 与 `migration/api-compat.spec.yml`，反映 Phase 6 的真实状态与剩余差异。
3. 完成 Linux Node 22 下 `typecheck/test/build/regression` 回归。
4. 每完成一个可验收子阶段即提交一次清晰 commit，并在提交说明中标注上游对齐范围。
