import type { CronSchedule } from '../../cron/types.js';
import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';

function toSchedule(input: unknown): CronSchedule | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }
  const value = input as Record<string, unknown>;
  const kind = value.kind;
  if (kind !== 'at' && kind !== 'every' && kind !== 'cron') {
    return null;
  }
  return {
    kind,
    atMs: typeof value.atMs === 'number' ? value.atMs : null,
    everyMs: typeof value.everyMs === 'number' ? value.everyMs : null,
    expr: typeof value.expr === 'string' ? value.expr : null,
    tz: typeof value.tz === 'string' ? value.tz : null,
  };
}

/**
 * Cron 工具：对接 CronStoreRepository 实现任务管理。
 */
export class CronTool implements AgentTool {
  readonly name = 'cron';

  /**
   * 返回工具定义。
   */
  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: this.name,
        description: 'Manage scheduled jobs: list/add/remove/enable.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'add', 'remove', 'enable'],
            },
            includeDisabled: { type: 'boolean' },
            name: { type: 'string' },
            message: { type: 'string' },
            schedule: { type: 'object' },
            jobId: { type: 'string' },
            enabled: { type: 'boolean' },
          },
          required: ['action'],
          additionalProperties: true,
        },
      },
    };
  }

  /**
   * 执行 cron 工具动作。
   */
  async execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const action = typeof args.action === 'string' ? args.action : '';

    if (action === 'list') {
      const includeDisabled = args.includeDisabled === true;
      const jobs = await context.cronStore.listJobs(includeDisabled);
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          count: jobs.length,
          jobs,
        },
      };
    }

    if (action === 'add') {
      const name = typeof args.name === 'string' ? args.name : '';
      const message = typeof args.message === 'string' ? args.message : '';
      const schedule = toSchedule(args.schedule);
      if (!name || !message || !schedule) {
        return createToolError({
          tool: this.name,
          code: 'INVALID_ARGUMENTS',
          type: 'invalid_arguments',
          message: 'name/message/schedule are required for add',
        });
      }
      const job = await context.cronStore.addJob({
        name,
        schedule,
        message,
        deliver: args.deliver === true,
        channel: typeof args.channel === 'string' ? args.channel : null,
        to: typeof args.to === 'string' ? args.to : null,
        deleteAfterRun: args.deleteAfterRun === true,
      });
      return {
        ok: true,
        tool: this.name,
        action,
        data: { job },
      };
    }

    if (action === 'remove') {
      const jobId = typeof args.jobId === 'string' ? args.jobId : '';
      if (!jobId) {
        return createToolError({
          tool: this.name,
          code: 'INVALID_ARGUMENTS',
          type: 'invalid_arguments',
          message: 'jobId is required for remove',
        });
      }
      const removed = await context.cronStore.removeJob(jobId);
      return {
        ok: true,
        tool: this.name,
        action,
        data: { removed, jobId },
      };
    }

    if (action === 'enable') {
      const jobId = typeof args.jobId === 'string' ? args.jobId : '';
      if (!jobId) {
        return createToolError({
          tool: this.name,
          code: 'INVALID_ARGUMENTS',
          type: 'invalid_arguments',
          message: 'jobId is required for enable',
        });
      }
      const enabled = args.enabled !== false;
      const job = await context.cronStore.enableJob(jobId, enabled);
      if (!job) {
        return createToolError({
          tool: this.name,
          code: 'JOB_NOT_FOUND',
          type: 'job_not_found',
          message: `Cron job not found: ${jobId}`,
        });
      }
      return {
        ok: true,
        tool: this.name,
        action,
        data: { job },
      };
    }

    return createToolError({
      tool: this.name,
      code: 'UNSUPPORTED_ACTION',
      type: 'unsupported_action',
      message: `Unsupported cron action: ${action}`,
    });
  }
}
