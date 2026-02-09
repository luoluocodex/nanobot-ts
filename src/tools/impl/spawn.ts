import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';

/**
 * Spawn 工具：创建后台子任务并异步回传结果。
 */
export class SpawnTool implements AgentTool {
  readonly name = 'spawn';

  /**
   * 返回工具定义。
   */
  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: this.name,
        description: 'Spawn a background subagent task and notify the user when it completes.',
        parameters: {
          type: 'object',
          properties: {
            task: { type: 'string' },
            label: { type: 'string' },
          },
          required: ['task'],
          additionalProperties: false,
        },
      },
    };
  }

  /**
   * 执行 spawn 工具。
   */
  async execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const task = typeof args.task === 'string' ? args.task.trim() : '';
    const label = typeof args.label === 'string' && args.label.trim().length > 0 ? args.label.trim() : undefined;

    if (!task) {
      return createToolError({
        tool: this.name,
        code: 'INVALID_ARGUMENTS',
        type: 'invalid_arguments',
        message: 'task is required',
      });
    }
    if (!context.spawnTask) {
      return createToolError({
        tool: this.name,
        code: 'SPAWN_HANDLER_NOT_CONFIGURED',
        type: 'spawn_handler_not_configured',
        message: 'spawn handler is not configured in current runtime',
      });
    }

    const spawnRequest: {
      task: string;
      label?: string;
      originChannel: string;
      originChatId: string;
      sessionKey: string;
    } = {
      task,
      originChannel: context.channel,
      originChatId: context.chatId,
      sessionKey: context.sessionKey,
    };
    if (label) {
      spawnRequest.label = label;
    }

    const started = await context.spawnTask(spawnRequest);
    return {
      ok: true,
      tool: this.name,
      data: {
        taskId: started.taskId,
        label: started.label,
        status: started.status,
      },
    };
  }
}
