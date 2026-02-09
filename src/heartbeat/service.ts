import path from 'node:path';

import { pathExists, readUtf8File } from '../utils/fs.js';
import { logError, logInfo } from '../utils/logger.js';

/**
 * 默认 heartbeat 周期（30 分钟）。
 */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30 * 60 * 1000;

/**
 * heartbeat 注入到 Agent 的固定提示词。
 */
export const HEARTBEAT_PROMPT = [
  'Read HEARTBEAT.md in your workspace (if it exists).',
  'Follow any instructions or tasks listed there.',
  'If nothing needs attention, reply with just: HEARTBEAT_OK',
].join('\n');

/**
 * heartbeat 空闲结果 token。
 */
export const HEARTBEAT_OK_TOKEN = 'HEARTBEAT_OK';

function normalizeToken(input: string): string {
  return input.replace(/_/g, '').toUpperCase();
}

/**
 * 判断 HEARTBEAT.md 是否为空任务（仅标题/注释/空复选框）。
 */
export function isHeartbeatEmpty(content: string | null): boolean {
  if (!content) {
    return true;
  }
  const emptyCheckbox = new Set(['- [ ]', '* [ ]', '- [x]', '* [x]']);
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    if (line.startsWith('#') || line.startsWith('<!--') || emptyCheckbox.has(line)) {
      continue;
    }
    return false;
  }
  return true;
}

/**
 * heartbeat 回调：触发一次 Agent 检查并返回文本结果。
 */
export type HeartbeatHandler = (prompt: string) => Promise<string>;

/**
 * Heartbeat 运行时服务：周期唤醒 agent 执行 HEARTBEAT.md 任务。
 */
export class HeartbeatService {
  private readonly workspacePath: string;
  private readonly onHeartbeat: HeartbeatHandler;
  private readonly intervalMs: number;
  private readonly enabled: boolean;
  private timer: NodeJS.Timeout | null = null;
  private tickRunning = false;

  /**
   * 初始化 HeartbeatService。
   */
  constructor(options: {
    workspacePath: string;
    onHeartbeat: HeartbeatHandler;
    intervalMs?: number;
    enabled?: boolean;
  }) {
    this.workspacePath = options.workspacePath;
    this.onHeartbeat = options.onHeartbeat;
    this.intervalMs = options.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.enabled = options.enabled ?? true;
  }

  /**
   * 启动 heartbeat 循环。
   */
  async start(): Promise<void> {
    if (!this.enabled) {
      logInfo({
        module: 'heartbeat.service',
        action: 'heartbeat_disabled',
      });
      return;
    }
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    logInfo({
      module: 'heartbeat.service',
      action: 'heartbeat_started',
      detail: `intervalMs=${this.intervalMs}`,
    });
  }

  /**
   * 停止 heartbeat 循环。
   */
  stop(): void {
    if (!this.timer) {
      return;
    }
    clearInterval(this.timer);
    this.timer = null;
    logInfo({
      module: 'heartbeat.service',
      action: 'heartbeat_stopped',
    });
  }

  /**
   * 立即触发一次 heartbeat 检查。
   */
  async triggerNow(): Promise<string | null> {
    if (!this.enabled) {
      return null;
    }
    return this.tick();
  }

  /**
   * 返回 HEARTBEAT.md 绝对路径。
   */
  private getHeartbeatFilePath(): string {
    return path.join(this.workspacePath, 'HEARTBEAT.md');
  }

  /**
   * 读取 HEARTBEAT.md 文件内容。
   */
  private async readHeartbeatContent(): Promise<string | null> {
    const heartbeatPath = this.getHeartbeatFilePath();
    if (!(await pathExists(heartbeatPath))) {
      return null;
    }
    try {
      return await readUtf8File(heartbeatPath);
    } catch {
      return null;
    }
  }

  /**
   * 执行一次 heartbeat 检查。
   */
  private async tick(): Promise<string | null> {
    if (this.tickRunning) {
      return null;
    }
    this.tickRunning = true;
    try {
      const content = await this.readHeartbeatContent();
      if (isHeartbeatEmpty(content)) {
        logInfo({
          module: 'heartbeat.service',
          action: 'heartbeat_skip_empty',
        });
        return null;
      }
      logInfo({
        module: 'heartbeat.service',
        action: 'heartbeat_tick',
      });
      const response = await this.onHeartbeat(HEARTBEAT_PROMPT);
      if (normalizeToken(response).includes(normalizeToken(HEARTBEAT_OK_TOKEN))) {
        logInfo({
          module: 'heartbeat.service',
          action: 'heartbeat_ok',
        });
      } else {
        logInfo({
          module: 'heartbeat.service',
          action: 'heartbeat_task_completed',
        });
      }
      return response;
    } catch (error) {
      logError({
        module: 'heartbeat.service',
        action: 'heartbeat_tick_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      return null;
    } finally {
      this.tickRunning = false;
    }
  }
}
