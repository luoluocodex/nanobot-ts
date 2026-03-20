import { logWarn } from '../../utils/logger.js';
import type { AgentTool, ToolDefinition, ToolExecutionContext, ToolExecutionResult } from './types.js';
import { createToolError } from './errors.js';
import { validateToolParameters } from './validator.js';

/**
 * 工具注册表；用于管理工具定义与执行分发。
 */
export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  /**
   * 注册工具实现。
   */
  register(tool: AgentTool): void {
    this.tools.set(tool.name, tool);
  }

  /**
   * 返回指定工具。
   */
  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  /**
   * 返回所有工具定义（供 LLM function calling 使用）。
   */
  getDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values()).map((tool) => tool.getDefinition());
  }

  /**
   * 执行工具调用。
   */
  async execute(
    name: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const tool = this.get(name);
    if (!tool) {
      return createToolError({
        tool: name,
        code: 'TOOL_NOT_FOUND',
        type: 'tool_not_found',
        message: `Tool '${name}' is not registered`,
      });
    }

    const schema = tool.getDefinition().function.parameters;
    if (schema && typeof schema === 'object') {
      const errors = validateToolParameters(args, schema as Record<string, unknown>);
      if (errors.length > 0) {
        return createToolError({
          tool: name,
          code: 'INVALID_PARAMETERS',
          type: 'invalid_parameters',
          message: `Invalid parameters for tool '${name}': ${errors.join('; ')}`,
          details: { errors },
        });
      }
    }

    try {
      return await tool.execute(args, context);
    } catch (error) {
      if (context.abortSignal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw error;
      }
      logWarn({
        module: 'tools.registry',
        action: 'tool_execute_exception',
        sessionId: context.sessionKey,
        chatId: context.chatId,
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `tool=${name}`,
      });
      return createToolError({
        tool: name,
        code: 'TOOL_EXECUTION_EXCEPTION',
        type: 'tool_execution_exception',
        message: error instanceof Error ? error.message : 'Unknown tool execution error',
      });
    }
  }
}
