# NanoBot（HKUDS/nanobot）Python → Node.js（TypeScript）迁移与长期同步方案（A 方案：OpenAI-compatible 统一协议）- 2026-02-08

> 适用前提：你使用的是开源项目 **HKUDS/nanobot** 的 fork；你不控制上游，但需要把 Python 项目迁移到 TypeScript，并在未来持续跟踪上游变更。  
> 强约束（来自你确认）：
> 1) **Telegram / Discord / Feishu / WhatsApp** 都必须支持；  
> 2) 必须支持 **OpenRouter、DashScope/Qwen、vLLM、本地网关**；  
> 3) **必须保留现有数据格式**（配置、workspace、会话/定时等持久化结构）；  
> 4) Docker 体验要与现有 Dockerfile **类似**；  
> 5) 主要运行环境：**Linux**；  
> 6) 迁移后仍需 **持续跟踪上游 Python 的新增/修改**，TS 可快速升级对齐。

---

## 0. 本文交付物（你真正需要落地的东西）

本方案不要求你控制上游仓库，也不要求把上游代码搬进来。它通过 **“基线锁定 + 变更检测 + 契约测试”** 三件套，让 TS 项目可长期跟随上游演进。

你最终会落地以下文件/目录（都在 TS 仓库里即可）：

- `migration/baseline.json`：记录 TS 当前对齐的上游版本（commit/tag），以及必须兼容的外部契约。
- `migration/file-map.yml`：模块/文件映射表（Python → TS），用于登记迁移覆盖面与进度。
- `migration/api-compat.spec.yml`：对外契约规范（哪些字段/路径/消息结构必须一致）。
- `migration/fixtures/`：从 Python 上游导出的**样例数据**（config/workspace/session/cron/ws 协议样例），用于 TS 自动化兼容测试。
- `.github/workflows/upstream-drift.yml`：CI 自动拉取上游并检测差异，确保不会“漏同步”。

> 说明：本文不再沿用你之前那份“OfficeAgent / AIProvider.json 审计”结构；因为那是另一个项目，与 nanobot 迁移无关。本文会把内容完全改为 **HKUDS/nanobot 的 TS 迁移与同步治理方案**。

---

## 1. 项目事实基线（来自 HKUDS/nanobot 的公开信息）

### 1.1 当前项目形态
- 主体是 **Python**（CLI + Agent Loop + Providers + Tools + Channels）。
- WhatsApp 通道是 **Node/TS bridge**（基于 Baileys + ws），Python 侧通过 gateway/bridge 接入。
- README 明确支持：Telegram/Discord/WhatsApp/Feishu，且 WhatsApp 需要 Node ≥ 18；并支持本地 OpenAI-compatible server（如 vLLM）等。

### 1.2 Python 侧主要第三方依赖（迁移时要对齐的能力面）
（以下按“能力类型”归类，不追求逐包逐行复刻，但要覆盖同等能力）

- CLI / 输出：`typer`、`rich`
- 配置与校验：`pydantic`、`pydantic-settings`
- LLM 统一调用：`litellm`
- 网络：`httpx[socks]`、`websockets`、`websocket-client`、`socksio`
- 网页正文抽取：`readability-lxml`
- 定时：`croniter`
- 日志：`loguru`
- Telegram：`python-telegram-bot[socks]`
- Feishu：`lark-oapi`
- Discord：Python 侧实现方式视源码而定（README 提到支持）
- WhatsApp：已有 `bridge/`（Node/TS）

---

## 2. 迁移目标定义：什么叫“功能完全一样”（避免不可验收）

因为 LLM 输出天然不稳定，“完全一样”必须用 **契约** 和 **行为覆盖** 来定义：

