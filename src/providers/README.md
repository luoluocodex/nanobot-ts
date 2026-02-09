# src/providers

## 目录职责
`providers` 目录实现 OpenAI-compatible 客户端与 Provider 解析注册表，用于将配置转换为可执行的模型调用参数。

## 核心功能
- 解析 Provider 选择规则（model 匹配、网关识别、本地网关识别、回退策略）。
- 统一输出 `baseURL/headers/model/logicalName`，对齐迁移契约中的 provider resolve 行为。
- 提供 `OpenAICompatClient`，支持 `chat.completions` 非流式与流式调用。
- 提供 `LiteLLMProvider` 同名语义入口（内部使用 Node 侧多 Provider SDK：`ai` + `@ai-sdk/openai-compatible`）。
- 提供 `GroqTranscriptionProvider`（对齐上游 `providers/transcription.py`）。
- 归一化 `tool_calls.arguments`（字符串 JSON / 对象 / 非法 JSON）。

## 关键类与函数
- `ProviderRegistry`
- `resolveProvider()`
- `OpenAICompatClient`
- `OpenAICompatClient.normalizeToolCalls()`
- `LiteLLMProvider`
- `GroqTranscriptionProvider`

## Keywords
openai compatible, provider registry, model resolve, tool_calls normalization, streaming, gateway
