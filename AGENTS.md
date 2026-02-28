# AGENTS.md (Codex)

## 响应规则
- Always respond in Chinese

## 0. 目标
本仓库是 `HKUDS/nanobot` 的 TypeScript 迁移工程。
核心目标不是“近似可用”，而是“上游模块与文件命名 1:1 对齐 + 运行语义一致”。

主要依据文件：
- 迁移结果计划：`Nanobot_TS_Migration_Plan.md`
- 治理目录：`migration/`
- 运行环境：Linux + Docker + Node.js 22

---

## 1. 开始任何改动前（必做）
1. 先读 `Nanobot_TS_Migration_Plan.md`，确认当前目标态与差距清单。
2. 先读 `migration/baseline.json`，确认上游锁定 commit。
3. 先核对 `migration/file-map.yml`，确认本次改动对应的上游文件映射。
4. 涉及契约变更时同步更新 `migration/api-compat.spec.yml`。
5. 映射缺失时先补映射再写代码。

---

## 2. 硬性约束

### 2.1 技术栈约束
- Node.js **22.x**
- TypeScript **strict**
- Linux 优先（Docker 优先）

### 2.2 1:1 映射约束（最高优先级）
- 对齐范围覆盖上游：`nanobot/`、`bridge/`、`scripts/`、`docker/`、`.github/workflows/`。
- 优先保持目录层级与文件命名一致。
- 非 1:1（rename/split/merge/new-runtime-wrapper）必须登记到 `migration/file-map.yml`，并写明原因。
- 未登记原因的非 1:1 文件视为阻断项，不得交付。
- 上游存在而本仓库缺失的文件必须标记 `missing`，附阻断级别与计划完成时间。

### 2.3 协议与数据兼容约束
- 必须兼容：`~/.nanobot/config.json`
- 必须兼容：workspace/session/cron 持久化结构
- 必须兼容：gateway WebSocket 事件与 payload
- 必须兼容：provider resolve 与错误结构

### 2.4 Provider 约束
- Provider 路线采用“原生优先 + OpenAI-compatible 兜底”
- OpenRouter/Anthropic/Gemini(Vertex) 优先走原生 SDK 适配
- Qwen 固定 `.../v1/chat/completions`
- 不新增 Qwen 私有协议分支
- `LiteLLMProvider` 作为统一门面：负责 provider 选择、模型路由、tool_calls 归一化与 fallback 策略。

### 2.5 分层红线
- `src/config`：schema/加载/默认值/迁移
- `src/providers`：模型请求与归一化
- `src/agent`：编排，不直接耦合通道 SDK
- `src/channels`：通道接入与回包
- `src/tools`：工具逻辑与安全策略
- `src/bus`：统一消息协议入口

### 2.6 安全约束
- filesystem 仅允许 workspace 根目录
- shell 需白名单、超时、输出大小限制
- 外部 HTTP/WebSocket 支持代理与关闭
- 多会话按 `sessionId/chatId` 隔离

### 2.7 日志规范（Mandatory）
- 日志内容使用英文（ASCII）
- 日志需可搜索、可定位
- 关键字段：`module/action/errorType/sessionId/chatId`

### 2.8 注释规范（Mandatory）
- 所有类与方法必须有中文 `/** ... */` 文档注释（TSDoc/JSDoc）。
- 关键逻辑必须补充中文行内注释，说明“为什么这样做”。
- 文件编码 UTF-8，禁止乱码。
- 本项目为教学项目，注释默认按新人可理解标准编写。

### 2.9 源代码目录 README 规范（Mandatory）
- 每个源代码目录必须包含 `README.md`。
- README 需说明职责、核心功能、关键类与检索关键词。
- 代码事实变更时必须同步更新对应 README。

---

## 3. 执行 Playbook

### 3.1 新增/调整配置字段
- 先改 `src/config`
- 同步改 `migration/api-compat.spec.yml`
- 增加 compat fixtures/tests
- 更新 `migration/file-map.yml`

### 3.2 新增/调整 Provider
- 只在 `src/providers` 扩展
- 保持“原生优先 + OpenAI-compatible 兜底”
- `LiteLLMProvider` 负责统一接口，不允许在 `src/agent` 直接拼接 provider 请求细节
- 补齐 tool_calls/streaming 归一化测试
- 更新契约与映射

### 3.3 新增工具或改工具行为
- 只改 `src/tools` + `src/agent`
- 先定义输入/输出/错误结构
- 强制 filesystem/shell 安全默认值

### 3.4 新增通道或改通道行为
- 先对齐 `src/bus` 消息结构
- 再改 `src/channels` 实现
- 不允许通道直接调用 provider
- 必须对照上游同名文件语义

### 3.5 同步上游变更
- 更新 `migration/baseline.json`
- 执行关键目录 diff 并更新 `migration/file-map.yml`
- 运行 `migration/scripts/export-fixtures-for-ts.sh`
- 再修改业务代码

---

## 4. 构建与验证

### Stage 0：变更前自检
- 是否符合职责边界
- 是否命中契约变更
- 是否命中 1:1 映射变更
- 注释与目录 README 是否完整

### Stage 1：静态检查
- `npm run lint`（若存在）
- `npm run typecheck`（若存在）
- 注释完整性检查
- `migration/file-map.yml` 映射完整性检查

### Stage 2：测试
- `npm test`（若存在）
- 优先 `tests/compat`
- 关键链路真实路径测试（通道、媒体、subagent）

### Stage 3：容器验证
- `docker build` + 最小启动
- 检查挂载、入口命令、环境变量兼容性

---

## 5. 交付输出（每次必给）
1. 新增/修改文件清单
2. 关键改动说明
3. 验证命令与结论
4. 行为影响与回滚点
5. baseline 是否变化
6. 尚未对齐项清单（无则写“无”）
7. 1:1 映射状态摘要（新增映射、清零缺口、剩余阻断）
8. 给出建议的 `git commit message（简体中文）`（必须包含前缀，如 `feat:`、`fix:`、`chore:` 等）