### 2.1 必须 100% 保持一致的内容（硬性）
1) **配置文件格式**：`~/.nanobot/config.json`（字段名、层级、默认值、容错行为）  
2) **workspace 输出结构**：文件名、目录结构、模板变量替换规则  
3) **会话/定时等持久化格式**：sessions、cron jobs 等 JSON 文件结构与路径  
4) **gateway WebSocket 协议**：事件名、payload 字段、编码规则（含错误/心跳等）  
5) **四通道“入站/出站消息结构”**：至少在内部总线层保持同结构（便于工具/Agent 复用）  
6) **Provider 选择与模型 resolve 规则**：给同一 config，应选中同样的 provider/model/baseURL/header

### 2.2 允许存在差异的内容（必须提前写进规范）
- 网页正文抽取的文本内容（`readability-lxml` vs `@mozilla/readability` 结果会不同）  
- LLM 自然语言回复内容（不可控）  
- 日志格式（可不同，但字段/关键信息应覆盖）

---

## 3. 迁移总体策略（A 方案）：Provider 全部走 OpenAI-compatible 统一协议

你已选择 **A 方案**：尽量把 OpenRouter / vLLM / 本地网关 / Qwen 都统一为 **OpenAI-compatible** 访问。

### 3.1 为什么 A 方案最适合“长期同步”
- TS 侧只维护一个核心 client（OpenAI-compatible），减少后续上游变更带来的维护面。
- Python 上游若继续通过 LiteLLM 增加 provider，你 TS 侧只要更新 registry 规则（baseURL/headers/model prefix），而无需实现新 SDK。

### 3.2 风险提示（提前规避）
- DashScope/Qwen 若你当前使用的是“非 OpenAI-compatible 的原生接口”，则 A 方案需你提供/部署一个兼容网关；否则 TS 必须写专用 provider（工作量明显上升）。  
- 不同网关对 tool_calls / streaming 的细节差异很大：TS 需要一层“归一化”。

---

## 4. TypeScript 目标工程结构（建议）

建议 TS 仓库目录：

```
nanobot-ts/
  src/
    cli/
    config/
    providers/
    agent/
    tools/
    channels/
    bus/
    session/
    cron/
    gateway/
    utils/
  migration/
    baseline.json
    file-map.yml
    api-compat.spec.yml
    fixtures/
  docker/
  .github/workflows/
```

### 4.1 TS 侧第三方库推荐（与 Python 能力对齐）
- CLI：`commander` 或 `yargs`
- 配置校验：`zod`
- 日志：`pino`
- HTTP：Node 20 `fetch`（或 `undici`）
- 代理：`proxy-agent`（统一处理 http/https/socks）
- WebSocket：`ws`
- 网页正文抽取：`jsdom` + `@mozilla/readability`
- Cron：`cron-parser`
- Telegram：`grammY` 或 `telegraf`
- Discord：`discord.js`
- Feishu：优先使用飞书官方 Node SDK（按文档选择）
- WhatsApp：优先复用/融合现有 `bridge/`（Baileys + ws）

---

## 5. “长期同步上游变更”的治理设计（你补充的关键诉求）

你说的痛点是：**上游 Python 改了/加了功能，你的 TS 也要能快速同步**。  
可执行做法：把“同步”变成流程与 CI 约束，而不是靠人记忆。

### 5.1 baseline.json（迁移基线）——必须有
**作用：** 记录 TS 当前对齐的上游版本，CI 才能知道“你对齐到哪”。

`migration/baseline.json` 建议结构：

```json
{
  "upstream": {
    "repo": "HKUDS/nanobot",
    "ref_type": "commit",
    "ref": "PUT_UPSTREAM_COMMIT_HERE",
    "captured_at": "2026-02-08"
  },
  "compat_targets": {
    "os": "linux",
    "docker_experience": "similar_to_upstream",
    "data_format": "exact"
  },
  "required": {
    "channels": ["telegram", "discord", "feishu", "whatsapp"],
    "providers": ["openrouter", "dashscope_qwen", "vllm", "local_gateway"]
  }
}
```

> 升级规则：任何一次对齐上游的新版本，**先改 baseline.json**（更新 commit/tag），再改 TS 代码。

