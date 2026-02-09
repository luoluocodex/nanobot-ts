/**
 * Cron 调度定义。
 */
export interface CronSchedule {
  kind: 'at' | 'every' | 'cron';
  atMs?: number | null;
  everyMs?: number | null;
  expr?: string | null;
  tz?: string | null;
}

/**
 * Cron 任务负载定义。
 */
export interface CronPayload {
  kind: 'system_event' | 'agent_turn';
  message: string;
  deliver: boolean;
  channel?: string | null;
  to?: string | null;
}

/**
 * Cron 任务运行时状态。
 */
export interface CronJobState {
  nextRunAtMs?: number | null;
  lastRunAtMs?: number | null;
  lastStatus?: 'ok' | 'error' | 'skipped' | null;
  lastError?: string | null;
}

/**
 * Cron 任务结构。
 */
export interface CronJob {
  id: string;
  name: string;
  enabled: boolean;
  schedule: CronSchedule;
  payload: CronPayload;
  state: CronJobState;
  createdAtMs: number;
  updatedAtMs: number;
  deleteAfterRun: boolean;
}

/**
 * Cron 持久化根对象。
 */
export interface CronStore {
  version: number;
  jobs: CronJob[];
}
