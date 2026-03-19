import type { NanobotConfig } from '../config/schema.js';
import type { OutboundMessage } from '../bus/index.js';
import type { ProviderFactory } from '../providers/provider-factory.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { ResolvedProvider } from '../providers/types.js';
import type { ToolExecutionResult } from '../tools/index.js';
import type { McpConnectedServerMap } from '../tools/index.js';
import type { SubagentManager } from './subagent.js';
import type { ContextBuilder } from './context.js';
import type { MemoryStore } from './memory.js';
import type { SkillsLoader } from './skills.js';

/**
 * AgentLoop 初始化参数。
 */
export interface AgentLoopOptions {
  config: NanobotConfig;
  workspacePath: string;
  sessionManager?: import('../session/index.js').SessionManager;
  cronStore?: import('../cron/store.js').CronStoreRepository;
  toolRegistry?: import('../tools/index.js').ToolRegistry;
  providerRegistry?: ProviderRegistry;
  providerFactory?: ProviderFactory;
  fetchImpl?: typeof fetch;
  maxToolIterations?: number;
  publishOutbound?: (message: OutboundMessage) => Promise<void>;
  subagentManager?: SubagentManager;
  mcpSessions?: McpConnectedServerMap;
  contextBuilder?: ContextBuilder;
  memoryStore?: MemoryStore;
  skillsLoader?: SkillsLoader;
}

/**
 * 单次 tool 调用执行记录。
 */
export interface AgentToolCallTrace {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  result: ToolExecutionResult;
}

/**
 * Agent 单轮执行结果。
 */
export interface AgentLoopResult {
  content: string;
  sessionKey: string;
  iterations: number;
  provider: ResolvedProvider | null;
  toolCalls: AgentToolCallTrace[];
  finishReason: string;
  suppressOutbound?: boolean;
}
