import type { NanobotConfig } from '../config/schema.js';

/**
 * Provider 配置键（显式枚举，避免被宽化为 string | number）。
 */
export type ProviderKey =
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'deepseek'
  | 'groq'
  | 'zhipu'
  | 'dashscope'
  | 'vllm'
  | 'gemini'
  | 'moonshot'
  | 'aihubmix';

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
 * Provider 规格定义；用于 model 匹配与默认 baseURL 规则。
 */
export interface ProviderSpec {
  name: ProviderKey;
  logicalName: string;
  keywords: string[];
  isGateway?: boolean;
  isLocal?: boolean;
  defaultApiBase?: string;
  detectByApiKeyPrefix?: string;
  detectByApiBaseKeyword?: string;
}

/**
 * Provider 解析结果。
 */
export interface ResolvedProvider {
  name: string;
  logicalName: string;
  model: string;
  apiKey: string;
  baseURL: string;
  headers: Record<string, string>;
  configKey: ProviderKey;
  source: 'model_match' | 'gateway_detect' | 'fallback' | 'local_gateway';
}

/**
 * OpenAI-compatible 对话消息。
 */
export interface OpenAICompatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: OpenAICompatToolCall[];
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
  function: {
    name: string;
    arguments: string | Record<string, unknown>;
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
