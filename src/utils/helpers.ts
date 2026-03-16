import path from 'node:path';

import {
  getDataDir as getDataDirFromConfig,
  getRuntimeSubdir,
  getWorkspacePath as getWorkspacePathFromConfig,
} from '../config/paths.js';
import { ensureDir } from './fs.js';
import {
  resolveDataDir,
  resolveSessionsDir,
  resolveWorkspacePath,
  type PathResolveOptions,
} from './paths.js';

interface AssistantMessageBuildOptions {
  toolCalls?: Array<{
    id: string;
    type: 'function';
    provider_specific_fields?: Record<string, unknown> | undefined;
    function: {
      name: string;
      arguments: string | Record<string, unknown>;
      provider_specific_fields?: Record<string, unknown> | undefined;
    };
  }> | undefined;
  reasoningContent?: string | null | undefined;
  thinkingBlocks?: Array<Record<string, unknown>> | undefined;
}

interface PromptTokenEstimator {
  estimatePromptTokens?: (
    messages: Array<{ role: string; content?: unknown }>,
    tools?: unknown[],
    model?: string,
  ) => [number, string] | { tokens: number; source?: string } | null | undefined;
}

/**
 * 获取 `~/.nanobot` 数据目录，并确保目录存在。
 */
export async function getDataPath(options?: PathResolveOptions): Promise<string> {
  if (options) {
    const dataDir = resolveDataDir(options);
    await ensureDir(dataDir);
    return dataDir;
  }
  return getDataDirFromConfig();
}

/**
 * 获取 workspace 目录，并确保目录存在。
 */
export async function getWorkspacePath(
  workspace?: string,
  options?: PathResolveOptions,
): Promise<string> {
  if (options) {
    const workspacePath = resolveWorkspacePath(workspace, options);
    await ensureDir(workspacePath);
    return workspacePath;
  }
  return getWorkspacePathFromConfig(workspace);
}

/**
 * 获取会话持久化目录，并确保目录存在。
 */
export async function getSessionsPath(options?: PathResolveOptions): Promise<string> {
  if (options) {
    const sessionsDir = resolveSessionsDir(options);
    await ensureDir(sessionsDir);
    return sessionsDir;
  }
  return getRuntimeSubdir('sessions');
}

/**
 * 获取 workspace/memory 目录，并确保目录存在。
 */
export async function getMemoryPath(
  workspace?: string,
  options?: PathResolveOptions,
): Promise<string> {
  const workspacePath = await getWorkspacePath(workspace, options);
  const memoryDir = path.join(workspacePath, 'memory');
  await ensureDir(memoryDir);
  return memoryDir;
}

/**
 * 获取 workspace/skills 目录，并确保目录存在。
 */
export async function getSkillsPath(
  workspace?: string,
  options?: PathResolveOptions,
): Promise<string> {
  const workspacePath = await getWorkspacePath(workspace, options);
  const skillsDir = path.join(workspacePath, 'skills');
  await ensureDir(skillsDir);
  return skillsDir;
}

/**
 * 获取当天日期（YYYY-MM-DD）。
 */
export function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 获取当前 ISO 时间戳。
 */
export function timestamp(): string {
  return new Date().toISOString();
}

function pad2(value: number): string {
  return `${value}`.padStart(2, '0');
}

/**
 * 获取带星期与时区的当前时间字符串。
 *
 * 目标格式：
 * `2026-03-15 22:30 (Sunday) (CST)`
 */
