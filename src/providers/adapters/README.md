# src/providers/adapters

## 目录职责
本目录实现各 Provider 的具体 SDK 适配器，并统一输出 NanoBot 内部的聊天结果结构。

## 核心功能
- 定义统一 adapter 基类与 `generateText` 映射逻辑。
- 实现 OpenRouter / Anthropic / Gemini Vertex / Volcengine 原生 SDK 适配。
- 实现 OpenAI-compatible 兜底适配。

## 关键类
- `BaseProviderAdapter`
- `OpenRouterAdapter`
- `AnthropicAdapter`
- `GeminiVertexAdapter`
- `VolcengineAdapter`
- `OpenAICompatAdapter`

## Keywords
adapter, provider sdk, openrouter, anthropic, gemini vertex, volcengine, openai compatible
