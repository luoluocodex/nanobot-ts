import { randomUUID } from 'node:crypto';

import { logError, logInfo } from '../utils/logger.js';
import type { SpawnTaskRequest, SpawnTaskResult } from '../tools/index.js';

/**
 * 子代理任务执行结果。
 * 该结构用于在子任务完成后向主代理回传统一事件。
 */
export interface SubagentCompletion {
  taskId: string;
  label: string;
  task: string;
  status: 'ok' | 'error';
  result: string;
  originChannel: string;
  originChatId: string;
  sessionKey: string;
}

/**
 * 子代理管理器构造参数。
 * runTask 负责真正执行任务，onComplete 负责后置回传。
 */
export interface SubagentManagerOptions {
  runTask: (input: {
    taskId: string;
    label: string;
    task: string;
    request: SpawnTaskRequest;
  }) => Promise<string>;
  onComplete?: (completion: SubagentCompletion) => Promise<void>;
}

/**
 * 子代理管理器：负责后台任务生命周期、完成回传与并发登记。
 *
 * 设计说明：
 * 1. 该管理器不关心“任务内容如何执行”，只负责任务调度框架。
 * 2. 通过 Map 维护运行中任务，便于监控与限流扩展。
 */
export class SubagentManager {
  private readonly runTask: SubagentManagerOptions['runTask'];
  private readonly onComplete?: SubagentManagerOptions['onComplete'];
  private readonly runningTasks = new Map<string, Promise<void>>();

  /**
   * 初始化子代理管理器。
   *
   * @param options 任务执行与完成回调
   */
  constructor(options: SubagentManagerOptions) {
    this.runTask = options.runTask;
    this.onComplete = options.onComplete;
  }

  /**
   * 启动一个后台子代理任务。
   *
   * 行为约束：
   * 1. 立即返回 started 句柄，不阻塞主代理主流程。
   * 2. 任务异常会记录日志并在 finally 中清理运行态登记。
   */
  async spawn(request: SpawnTaskRequest): Promise<SpawnTaskResult> {
    const taskId = randomUUID().slice(0, 8);
    const label = request.label?.trim() || request.task.trim().slice(0, 30) || taskId;

    // 采用 executeTask + catch/finally，确保异常不会导致运行态泄漏。
    const runner = this.executeTask(taskId, label, request)
      .catch((error) => {
        logError({
          module: 'agent.subagent',
          action: 'task_unhandled_error',
          sessionId: request.sessionKey,
          chatId: request.originChatId,
          errorType: error instanceof Error ? error.name : 'UnknownError',
          detail: `taskId=${taskId}`,
        });
      })
      .finally(() => {
        this.runningTasks.delete(taskId);
      });

    this.runningTasks.set(taskId, runner);
    logInfo({
      module: 'agent.subagent',
      action: 'task_started',
      sessionId: request.sessionKey,
      chatId: request.originChatId,
      detail: `taskId=${taskId} label=${label}`,
    });

    return {
      taskId,
      label,
      status: 'started',
    };
  }

  /**
   * 获取当前运行中的子代理数量。
   * 该值可用于诊断与后续并发上限控制。
   */
  getRunningCount(): number {
    return this.runningTasks.size;
  }

  /**
   * 执行任务并按统一格式回传结果。
   *
   * 注意：
   * 1. runTask 抛错时会转换为 status=error，并将错误文本作为 result。
   * 2. onComplete 缺失时直接返回，适配“只后台执行不回传”的场景。
   */
  private async executeTask(taskId: string, label: string, request: SpawnTaskRequest): Promise<void> {
    let status: 'ok' | 'error' = 'ok';
    let result = '';

    try {
      result = await this.runTask({
        taskId,
        label,
        task: request.task,
        request,
      });
    } catch (error) {
      status = 'error';
      result = error instanceof Error ? error.message : 'unknown_error';
      logError({
        module: 'agent.subagent',
        action: 'task_failed',
        sessionId: request.sessionKey,
        chatId: request.originChatId,
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `taskId=${taskId}`,
      });
    }

    if (!this.onComplete) {
      return;
    }

    await this.onComplete({
      taskId,
      label,
      task: request.task,
      status,
      result,
      originChannel: request.originChannel,
      originChatId: request.originChatId,
      sessionKey: request.sessionKey,
    });
  }
}
