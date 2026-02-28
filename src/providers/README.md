# src/providers

## 目录职责
`providers` 目录负责 Provider 解析、原生 SDK 适配与统一 LLM 调用门面，向上层暴露稳定的 `chat + tool_calls` 能力。

## 核心功能
- `ProviderRegistry`：按配置和模型解析 provider，包含网关探测、模型匹配、fallback 规则。
- `ProviderFactory`：根据解析结果构建具体适配器。
- `LiteLLMProvider`：统一门面，执行“原生优先 + OpenAI-compatible 兜底”策略。
- 原生适配器：
  - `OpenRouterAdapter`
  - `AnthropicAdapter`
  - `GeminiVertexAdapter`
  - `VolcengineAdapter`（基于 OpenAI Node SDK 直连方舟兼容端点）
- OpenAI-compatible 直连 provider（示例）：`openai`、`deepseek`、`moonshot`
- 新增 Provider 映射：`custom`、`siliconflow`、`minimax`、`openaiCodex`、`githubCopilot`
- 兜底适配器：`OpenAICompatAdapter`
- `OpenAICompatClient`：保留 OpenAI-compatible HTTP 客户端实现。
- `tool_call_id` 统一收敛为短字母数字格式，降低跨 provider（含 Mistral）参数校验失败风险。

## 关键类与函数
- `ProviderRegistry`
- `ProviderFactory`
- `LiteLLMProvider`
- `OpenRouterAdapter`
- `AnthropicAdapter`
- `GeminiVertexAdapter`
- `VolcengineAdapter`
- `OpenAICompatAdapter`

## Keywords
provider registry, native sdk, openrouter, anthropic, gemini vertex, volcengine, fallback, tool_calls
