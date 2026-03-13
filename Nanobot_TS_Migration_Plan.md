# NanoBot（HKUDS/nanobot）TypeScript 迁移结果计划（1:1 对齐基线）

更新时间：2026-03-13

## 0. 计划定位
本文件是本项目唯一迁移执行基线，目标是将 `HKUDS/nanobot` 做到模块与文件命名的 1:1 对齐，并在此基础上实现运行语义一致。

本计划只关注最终结果，不记录历史阶段完成过程。

## 1. 固定输入
1. 上游仓库：`HKUDS/nanobot`
2. 基线 commit：`62a2e7174886c173e60643a1d063da1127de2ef0`
3. 技术栈：Node.js 22.x + TypeScript strict + Linux/Docker
4. Provider 路线：原生 SDK 优先（OpenRouter/Anthropic/Gemini Vertex）+ OpenAI-compatible 兜底
5. Qwen 固定 endpoint：`/v1/chat/completions`
6. 治理文件：
   - `migration/baseline.json`
   - `migration/file-map.yml`
   - `migration/api-compat.spec.yml`

## 2. 最终目标状态（Definition of Done）

### 2.1 文件与目录 1:1 对齐（核心目标）
1. 上游 `nanobot/`、`bridge/`、`scripts/`、`docker/`、`.github/workflows/` 中与运行时相关的文件，均需在本仓库建立对应实现或对应映射。
2. 优先保证目录层级与文件命名一一对应。
3. 若受 TS/Node 运行时限制无法同名，允许新增或拆分文件，但必须在 `migration/file-map.yml` 记录：
   - 上游路径
   - TS 对应路径
   - 差异类型（rename/split/merge/new-runtime-wrapper）
   - 差异原因（语法、运行时、依赖生态）
   - 状态（done/missing/blocked）

### 2.2 语义一致（在 1:1 基础上）
1. 配置、workspace、session、cron、gateway、provider resolve、error contract 与上游一致。
2. 通道（Telegram/Discord/Feishu/WhatsApp/DingTalk/Email）满足真实运行链路，不以 mock 代替。
3. AgentLoop、spawn/subagent、tools、媒体链路与上游行为一致。
4. Provider 语义对齐要求：
   - OpenRouter：网关优先探测（key 前缀/apiBase 关键字），并保留工具调用语义。
   - Anthropic：原生模型调用路径，不强制 OpenAI 参数映射。
   - Gemini：固定 Vertex 路径，要求 `project/location` 配置可验证。
   - fallback：原生适配器异常时，回退到 OpenAI-compatible。

### 2.3 上线准入
1. `migration/file-map.yml` 不存在未解释的 missing 条目。
2. 所有 blocking 差异清零。
3. 回归与兼容测试通过。

## 3. 强制规则

### 3.1 映射优先级规则
1. 先做文件映射，再做功能实现。
2. 未登记映射关系的新增/重构不得合并。
3. 关键路径（`agent/channels/providers/gateway/tools`）若未同名，必须给出等价关系说明。

### 3.2 差异登记规则
1. 允许差异必须是“必要差异”，不得是“实现习惯差异”。
2. 每个差异必须可追溯到具体上游文件与具体 TS 文件。
3. `missing` 条目必须带阻断级别（blocking/warning）与计划完成日期。

### 3.3 教学注释规则
1. 所有类与方法必须有中文 `/** ... */` 文档注释。
2. 关键逻辑必须补充“为什么这样做”的行内注释。
3. 文件编码固定 UTF-8。

## 4. 当前差距清单（结果视角，持续清零）
1. 仍存在部分目录与文件命名未 1:1 对齐，需要补齐映射与命名收敛。
2. 仍存在部分上游文件尚未在 TS 侧建立直接对应，需要在 `migration/file-map.yml` 显式标记 `missing` 并补计划。
3. 需要持续核对通道真实 SDK 运行语义，避免仅保持接口可用而语义偏离。
4. `nanobot/channels/matrix.py` 已补齐 typing/media/thread/markdown compat 语义；后续重点转为真实 SDK 对接与联机回归。
5. `nanobot/channels/wecom.py` 已进入配置与命名对齐，但 TypeScript 侧仍缺少等价 WebSocket SDK 接线，当前按阻断项登记。

## 5. 执行清单（按结果收敛，不按历史阶段）

### R1. 全量映射收敛
1. 逐目录对齐上游：`nanobot/`、`bridge/`、`scripts/`、`docker/`、`.github/workflows/`。
2. 在 `migration/file-map.yml` 建立文件级映射台账。
3. 对每个非 1:1 条目补充原因与收敛计划。

### R2. 语义一致性收敛
1. 对关键域执行源码级比对：`agent/channels/providers/gateway/tools`。
2. 使用真实链路验证通道收发、媒体、子代理回注。
3. 将差异收敛结果同步到 `migration/api-compat.spec.yml`。
4. Provider 专项：完成 OpenRouter/Anthropic/Gemini Vertex 聊天 + tool_calls 闭环验证。

### R3. 上线准入收敛
1. 完成 Linux 与 Docker 回归。
2. 完成飞书专项联调与至少一个对照通道联调。
3. 输出“无阻断差异”结论后进入上线测试。

## 6. 验收与验证矩阵

### 6.1 静态检查
```bash
npm run lint
npm run typecheck
```

### 6.2 测试
```bash
npm test
```
重点：`tests/compat/*`

### 6.3 回归
```bash
npm run build
npm run regression:linux
npm run regression:docker
```

### 6.4 上游漂移
```bash
npm run drift:check
```

### 6.5 通过标准
1. 命令全部返回 0。
2. `migration/file-map.yml` 的 blocking 差异为 0。
3. 无“未登记非 1:1 文件”。

## 7. 飞书联调路径（上线前必测）
1. 执行 `nanobot onboard` 生成配置。
2. 在飞书开放平台创建应用并开启机器人权限。
3. 开启长连接接收事件，配置 `appId/appSecret`。
4. 设置 `channels.feishu.enabled=true` 后启动 `nanobot channels`。
5. 在飞书会话发送文本、图片、语音三类消息并验证回包。
6. 检查日志含 `module/action/sessionId/chatId`。

## 8. 交付输出（每次变更必给）
1. 文件清单
2. 映射台账变化（新增/修改/清零项）
3. 验证命令与结论
4. 行为影响与回滚点
5. 尚未对齐项（无则写“无”）

## 9. 文档联动
1. 本文件变更后必须同步检查 `AGENTS.md` 与 `README.md` 一致性。
2. `README.md` 仅保留项目目标、准入和验证入口，不记录过程历史。
