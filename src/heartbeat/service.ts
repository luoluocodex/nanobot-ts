import path from 'node:path';

import type { OpenAICompatMessage, OpenAICompatTool, OpenAICompatChatResult } from '../providers/types.js';
import { pathExists, readUtf8File } from '../utils/fs.js';
import { evaluateResponse } from '../utils/evaluator.js';
import { currentTimeStr } from '../utils/helpers.js';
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

const HEARTBEAT_TOOL: OpenAICompatTool[] = [
  {
    type: 'function',
    function: {
      name: 'heartbeat',
      description: 'Report heartbeat decision after reviewing tasks.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['skip', 'run'],
            description: 'skip = nothing to do, run = has active tasks',
          },
          tasks: {
            type: 'string',
            description: 'Natural-language summary of active tasks (required for run)',
          },
        },
        required: ['action'],
      },
    },
  },
];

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
 * heartbeat 第二阶段执行回调：将已归纳的任务喂给 AgentLoop。
 */
export type HeartbeatExecuteHandler = (tasks: string) => Promise<string>;

/**
 * heartbeat 执行完成后的通知回调。
 */
export type HeartbeatNotifyHandler = (response: string) => Promise<void>;

/**
 * Heartbeat 阶段一决策所需的最小 provider 接口。
 */
export interface HeartbeatDecisionProvider {
  chatWithRetry(params: {
    messages: OpenAICompatMessage[];
    tools?: OpenAICompatTool[];
    model?: string;
  }): Promise<OpenAICompatChatResult>;
}

/**
 * Heartbeat 运行时服务：周期唤醒 agent 执行 HEARTBEAT.md 任务。
 */
export class HeartbeatService {
  private readonly workspacePath: string;
  private readonly provider: HeartbeatDecisionProvider | null;
  private readonly model: string | null;
  private readonly onExecute: HeartbeatExecuteHandler | null;
  private readonly onNotify: HeartbeatNotifyHandler | null;
  private readonly onHeartbeat: HeartbeatHandler | null;
  private readonly intervalMs: number;
  private readonly enabled: boolean;
  private timer: NodeJS.Timeout | null = null;
  private tickRunning = false;

  /**
   * 初始化 HeartbeatService。
   */
  constructor(options: {
    workspacePath: string;
    provider?: HeartbeatDecisionProvider;
    model?: string;
    onExecute?: HeartbeatExecuteHandler;
    onNotify?: HeartbeatNotifyHandler;
    onHeartbeat?: HeartbeatHandler;
    intervalMs?: number;
    enabled?: boolean;
  }) {
    this.workspacePath = options.workspacePath;
    this.provider = options.provider ?? null;
    this.model = options.model ?? null;
    this.onExecute = options.onExecute ?? null;
    this.onNotify = options.onNotify ?? null;
    this.onHeartbeat = options.onHeartbeat ?? null;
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
    if (this.provider && this.model) {
      const content = await this.readHeartbeatContent();
      if (!content || isHeartbeatEmpty(content)) {
        return null;
      }
      const { action, tasks } = await this.decide(content);
      if (action !== 'run' || !this.onExecute) {
        return null;
      }
      return await this.onExecute(tasks);
    }
    return await this.tick();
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
   * Phase 1：让 LLM 通过虚拟 heartbeat tool 返回 skip/run 决策。
   */
  private async decide(content: string): Promise<{ action: 'skip' | 'run'; tasks: string }> {
    if (!this.provider || !this.model) {
      return { action: 'skip', tasks: '' };
    }

    const response = await this.provider.chatWithRetry({
      messages: [
        {
          role: 'system',
          content: 'You are a heartbeat agent. Call the heartbeat tool to report your decision.',
        },
        {
          role: 'user',
          content: `Current Time: ${currentTimeStr()}\n\nReview the following HEARTBEAT.md and decide whether there are active tasks.\n\n${content}`,
        },
      ],
      tools: HEARTBEAT_TOOL,
      model: this.model,
    });

    const toolCall = response.toolCalls[0];
    if (!toolCall) {
      return { action: 'skip', tasks: '' };
    }

    const action = toolCall.arguments.action === 'run' ? 'run' : 'skip';
    const tasks = typeof toolCall.arguments.tasks === 'string' ? toolCall.arguments.tasks : '';
    return { action, tasks };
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
      if (!content || isHeartbeatEmpty(content)) {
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

      if (this.provider && this.model) {
        const { action, tasks } = await this.decide(content);
        if (action !== 'run') {
          logInfo({
            module: 'heartbeat.service',
            action: 'heartbeat_ok',
          });
          return null;
        }
        if (!this.onExecute) {
          return null;
        }
        const response = await this.onExecute(tasks);
        logInfo({
          module: 'heartbeat.service',
          action: 'heartbeat_task_completed',
        });
        if (response && this.onNotify) {
          const shouldNotify = await evaluateResponse(response, tasks, this.provider, this.model);
          if (shouldNotify) {
            await this.onNotify(response);
          } else {
            logInfo({
              module: 'heartbeat.service',
              action: 'heartbeat_notification_suppressed',
            });
          }
        }
        return response;
      }

      if (!this.onHeartbeat) {
        return null;
      }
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
