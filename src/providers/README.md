# src/providers

## 目录职责
`providers` 目录负责 Provider 解析、原生 SDK 适配与统一 LLM 调用门面，向上层暴露稳定的 `chat + tool_calls` 能力。

## 核心功能
- `ProviderRegistry`：按配置和模型解析 provider，包含网关探测、模型匹配、fallback 规则。
- `ProviderRegistry` 现支持 `agents.defaults.provider` 强制选择语义，以及本地 provider（`vllm` / `ollama`）的无 API Key 解析。
- `providers/index.ts` 保持轻量包入口，只导出 registry、transcription、OpenAI-compatible client 与 OAuth helper；`LiteLLMProvider`、`ProviderFactory`、各 adapter 需要从具体文件直接导入，以贴近上游最新 lazy package init 语义并避免一次性拉起全部后端实现。
- `ProviderFactory`：根据解析结果构建具体适配器。
- `LiteLLMProvider`：统一门面，执行“原生优先 + OpenAI-compatible 兜底”策略，并对瞬态错误执行指数退避重试。
- `LiteLLMProvider` 现支持可选 LangSmith tracing：当设置 `LANGSMITH_API_KEY` 且未显式关闭 `LANGSMITH_TRACING` 时，会尝试加载 `langsmith` 可选依赖并为真实 LLM 调用加上 traceable 包装；缺失依赖时会自动回退到普通调用。
- `LiteLLMProvider` 现支持在模型明确拒绝图片输入时，自动去掉 `image_url` 内容块并重试一次，尽量保持会话继续完成。
- `LiteLLMProvider` 会在非瞬态图片输入错误时自动改写为文本占位，优先使用 `_meta.path` 生成 `[image: path]`，否则回退到 `[image omitted]`。
- `LiteLLMProvider` 会先清洗消息中的空文本块与 `_meta` 字段，再把请求交给具体适配器。
- generation 默认值现在归属到 `LiteLLMProvider.generation`，上层 loop/memory 不再逐层透传 `temperature/maxTokens/reasoningEffort`。
- `toolChoice` 已打通到 native/openai-compatible adapter，可显式指定命名函数（如 `save_memory`）。
- 原生适配器：`AzureOpenAIAdapter`、`OpenRouterAdapter`、`AnthropicAdapter`、`GeminiVertexAdapter`、`VolcengineAdapter`、`OpenAICodexAdapter`。
- OpenAI-compatible 直连 provider（示例）：`openai`、`deepseek`、`moonshot`。
- 新增 Provider 映射：`custom`、`azureOpenai`、`siliconflow`、`minimax`、`ollama`、`openaiCodex`、`githubCopilot`、`volcengineCodingPlan`、`byteplus`、`byteplusCodingPlan`。
- 兜底适配器：`OpenAICompatAdapter`。
- `OpenAICompatClient`：保留 OpenAI-compatible HTTP 客户端实现，并透传 `reasoning_content`/`thinking_blocks`。
- `GroqTranscriptionProvider`：对齐上游 Groq Whisper 转写路径，默认 60 秒超时，并在缺 key / HTTP 失败 / 超时时返回空字符串。
- `tool_calls` 归一化时保留 provider-specific 字段，避免兼容网关丢失语义。
- `tool_call_id` 默认统一收敛为短字母数字格式；`openaiCodex` 为保持 Responses API 回放语义，会保留 `call_id|item_id` 复合 ID。
- 支持 `reasoningEffort` 透传（OpenAI-compatible 走 `reasoning_effort`，Azure 原生直连支持）。
- 向 agent 记忆归档路径暴露 prompt token 估算接口。
- OAuth token 兼容路径：`$OAUTH_CLI_KIT_TOKEN_PATH`、`~/.local/share/oauth-cli-kit/auth/codex.json`，并支持从 `~/.codex/auth.json` 自动导入。

## 关键类与函数
- `ProviderRegistry`
- `providers/index.ts`
- `ProviderFactory`
- `LiteLLMProvider`
- `AzureOpenAIAdapter`
- `OpenRouterAdapter`
- `AnthropicAdapter`
- `GeminiVertexAdapter`
- `VolcengineAdapter`
- `OpenAICodexAdapter`
- `OpenAICompatAdapter`
- `GroqTranscriptionProvider`

## Keywords
provider registry, forced provider, ollama, byteplus, native sdk, azure openai, openrouter, anthropic, gemini vertex, volcengine, coding plan, fallback, retry, transient error, image fallback, reasoning content, tool_calls, tool choice, generation defaults, langsmith, traceable, groq transcription, whisper