### 5.2 file-map.yml（映射表）——保证“不会漏迁移”
**作用：** 明确 Python 哪些模块/文件已在 TS 实现，哪些还没做。  
CI 会用它校验：上游变更触及关键文件时，你是否更新了映射表/契约/测试。

示例：

```yml
- scope: config
  py_glob: nanobot/config/**
  ts_glob: src/config/**
  status: doing
  parity:
    - config.json schema keys and defaults
    - env/cli overrides

- scope: channels.whatsapp
  py_glob: nanobot/channels/whatsapp*
  ts_glob: src/channels/whatsapp/**
  status: done
  notes:
    - reuse bridge (baileys + ws)
```

### 5.3 api-compat.spec.yml（契约规范）——“必须一致”的写下来
**作用：** 防止“你以为一致，其实悄悄变了”。  
必须覆盖：config / workspace / session / cron / ws 协议 / provider resolve。

示例片段：

```yml
config:
  path: "~/.nanobot/config.json"
  must_preserve_fields: true

workspace:
  files:
    - "AGENTS.md"
    - "workspace/memory/MEMORY.md"

gateway_ws:
  events:
    - "inbound_message"
    - "outbound_message"
    - "heartbeat"
```

### 5.4 fixtures + 兼容测试（最关键的“自动验收”）
**做法：**
- 用 Python 上游对应 baseline commit 运行一次，导出：
  - `config.json` 示例（含所有 provider/channel 字段）
  - workspace 示例
  - session store 示例（如果有）
  - cron jobs 示例（如果有）
  - ws 协议样例（可用录制的 JSON event）
- 放进 `migration/fixtures/`
- TS 用 vitest/jest 做兼容测试：**必须能读取并输出同结构**

### 5.5 upstream-drift CI：自动拉上游、自动提示你要跟进什么
**核心逻辑：**
1) 读取 baseline.json 的上游 ref（A）  
2) 拉取 upstream 最新 ref（B，或你指定的目标 ref）  
3) diff A..B：只关注关键目录（config/agent/providers/channels/tools/gateway）  
4) 若有变更：要求你更新 baseline.json + file-map + fixtures（至少其中之一）  
5) 若你不更新，CI 直接失败（强制你“先登记再实现”）

---

## 6. 迁移实施路径（按阶段、可验收、可回滚）

> 原则：每个阶段都有“最小可运行产物”，避免大改崩盘。  
> 你是新手，因此更强调“可验证”和“可回滚”。

### Phase 0：TS 工程壳 + Docker 体验对齐
- 初始化 Node 20 + TS（strict）
- CLI 骨架：至少包含 `onboard / agent / gateway / channels` 命令占位
- Dockerfile：
  - entrypoint 运行 `nanobot`（TS CLI）
  - 映射 `~/.nanobot` 与 workspace 路径保持一致
  - 环境变量（代理、key）命名保持兼容

**验收：**
- `docker run ... nanobot onboard` 能生成与 Python 同结构的 workspace 与 config（字段先可空，但结构必须一致）。

### Phase 1：数据格式兼容（先把“必须一致”的打牢）
- 完成 config schema（zod）+ loader（读取 `~/.nanobot/config.json`）
- 完成 workspace 模板生成（文件名/路径一致）
- 完成 session/cron store（若上游已有）并对齐 JSON 格式
- 把 Python 导出的 fixtures 纳入 TS 单测

**验收：**
- TS 读取 `migration/fixtures/` 中所有样例不报错；并能原样写回（字段/路径一致）。

### Phase 2：Provider（OpenAI-compatible 统一 client）
- 实现 `OpenAICompatClient`：
  - chat.completions
  - tool_calls 解析归一化（字符串 JSON / object 两种 arguments）
  - streaming（如上游需要）
- 实现 `ProviderRegistry`：将 config 中的 provider 解析为：baseURL、headers、model、apiKey 来源
- 覆盖：OpenRouter / vLLM / local-gateway / Qwen（通过兼容网关）

