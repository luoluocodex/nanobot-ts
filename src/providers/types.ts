import type { NanobotConfig } from '../config/schema.js';

/**
 * Provider 配置键（显式枚举，避免被宽化为 string | number）。
 */
export type ProviderKey =
  | 'custom'
  | 'azureOpenai'
  | 'anthropic'
  | 'openai'
  | 'openaiCodex'
  | 'githubCopilot'
  | 'openrouter'
  | 'volcengine'
  | 'volcengineCodingPlan'
  | 'byteplus'
  | 'byteplusCodingPlan'
  | 'deepseek'
  | 'groq'
  | 'zhipu'
  | 'dashscope'
  | 'vllm'
  | 'gemini'
  | 'moonshot'
  | 'minimax'
  | 'ollama'
  | 'siliconflow'
  | 'aihubmix';

/**
 * Provider 运行时类型。
 *
 * 说明：
 * 1. `openai_compat` 表示走 OpenAI-compatible HTTP 路径。
 * 2. `volcengine` 表示走火山方舟原生直连适配器（非 OpenAI-compatible 兜底）。
 * 3. 其余值表示优先走原生 SDK 适配器。
 */
export type ProviderKind =
  | 'openrouter'
  | 'anthropic'
  | 'gemini_vertex'
  | 'volcengine'
  | 'azure_openai'
  | 'openai_codex'
  | 'openai_compat';

/**
 * Provider 配置条目。
 */
export interface ProviderConfigEntry {
  apiKey: string;
  apiBase?: string | null;
  extraHeaders?: Record<string, string> | null;
  [key: string]: unknown;
}

/**
 * Provider 模型级覆盖配置。
 */
export interface ProviderModelOverride {
  pattern: string;
  overrides: Record<string, unknown>;
}

/**
 * Provider 环境变量扩展配置。
 */
export interface ProviderEnvExtra {
  name: string;
  value: string;
}

/**
 * Provider 规格定义；用于 model 匹配、网关探测与模型改写规则。
 */
export interface ProviderSpec {
  name: ProviderKey;
  logicalName: string;
  providerKind: ProviderKind;
  keywords: string[];
  isGateway?: boolean;
  isLocal?: boolean;
  defaultApiBase?: string;
  detectByApiKeyPrefix?: string;
  detectByApiBaseKeyword?: string;
  litellmPrefix?: string;
  skipPrefixes?: string[];
  stripModelPrefix?: boolean;
  modelOverrides?: ProviderModelOverride[];
  envExtras?: ProviderEnvExtra[];
  isOAuth?: boolean;
}

/**
 * Provider 解析结果。
 */
export interface ResolvedProvider {
  name: string;
  logicalName: string;
  model: string;
  resolvedModel: string;
  apiKey: string;
  baseURL?: string;
  headers: Record<string, string>;
  configKey: ProviderKey;
  source: 'forced' | 'model_match' | 'gateway_detect' | 'fallback' | 'local_gateway';
  providerKind: ProviderKind;
  modelOverrides?: Record<string, unknown>;
  settings: Record<string, unknown>;
}

/**
 * Provider 级默认生成参数。
 *
 * 说明：
 * 1. 与上游 `GenerationSettings` 语义对齐。
 * 2. 当调用方未显式传递生成参数时，由 Provider 自身负责兜底。
 */
export interface GenerationSettings {
  temperature: number;
  maxTokens: number;
  reasoningEffort: string | null;
}

/**
 * OpenAI-compatible 对话消息。
 */
export interface OpenAICompatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | Array<Record<string, unknown>> | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: OpenAICompatToolCall[];
  reasoning_content?: string;
  thinking_blocks?: Array<Record<string, unknown>>;
}

/**
 * OpenAI-compatible 工具定义。
 */
export interface OpenAICompatTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

/**
 * OpenAI-compatible tool call 原始结构。
 */
export interface OpenAICompatToolCall {
  id: string;
  type: 'function';
  provider_specific_fields?: Record<string, unknown> | undefined;
  function: {
    name: string;
    arguments: string | Record<string, unknown>;
    provider_specific_fields?: Record<string, unknown> | undefined;
  };
}

/**
 * tool call 归一化结构。
 */
export interface NormalizedToolCall {
  id: string;
  name: string;
  rawArguments: string;
  arguments: Record<string, unknown>;
  providerSpecificFields?: Record<string, unknown> | undefined;
  functionProviderSpecificFields?: Record<string, unknown> | undefined;
}

/**
 * 对话请求参数。
 */
export interface OpenAICompatChatRequest {
  model: string;
  messages: OpenAICompatMessage[];
  tools?: OpenAICompatTool[];
  tool_choice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
  max_tokens?: number;
  temperature?: number;
  stream?: boolean;
  extraBody?: Record<string, unknown>;
}

/**
 * 对话返回结构（非流式）。
 */
export interface OpenAICompatChatResult {
  content: string;
  finishReason: string | null;
  toolCalls: NormalizedToolCall[];
  reasoningContent?: string | null | undefined;
  thinkingBlocks?: Array<Record<string, unknown>> | undefined;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  } | null;
  raw: Record<string, unknown>;
}

/**
 * 流式事件块结构。
 */
export interface OpenAICompatStreamChunk {
  contentDelta: string;
  toolCallsDelta: OpenAICompatToolCall[];
  finishReason: string | null;
  raw: Record<string, unknown>;
}

/**
 * 统一 Provider Adapter 的对话入参。
 */
export interface LLMChatParams {
  messages: OpenAICompatMessage[];
  tools?: OpenAICompatTool[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: string | null;
  toolChoice?: OpenAICompatChatRequest['tool_choice'];
}

/**
 * 统一 Provider Adapter 抽象接口。
 */
export interface LLMProviderAdapter {
  chat(params: LLMChatParams): Promise<OpenAICompatChatResult>;
  getDefaultModel(): string;
}

/**
 * 便捷类型：配置对象。
 */
export type ProviderConfig = NanobotConfig['providers'];
