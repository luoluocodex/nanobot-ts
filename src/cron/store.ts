import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { getCronDir } from '../config/paths.js';
import { ensureDir, pathExists, readUtf8File, writeUtf8File } from '../utils/fs.js';
import { logWarn } from '../utils/logger.js';
import { resolveCronStorePath, type PathResolveOptions } from '../utils/paths.js';
import type { CronJob, CronPayload, CronSchedule, CronStore } from './types.js';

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

function normalizeCronJob(input: Partial<CronJob>): CronJob {
  return {
    id: input.id ?? randomUUID().slice(0, 8),
    name: input.name ?? 'unnamed',
    enabled: input.enabled ?? true,
    schedule: {
      kind: input.schedule?.kind ?? 'every',
      atMs: input.schedule?.atMs ?? null,
      everyMs: input.schedule?.everyMs ?? null,
      expr: input.schedule?.expr ?? null,
      tz: input.schedule?.tz ?? null,
    },
    payload: {
      kind: input.payload?.kind ?? 'agent_turn',
      message: input.payload?.message ?? '',
      deliver: input.payload?.deliver ?? false,
      channel: input.payload?.channel ?? null,
      to: input.payload?.to ?? null,
    },
    state: {
      nextRunAtMs: input.state?.nextRunAtMs ?? null,
      lastRunAtMs: input.state?.lastRunAtMs ?? null,
      lastStatus: input.state?.lastStatus ?? null,
      lastError: input.state?.lastError ?? null,
    },
    createdAtMs: input.createdAtMs ?? 0,
    updatedAtMs: input.updatedAtMs ?? 0,
    deleteAfterRun: input.deleteAfterRun ?? false,
  };
}

/**
 * 创建空的 Cron 持久化对象。
 */
export function createEmptyCronStore(): CronStore {
  return {
    version: 1,
    jobs: [],
  };
}

/**
 * Cron 持久化仓储；负责 jobs.json 的读写与基础操作。
 */
export class CronStoreRepository {
  private readonly storePath: string;

  /**
   * 初始化仓储实例。
   */
  constructor(storePath?: string, options?: PathResolveOptions) {
    if (storePath) {
      this.storePath = storePath;
      return;
    }
    if (options) {
      this.storePath = resolveCronStorePath(options);
      return;
    }
    this.storePath = path.join(getCronDir(), 'jobs.json');
  }

  /**
   * 获取持久化文件路径。
   */
  getStorePath(): string {
    return this.storePath;
  }

  /**
   * 从磁盘加载 Cron 持久化数据。
   */
  async load(): Promise<CronStore> {
    if (!(await pathExists(this.storePath))) {
      return createEmptyCronStore();
    }

    try {
      const content = await readUtf8File(this.storePath);
      const raw = JSON.parse(content) as Partial<CronStore>;
      const jobs = Array.isArray(raw.jobs) ? raw.jobs.map((item) => normalizeCronJob(item)) : [];
      return {
        version: typeof raw.version === 'number' ? raw.version : 1,
        jobs,
      };
    } catch (error) {
      logWarn({
        module: 'cron.store',
        action: 'load_store_fallback_empty',
        detail: `path=${this.storePath}`,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      return createEmptyCronStore();
    }
  }

  /**
   * 保存 Cron 持久化数据。
   */
  async save(store: CronStore): Promise<void> {
    await ensureDir(dirname(this.storePath));
    const normalized: CronStore = {
      version: typeof store.version === 'number' ? store.version : 1,
      jobs: Array.isArray(store.jobs) ? store.jobs.map((job) => normalizeCronJob(job)) : [],
    };
    await writeUtf8File(this.storePath, `${JSON.stringify(normalized, null, 2)}\n`);
  }

  /**
   * 列出任务；默认只返回 enabled 任务，按 nextRunAtMs 升序。
   */
  async listJobs(includeDisabled = false): Promise<CronJob[]> {
    const store = await this.load();
    const jobs = includeDisabled ? store.jobs : store.jobs.filter((job) => job.enabled);
    return jobs.sort((a, b) => (a.state.nextRunAtMs ?? Number.MAX_SAFE_INTEGER) - (b.state.nextRunAtMs ?? Number.MAX_SAFE_INTEGER));
  }

  /**
   * 新增任务并持久化。
   */
  async addJob(params: {
    name: string;
    schedule: CronSchedule;
    message: string;
    deliver?: boolean;
    channel?: string | null;
    to?: string | null;
    deleteAfterRun?: boolean;
  }): Promise<CronJob> {
    const store = await this.load();
    const createdAtMs = nowMs();

    const payload: CronPayload = {
      kind: 'agent_turn',
      message: params.message,
      deliver: params.deliver ?? false,
      channel: params.channel ?? null,
      to: params.to ?? null,
    };

    const nextRunAtMs = computeNextRunAtMs(params.schedule, createdAtMs);
    const job = normalizeCronJob({
      id: randomUUID().slice(0, 8),
      name: params.name,
      enabled: true,
      schedule: params.schedule,
      payload,
      state: {
        nextRunAtMs,
        lastRunAtMs: null,
        lastStatus: null,
        lastError: null,
      },
      createdAtMs,
      updatedAtMs: createdAtMs,
      deleteAfterRun: params.deleteAfterRun ?? false,
    });

    store.jobs.push(job);
    await this.save(store);
    return job;
  }

  /**
   * 删除任务。
   */
  async removeJob(jobId: string): Promise<boolean> {
    const store = await this.load();
    const before = store.jobs.length;
    store.jobs = store.jobs.filter((job) => job.id !== jobId);
    const removed = store.jobs.length < before;
    if (removed) {
      await this.save(store);
    }
    return removed;
  }

  /**
   * 启用或停用任务。
   */
  async enableJob(jobId: string, enabled = true): Promise<CronJob | null> {
    const store = await this.load();
    const target = store.jobs.find((job) => job.id === jobId);
    if (!target) {
      return null;
    }
    target.enabled = enabled;
    target.updatedAtMs = nowMs();
    if (enabled) {
      target.state.nextRunAtMs = computeNextRunAtMs(target.schedule, target.updatedAtMs);
    } else {
      target.state.nextRunAtMs = null;
    }
    await this.save(store);
    return target;
  }
}
