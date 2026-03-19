/**
 * Provider 包入口。
 *
 * 说明：
 * 1. 对齐上游 `nanobot.providers.__init__` 的“轻量入口”语义，避免导入包入口时提前拉起所有重型后端实现。
 * 2. `LiteLLMProvider`、`ProviderFactory` 和各 adapter 需要从各自文件直接导入，这是 TS ESM 对 Python `__getattr__` 懒加载语义的必要运行时差异。
 */
export { OpenAICompatClient } from './openai-compat-client.js';
export {
  OpenAICodexFileTokenStorage,
  getOpenAICodexToken,
  loginOpenAICodexInteractive,
  resolveLegacyCodexCliAuthPath,
  resolveOpenAICodexTokenPath,
} from './openai-codex-auth.js';
export { GroqTranscriptionProvider } from './transcription.js';
export { ProviderRegistry, resolveProvider } from './registry.js';
export type {
  GenerationSettings,
  LLMChatParams,
  LLMProviderAdapter,
  OpenAICompatMessage,
  OpenAICompatTool,
  OpenAICompatToolCall,
  OpenAICompatChatRequest,
  OpenAICompatChatResult,
  OpenAICompatStreamChunk,
  NormalizedToolCall,
  ProviderConfigEntry,
  ProviderKind,
  ProviderSpec,
  ResolvedProvider,
} from './types.js';
export type {
  OpenAICodexLoginOptions,
  OpenAICodexToken,
  OpenAICodexTokenStorage,
} from './openai-codex-auth.js';
export type { GroqTranscriptionProviderOptions } from './transcription.js';
