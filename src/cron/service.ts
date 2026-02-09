import type { InboundMessage, OutboundMessage } from '../bus/index.js';
import { logError, logInfo } from '../utils/logger.js';
import { CronStoreRepository } from './store.js';
import type { CronJob, CronSchedule } from './types.js';

function nowMs(): number {
  return Date.now();
}

function computeNextRunAtMs(schedule: CronSchedule, currentMs: number): number | null {
  if (schedule.kind === 'at') {
    if (typeof schedule.atMs === 'number' && schedule.atMs > currentMs) {
      return schedule.atMs;
    }
    return null;
  }
  if (schedule.kind === 'every') {
    if (typeof schedule.everyMs === 'number' && schedule.everyMs > 0) {
      return currentMs + schedule.everyMs;
    }
    return null;
  }
  return null;
}

/**
 * Cron 任务执行回调：由上层决定如何执行 agent turn。
 */
export type CronJobHandler = (job: CronJob) => Promise<{ content?: string } | null>;

/**
 * Cron 运行时服务：对齐上游调度行为，基于 jobs.json 执行到期任务。
 */
export class CronService {
  private readonly store: CronStoreRepository;
  private readonly onJob: CronJobHandler;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  /**
   * 初始化 CronService。
   */
  constructor(options: {
    store: CronStoreRepository;
    onJob: CronJobHandler;
  }) {
    this.store = options.store;
    this.onJob = options.onJob;
  }

  /**
   * 启动调度器。
   */
  async start(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    await this.recomputeAndSave();
    this.armTimer();
    const jobs = await this.store.listJobs(true);
    logInfo({
      module: 'cron.service',
      action: 'cron_started',
      detail: `jobs=${jobs.length}`,
    });
  }

  /**
   * 停止调度器。
   */
  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * 手动运行任务。
   */
  async runJob(jobId: string, force = false): Promise<boolean> {
    const store = await this.store.load();
    const job = store.jobs.find((item) => item.id === jobId);
    if (!job) {
      return false;
    }
    if (!force && !job.enabled) {
      return false;
    }
    await this.executeJob(job, store.jobs);
    store.jobs = this.cleanupDeletedJobs(store.jobs);
    await this.store.save(store);
    this.armTimer();
    return true;
  }

  /**
   * 返回当前调度状态。
   */
  async status(): Promise<{ enabled: boolean; jobs: number; nextWakeAtMs: number | null }> {
    const jobs = await this.store.listJobs(true);
    let nextWakeAtMs: number | null = null;
    for (const job of jobs) {
      const target = job.state.nextRunAtMs;
      if (!job.enabled || typeof target !== 'number') {
        continue;
      }
      if (nextWakeAtMs === null || target < nextWakeAtMs) {
        nextWakeAtMs = target;
      }
    }
    return {
      enabled: this.running,
      jobs: jobs.length,
      nextWakeAtMs,
    };
  }

  private async recomputeAndSave(): Promise<void> {
    const store = await this.store.load();
    const current = nowMs();
    for (const job of store.jobs) {
      if (!job.enabled) {
        job.state.nextRunAtMs = null;
        continue;
      }
      job.state.nextRunAtMs = computeNextRunAtMs(job.schedule, current);
    }
    await this.store.save(store);
  }

  private armTimer(): void {
    if (!this.running) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    void this.scheduleNext();
  }

  private async scheduleNext(): Promise<void> {
    const store = await this.store.load();
    const current = nowMs();
    let minTarget: number | null = null;
    for (const job of store.jobs) {
      if (!job.enabled || typeof job.state.nextRunAtMs !== 'number') {
        continue;
      }
      if (minTarget === null || job.state.nextRunAtMs < minTarget) {
        minTarget = job.state.nextRunAtMs;
      }
    }
    if (minTarget === null) {
      return;
    }
    const delay = Math.max(0, minTarget - current);
    this.timer = setTimeout(() => {
      void this.onTimer();
    }, delay);
  }

  private async onTimer(): Promise<void> {
    if (!this.running) {
      return;
    }
    const store = await this.store.load();
    const current = nowMs();
    for (const job of store.jobs) {
      if (!job.enabled) {
        continue;
      }
      if (typeof job.state.nextRunAtMs !== 'number' || job.state.nextRunAtMs > current) {
        continue;
      }
      await this.executeJob(job, store.jobs);
    }
    store.jobs = this.cleanupDeletedJobs(store.jobs);
    await this.store.save(store);
    this.armTimer();
  }

  private cleanupDeletedJobs(jobs: CronJob[]): CronJob[] {
    return jobs.filter((item) => item.id !== '__deleted__');
  }

  private async executeJob(job: CronJob, jobs: CronJob[]): Promise<void> {
    const startedAt = nowMs();
    logInfo({
      module: 'cron.service',
      action: 'execute_job',
      detail: `jobId=${job.id} name=${job.name}`,
    });
    try {
      await this.onJob(job);
      job.state.lastStatus = 'ok';
      job.state.lastError = null;
    } catch (error) {
      job.state.lastStatus = 'error';
      job.state.lastError = error instanceof Error ? error.message : 'UnknownError';
      logError({
        module: 'cron.service',
        action: 'execute_job_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `jobId=${job.id}`,
      });
    }
    job.state.lastRunAtMs = startedAt;
    job.updatedAtMs = nowMs();
    if (job.schedule.kind === 'at') {
      if (job.deleteAfterRun) {
        // 标记删除，保存前统一清理。
        const index = jobs.findIndex((item) => item.id === job.id);
        if (index >= 0) {
          jobs[index] = { ...jobs[index]!, id: '__deleted__' };
        }
      } else {
        job.enabled = false;
        job.state.nextRunAtMs = null;
      }
      return;
    }
    job.state.nextRunAtMs = computeNextRunAtMs(job.schedule, nowMs());
  }
}

/**
 * 将 cron deliver 任务转换为 outbound message。
 */
export function toCronOutbound(job: CronJob, content: string): OutboundMessage | null {
  if (!job.payload.deliver || !job.payload.to) {
    return null;
  }
  return {
    channel: job.payload.channel ?? 'cli',
    chatId: job.payload.to,
    content,
    metadata: {
      jobId: job.id,
      source: 'cron',
    },
  };
}

/**
 * 构造 cron 执行时的入站消息。
 */
export function toCronInbound(job: CronJob): InboundMessage {
  return {
    channel: job.payload.channel ?? 'cli',
    senderId: `cron:${job.id}`,
    chatId: job.payload.to ?? 'direct',
    content: job.payload.message,
    timestamp: new Date().toISOString(),
    metadata: {
      source: 'cron',
      jobId: job.id,
    },
  };
}