**验收：**
- 同一份 fixtures config，TS 能成功对话并能选择正确 provider/model。

### Phase 3：AgentLoop + Tools（功能主体闭环）
- 实现 agent loop：messages → LLM → tool_calls → tool execution → tool results → LLM
- 工具按顺序迁移：filesystem → web → cron → shell（shell 默认强约束）
- 对齐：工具名、参数结构、错误返回结构（写进 spec）

**验收：**
- 用 fixtures + 固定 prompt，能稳定触发工具并产生结构化结果；工具调用序列与 Python 基本一致。

### Phase 4：四通道全部落地（telegram/discord/feishu/whatsapp）
- Telegram：grammY/telegraf
- Discord：discord.js
- Feishu：官方 Node SDK
- WhatsApp：优先融合现有 bridge（Baileys + ws）
- 统一进入 bus，再由 agent loop 处理，统一回包

**验收：**
- 四通道均能“收消息→agent→回消息”；allowFrom 等限制规则生效。

### Phase 5：回归与发布（Docker + Linux）
- Docker compose（如果上游有）对齐
- 最小监控：healthcheck、重启策略
- 文档：说明 TS 与 Python 的契约差异（允许差异点）

---

## 7. 常见问题与提前规避清单（新手必读）

1) **工具安全**：filesystem 必须限制 workspace 根目录；shell 必须限制命令、超时、输出大小。  
2) **异步并发**：多通道并发时必须按 sessionId/chatId 隔离，避免串线。  
3) **tool_calls 差异**：不同网关对 tool_calls 的结构可能不同，必须在 provider 层归一化。  
4) **代理**：要覆盖 http/https/socks；WebSocket 代理可能需要单独处理。  
5) **readability 差异**：正文内容不保证一致，规范里只要求字段结构一致。  
6) **“必须保留数据格式”**：这意味着你不能随便改 config 字段名；任何变更都要通过迁移器（并写入 spec+fixtures）。

---

## 8. Commit/里程碑建议（适合新手的拆分）

> 每个提交都做到：能跑、能测、能回滚。

1) `chore: init nanobot-ts skeleton + docker entrypoint`
2) `feat(config): load ~/.nanobot/config.json with zod + fixtures tests`
3) `feat(onboard): generate workspace templates identical to upstream`
4) `feat(provider): openai-compatible client + registry resolve`
5) `feat(agent): minimal agent loop + tool-call executor`
6) `feat(tools): filesystem + web + cron + shell (safe defaults)`
7) `feat(channels): telegram`
8) `feat(channels): discord`
9) `feat(channels): feishu`
10) `feat(channels): whatsapp (reuse bridge / merge)`
11) `ci: upstream drift detection based on baseline.json`
12) `docs: migration contracts + known differences`

---

## 9. 附：你现在需要立刻创建的三个文件（空壳也可以先建）

### 9.1 migration/baseline.json（先写占位）
- `ref` 先填你 fork 当前对齐的 upstream commit（或 tag），后续升级按流程更新。

### 9.2 migration/file-map.yml（先登记模块，不用一次全写完）
- 先登记 6 个 scope：`cli/config/providers/agent/tools/channels`

### 9.3 migration/api-compat.spec.yml（先写“必须一致”清单）
- config path + workspace files + ws events + session/cron files + provider resolve rules

---

## 10. 需要你补充的最小信息（用于把 spec 写到“可验收”）

你已选 A 方案，所以只要你确认一件事：

- **Qwen 的访问是否已有 OpenAI-compatible 网关/代理？**（即是否可通过 `.../v1/chat/completions` 调用）

如果答案是“有”，TS provider 就能完全走 OpenAI-compatible client；如果“没有”，就需要你提供目标 endpoint/鉴权方式，我们再决定是否加专用 provider（将不再是 A 方案）。

---

> 到此，这份文档把“迁移”与“长期跟踪上游”拆成可执行的工程步骤，并给出需要落地的治理文件与 CI 机制。
