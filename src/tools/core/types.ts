import type { CronStoreRepository } from '../../cron/store.js';

/**
 * 工具执行上下文。
 */
export interface ToolExecutionContext {
  workspacePath: string;
  sessionKey: string;
  channel: string;
  chatId: string;
  cronStore: CronStoreRepository;
}

/**
 * 单个工具执行结果。
 */
export interface ToolExecutionResult {
  ok: boolean;
  tool: string;
  action?: string;
  data?: Record<string, unknown>;
  error?: {
    code: string;
    type: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

/**
 * 工具定义（用于 LLM tool schema）。
 */
export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * 工具实现接口。
 */
export interface AgentTool {
  readonly name: string;
  getDefinition(): ToolDefinition;
  execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult>;
}
