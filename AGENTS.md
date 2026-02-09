# AGENTS.md (Codex)

## 响应规则
- Always respond in Chinese

## 0. 目标（给 Codex 的执行手册）
本文件用于指导 Codex 在本仓库内进行自动化修改与交付，确保：
- 迁移工作按 `Nanobot_TS_Migration_Plan.md` 执行
- 与上游 `HKUDS/nanobot` 的外部契约保持一致
- 改动可构建、可测试、可回滚

本仓库为 **NanoBot TypeScript 迁移工程**，主要入口与约束如下：
- 迁移方案：`Nanobot_TS_Migration_Plan.md`
- 治理目录：`migration/`
- 运行环境：Linux + Docker + Node.js 22

---

## 1. 必读（开始任何改动前）
1. 先阅读 `Nanobot_TS_Migration_Plan.md`，确认当前阶段与验收口径。
2. 先读取计划文档中的 `Phase 总览` 与 `Phase 6 当前差异执行清单`，确认本次变更对应工作包。
3. 先读取 `migration/baseline.json`，确认当前锁定的上游 commit。
4. 涉及数据结构改动时，必须同步更新 `migration/api-compat.spec.yml`。
5. 涉及迁移覆盖范围改动时，必须同步更新 `migration/file-map.yml`。
6. 涉及上游同步时，必须优先执行 fixtures 导出与兼容测试。

---

## 2. 硬性约束（不得违反）

### 2.1 技术栈约束（固定）
- Node.js **22.x**
- TypeScript **strict 模式**
- 模块系统与构建配置必须在仓库内保持统一
- 默认运行环境：Linux（Docker 优先）

### 2.2 协议与数据兼容约束（固定）
- 必须兼容：`~/.nanobot/config.json` 字段与层级
- 必须兼容：workspace 文件结构与模板替换规则
- 必须兼容：session/cron 持久化格式
- 必须兼容：gateway WebSocket 事件与 payload 结构
- 必须兼容：provider resolve 结果（provider/model/baseURL/header）
- 必须兼容：错误结构（error code/type/message/details）

### 2.3 Provider 路线约束（固定）
- 采用 A 方案：统一 OpenAI-compatible
- Qwen 固定通过 `.../v1/chat/completions`
- 不新增 Qwen 私有协议调用分支

### 2.4 分层红线（固定）
- `src/config` 只负责 schema、加载、默认值与迁移，不处理网络调用
- `src/providers` 只负责模型请求与归一化，不写业务流程
- `src/agent` 只负责编排，不直接耦合通道 SDK
- `src/channels` 只负责消息接入与回包，不承载工具业务
- `src/tools` 只实现工具逻辑，不直接依赖通道层
- `src/bus` 作为统一内部消息协议入口，四通道必须先入 bus

### 2.5 安全约束（固定）
- filesystem 工具仅允许 workspace 根目录内访问
- shell 工具必须限制白名单、超时、输出大小
- 外部 HTTP/WebSocket 调用必须可配置代理并可关闭
- 多会话并发必须按 `sessionId/chatId` 隔离

### 2.6 代码质量约束（固定）
- 变更必须最小化且保持可读
- 公共接口与关键类型必须有清晰注释
- 禁止引入未使用依赖
- 日志字段必须结构化并包含关键上下文

### 2.7 日志规范（Mandatory，固定）
- 日志内容必须使用英文（ASCII），信息必须具备可搜索性与可定位性。
- 建议记录日志的位置包括：模块入口、外部依赖调用、异常捕获边界。
- 日志输出应包含稳定关键字（模块名、动作名、错误类型、上下文 ID），避免仅输出模糊自然语言。

### 2.8 注释规范（Mandatory，固定）
- 所有类与方法必须包含“XML 注释语义”的文档注释；在 TypeScript/Node.js 中统一使用 `/** ... */` TSDoc/JSDoc 形式实现等效规范。
- 关键代码必须提供注释，说明设计意图、边界条件或非显而易见的实现原因。
- 注释语言为简体中文，编码为 UTF-8，不允许出现乱码。
- 注释内容应以新人可理解为目标，避免只写缩写或上下文缺失的说明。

### 2.9 源代码目录说明规范（Mandatory，固定）
- 每一个源代码目录必须包含 `README.md` 文件。
- `README.md` 需简要说明本目录职责、核心功能及关键类，并包含可用于理解与检索的关键词。
- 所有子目录同样必须遵循该规则。
- 以源代码为“事实”，若“事实”有改动，则必须同步修改对应目录的 `README.md`。

### 2.10 上游语义与命名对齐规范（Mandatory，固定）
- 以 `HKUDS/nanobot` 运行语义为准，关键域（`channels/agent/providers/gateway/tools`）禁止长期保留“仅适配壳”实现。
- 关键模块优先采用与上游一致的文件命名（如 `telegram/discord/feishu/subagent`）；若不能同名，必须在 `migration/file-map.yml` 记录映射与原因。
- 关键链路（通道收发、媒体处理、subagent、gateway 事件）必须以真实运行路径验收，不以 mock 闭环替代。
- 任何“暂未对齐”项必须在交付说明中显式列出，不得默认视为完成。