export function currentTimeStr(date = new Date()): string {
  const weekday = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
  }).format(date);
  const tzPart =
    new Intl.DateTimeFormat('en-US', {
      timeZoneName: 'short',
    })
      .formatToParts(date)
      .find((part) => part.type === 'timeZoneName')?.value ?? 'UTC';

  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())} (${weekday}) (${tzPart})`;
}

/**
 * 截断字符串，并在超过长度时附加后缀。
 */
export function truncateString(input: string, maxLen = 100, suffix = '...'): string {
  if (maxLen <= suffix.length) {
    return input.slice(0, maxLen);
  }
  if (input.length <= maxLen) {
    return input;
  }
  return `${input.slice(0, maxLen - suffix.length)}${suffix}`;
}

/**
 * 将任意文本转换为可落盘的安全文件名。
 */
export function safeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').trim();
}

/**
 * 构造 provider-safe assistant 消息，统一保留 tool_calls 与 reasoning 字段。
 */
export function buildAssistantMessage(
  content: string | null | undefined,
  options: AssistantMessageBuildOptions = {},
): {
  role: 'assistant';
  content: string | null;
  tool_calls?: AssistantMessageBuildOptions['toolCalls'];
  reasoning_content?: string;
  thinking_blocks?: Array<Record<string, unknown>>;
} {
  const message: {
    role: 'assistant';
    content: string | null;
    tool_calls?: AssistantMessageBuildOptions['toolCalls'];
    reasoning_content?: string;
    thinking_blocks?: Array<Record<string, unknown>>;
  } = {
    role: 'assistant',
    content: content ?? '',
  };

  if (options.toolCalls && options.toolCalls.length > 0) {
    message.tool_calls = options.toolCalls;
  }
  if (typeof options.reasoningContent === 'string') {
    message.reasoning_content = options.reasoningContent;
  }
  if (options.thinkingBlocks && options.thinkingBlocks.length > 0) {
    message.thinking_blocks = options.thinkingBlocks;
  }

  return message;
}

function estimateTextTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function stringifyTokenPart(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 估算整条 prompt 的 token 数。
 *
 * 说明：
 * 1. 当前 TS 版本没有强绑 tokenizer 依赖，先采用长度启发式估算。
 * 2. 估算只用于触发归档阈值，不用于计费。
 */
export function estimatePromptTokens(
  messages: Array<{ role: string; content?: unknown }>,
  tools?: unknown[],
): number {
  const parts: string[] = [];
  for (const message of messages) {
    parts.push(message.role);
    parts.push(stringifyTokenPart(message.content));
  }
  if (tools && tools.length > 0) {
    parts.push(stringifyTokenPart(tools));
  }
  return estimateTextTokens(parts.join('\n'));
}

/**
 * 估算单条持久化消息贡献的 token 数。
 */
export function estimateMessageTokens(message: Record<string, unknown>): number {
  const parts: string[] = [];
  for (const key of ['role', 'content', 'name', 'tool_call_id', 'tool_calls', 'reasoning_content', 'thinking_blocks']) {
    if (key in message) {
      parts.push(stringifyTokenPart(message[key]));
    }
  }
  const payload = parts.join('\n').trim();
  return payload ? estimateTextTokens(payload) : 1;
}

/**
 * 先尝试调用 provider 自带计数器，再回退到本地启发式估算。
 */
export function estimatePromptTokensChain(
  provider: PromptTokenEstimator,
  messages: Array<{ role: string; content?: unknown }>,
  tools?: unknown[],
  model?: string,
): { tokens: number; source: string } {
  const counter = provider.estimatePromptTokens;
  if (typeof counter === 'function') {
    try {
      const result = counter(messages, tools, model);
      if (Array.isArray(result) && typeof result[0] === 'number') {
        return {
          tokens: Math.max(0, Math.trunc(result[0])),
          source: typeof result[1] === 'string' && result[1] ? result[1] : 'provider_counter',
        };
      }
      if (
        result &&
        typeof result === 'object' &&
        typeof (result as { tokens?: unknown }).tokens === 'number'
      ) {
        return {
          tokens: Math.max(0, Math.trunc((result as { tokens: number }).tokens)),
          source:
            typeof (result as { source?: unknown }).source === 'string' &&
            (result as { source?: string }).source
              ? (result as { source: string }).source
              : 'provider_counter',
        };
      }
    } catch {
      // provider 计数失败时静默回退到本地估算，避免影响主流程。
    }
  }

  return {
    tokens: estimatePromptTokens(messages, tools),
    source: 'heuristic',
  };
}

/**
 * 解析 `channel:chatId` 会话键；格式非法时抛错。
 */
export function parseSessionKey(key: string): [string, string] {
  const parts = key.split(':', 2);
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid session key: ${key}`);
  }
  return [parts[0], parts[1]];
}

/**
 * 安全解析会话键。
 * 若格式非法则回退到默认通道和原始 chatId。
 */
export function parseSessionKeySafe(
  key: string,
  fallbackChannel = 'cli',
): { channel: string; chatId: string } {
  try {
    const [channel, chatId] = parseSessionKey(key);
    return { channel, chatId };
  } catch {
    return { channel: fallbackChannel, chatId: key || 'default' };
  }
}

/**
 * 对齐上游工具函数：返回数据目录路径字符串（同步版）。
 * 仅用于需要纯路径计算的场景。
 */
export function getDataPathUnsafe(options?: PathResolveOptions): string {
  if (options) {
    return resolveDataDir(options);
  }
  return getDataDirFromConfig();
}
