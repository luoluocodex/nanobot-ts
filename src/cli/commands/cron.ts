import { Command } from 'commander';

import { CronService, CronStoreRepository, type CronSchedule } from '../../cron/index.js';

/**
 * 解析正整数参数。
 */
function parsePositiveInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer: ${value}`);
  }
  return parsed;
}

/**
 * 将 CLI 参数解析为统一 CronSchedule。
 */
function resolveSchedule(options: { every?: number; cron?: string; at?: string }): CronSchedule {
  const every = typeof options.every === 'number' ? options.every : undefined;
  const cronExpr = typeof options.cron === 'string' && options.cron.trim().length > 0 ? options.cron.trim() : undefined;
  const at = typeof options.at === 'string' && options.at.trim().length > 0 ? options.at.trim() : undefined;
  const picked = [every !== undefined, cronExpr !== undefined, at !== undefined].filter(Boolean).length;
  if (picked !== 1) {
    throw new Error('Specify exactly one of --every, --cron, --at');
  }
  if (every !== undefined) {
    return {
      kind: 'every',
      everyMs: every * 1000,
    };
  }
  if (cronExpr !== undefined) {
    return {
      kind: 'cron',
      expr: cronExpr,
    };
  }
  const timestamp = new Date(at!).getTime();
  if (!Number.isFinite(timestamp)) {
    throw new Error(`Invalid ISO datetime for --at: ${at}`);
  }
  return {
    kind: 'at',
    atMs: timestamp,
  };
}

/**
 * 注册 `cron` 命令组。
 */
export function registerCronCommand(program: Command): void {
  const cron = program.command('cron').description('Manage scheduled tasks');

  cron
    .command('list')
    .description('List scheduled jobs')
    .option('-a, --all', 'Include disabled jobs', false)
    .action(async (options: { all: boolean }) => {
      const repo = new CronStoreRepository();
      const jobs = await repo.listJobs(options.all);
      if (jobs.length === 0) {
        console.log('No scheduled jobs.');
        return;
      }
      console.log('Scheduled jobs:');
      for (const job of jobs) {
        const schedule =
          job.schedule.kind === 'every'
            ? `every ${Math.floor((job.schedule.everyMs ?? 0) / 1000)}s`
            : job.schedule.kind === 'cron'
              ? job.schedule.expr ?? ''
              : 'one-time';
        const nextRun = typeof job.state.nextRunAtMs === 'number' ? new Date(job.state.nextRunAtMs).toISOString() : '-';
        const status = job.enabled ? 'enabled' : 'disabled';
        console.log(`- id=${job.id} name=${job.name} schedule="${schedule}" status=${status} next=${nextRun}`);
      }
    });

  cron
    .command('add')
    .description('Add a scheduled job')
    .requiredOption('-n, --name <name>', 'Job name')
    .requiredOption('-m, --message <content>', 'Message for agent')
    .option('-e, --every <seconds>', 'Run every N seconds', parsePositiveInteger)
    .option('-c, --cron <expr>', 'Cron expression')
    .option('--at <iso_time>', 'Run once at ISO datetime')
    .option('-d, --deliver', 'Deliver response to channel', false)
    .option('--to <chat_id>', 'Recipient for delivery')
    .option('--channel <name>', 'Delivery channel name')
    .action(
      async (options: {
        name: string;
        message: string;
        every?: number;
        cron?: string;
        at?: string;
        deliver: boolean;
        to?: string;
        channel?: string;
      }) => {
        const schedule = resolveSchedule(options);
        const repo = new CronStoreRepository();
        const job = await repo.addJob({
          name: options.name,
          schedule,
          message: options.message,
          deliver: options.deliver,
          to: options.to ?? null,
          channel: options.channel ?? null,
        });
        console.log(`Added job name="${job.name}" id=${job.id}`);
      },
    );

  cron
    .command('remove')
    .description('Remove a scheduled job')
    .argument('<job_id>', 'Job ID')
    .action(async (jobId: string) => {
      const repo = new CronStoreRepository();
      const removed = await repo.removeJob(jobId);
      if (!removed) {
        console.log(`Job not found: ${jobId}`);
        process.exitCode = 1;
        return;
      }
      console.log(`Removed job ${jobId}`);
    });

  cron
    .command('enable')
    .description('Enable or disable a scheduled job')
    .argument('<job_id>', 'Job ID')
    .option('--disable', 'Disable instead of enable', false)
    .action(async (jobId: string, options: { disable: boolean }) => {
      const repo = new CronStoreRepository();
      const job = await repo.enableJob(jobId, !options.disable);
      if (!job) {
        console.log(`Job not found: ${jobId}`);
        process.exitCode = 1;
        return;
      }
      console.log(`Job "${job.name}" ${options.disable ? 'disabled' : 'enabled'}`);
    });

  cron
    .command('run')
    .description('Manually run a scheduled job')
    .argument('<job_id>', 'Job ID')
    .option('-f, --force', 'Run even when job is disabled', false)
    .action(async (jobId: string, options: { force: boolean }) => {
      const repo = new CronStoreRepository();
      const service = new CronService({
        store: repo,
        async onJob() {
          return null;
        },
      });
      const ok = await service.runJob(jobId, options.force);
      if (!ok) {
        console.log(`Failed to run job ${jobId}`);
        process.exitCode = 1;
        return;
      }
      console.log(`Executed job ${jobId}`);
    });
}