---

## 3. 工程清单与职责边界

### 3.1 核心源码
- `src/cli`
  - 职责：命令行入口与子命令装配
- `src/config`
  - 职责：配置 schema、加载、校验、兼容迁移
- `src/providers`
  - 职责：OpenAI-compatible client、provider registry、tool_calls 归一化
- `src/agent`
  - 职责：agent loop 编排、tool call 执行调度
- `src/tools`
  - 职责：filesystem/web/cron/shell 工具实现与安全策略
- `src/channels`
  - 职责：Telegram/Discord/Feishu/WhatsApp 通道接入
- `src/bus`
  - 职责：统一入站/出站消息结构与事件分发
- `src/gateway`
  - 职责：网关协议处理、WebSocket 事件桥接
- `src/session` / `src/cron`
  - 职责：会话与定时任务持久化

### 3.2 治理与契约
- `migration/baseline.json`
  - 职责：上游 commit 锁定与兼容目标声明
- `migration/file-map.yml`
  - 职责：Python -> TS 覆盖映射与状态登记
- `migration/api-compat.spec.yml`
  - 职责：外部契约与允许差异白名单
- `migration/fixtures/`
  - 职责：上游导出的兼容样例

### 3.3 CI
- `.github/workflows/upstream-drift.yml`
  - 职责：检测上游变更并按 blocking/warning 分级

---

## 4. Codex 执行 Playbooks

### 4.1 新增/调整配置字段
- 先改 `src/config` schema 与默认值
- 同步改 `migration/api-compat.spec.yml`
- 增加 fixtures 与兼容测试
- 更新 `migration/file-map.yml` 对应 scope 状态

### 4.2 新增/调整 Provider
- 只在 `src/providers` 扩展 registry 规则
- 保持 OpenAI-compatible 路线
- 补齐 tool_calls/streaming 归一化测试
- 更新契约与 fixtures

### 4.3 新增工具或修改工具行为
- 只改 `src/tools` 与 `src/agent` 调度层
- 先定义输入/输出与错误结构，再实现
- 对 filesystem/shell 强制执行安全默认值

### 4.4 新增通道或改通道行为
- 先对齐 `src/bus` 消息结构
- 再在 `src/channels` 实现接入与回包
- 不允许通道直接调用 Provider

### 4.5 同步上游变更
- 更新 `migration/baseline.json`
- 对关键目录做差异分析并更新 `migration/file-map.yml`
- 使用 `migration/scripts/export-fixtures-for-ts.sh` 导出 fixtures 并跑兼容测试
- 最后修改业务代码
- 修改关键模块前，必须先对照上游同名文件（或映射文件）确认语义差异

### 4.6 执行当前差异清单
- “当前差异”只在 `Nanobot_TS_Migration_Plan.md` 的 `Phase 6 当前差异执行清单` 维护。
- 每次实现必须将对应差异项绑定到具体工作包与验收命令。
- 差异项未通过验证前，禁止标记 Completed。

---

## 5. 构建与验证（按阶段执行）

### Stage 0：变更前自检
- 确认改动文件是否符合职责边界
- 确认是否涉及契约变更（若是，先改 `migration/api-compat.spec.yml`）
- 检查新增/修改的类与方法是否已补齐注释，关键代码是否有必要说明
- 检查受影响源码目录及其子目录是否存在 `README.md`，并确认说明与当前实现一致
- 检查本次改动是否命中 `Phase 6 当前差异执行清单`，若命中则同步更新状态

### Stage 1：静态检查
- `npm run lint`（若脚本存在）
- `npm run typecheck`（若脚本存在）
- 执行注释完整性检查（类/方法文档注释与关键代码注释）
- 执行源码目录 `README.md` 完整性检查（目录存在性 + 内容同步）
- 执行关键模块映射检查（`migration/file-map.yml` 是否覆盖文件级映射与状态）

### Stage 2：测试
- `npm test`（若脚本存在）
- 优先运行兼容测试：`tests/compat`
- 测试前复核注释是否与实现一致，避免注释与行为偏离
- 关键对齐项需补充真实链路测试（通道发送、gateway 入站媒体、subagent 回传语义）

### Stage 3：容器验证
- `docker build` + 最小启动验证
- 核验挂载路径、入口命令、环境变量兼容性
- 发布前抽检注释完整性，确保 Stage 产物可被新成员快速理解

---

## 6. 变更交付输出要求（必须）
每次交付（一次对话/一次 PR/一次任务）必须给出：
1. 新增/修改文件清单
2. 关键改动说明
3. 验证结果（已执行命令与结论）
4. 行为影响说明（Yes/No；若 Yes，说明影响面与回滚点）
5. 与上游对齐状态（baseline 是否变化）
6. 尚未对齐项清单（若为空，明确写“无”）
