# src/providers/adapters

## 目录职责
本目录实现各 Provider 的具体 SDK 适配器，并统一输出 NanoBot 内部的聊天结果结构。

## 核心功能
- 定义统一 adapter 基类与 `generateText` 映射逻辑，并把命名函数 `toolChoice` 映射到各 SDK。
- 实现 OpenRouter / Anthropic / Gemini Vertex / Volcengine / Azure OpenAI / OpenAI Codex 原生适配。
- `VolcengineAdapter` 通过 OpenAI Node SDK 直连方舟兼容端点，并回填统一结果结构。
- `AzureOpenAIAdapter`、`OpenAICompatAdapter` 会透传命名函数 `tool_choice`。
- adapter 归一化 `tool_calls` 时保留 provider-specific 字段，避免兼容网关丢语义。
- 实现 OpenAI-compatible 兜底适配。

## 关键类
- `BaseProviderAdapter`
- `OpenRouterAdapter`
- `AnthropicAdapter`
- `GeminiVertexAdapter`
- `VolcengineAdapter`
- `AzureOpenAIAdapter`
- `OpenAICodexAdapter`
- `OpenAICompatAdapter`

## Keywords
adapter, provider sdk, openrouter, anthropic, gemini vertex, volcengine, azure openai, openai codex, named tool choice, openai compatible
