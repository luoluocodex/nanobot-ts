import type { CronStoreRepository } from '../cron/store.js';

import { ToolRegistry } from './core/registry.js';
import type { SpawnTaskRequest, SpawnTaskResult, ToolMessageRequest } from './core/types.js';
import { CronTool } from './impl/cron.js';
import { FilesystemTool } from './impl/filesystem.js';
import { MessageTool } from './impl/message.js';
import { ShellTool } from './impl/shell.js';
import { SpawnTool } from './impl/spawn.js';
import { WebTool } from './impl/web.js';

/**
 * 创建默认工具注册表。
 */
export function createDefaultToolRegistry(options: {
  cronStore: CronStoreRepository;
  shellTimeoutSec?: number;
  fetchImpl?: typeof fetch;
  publishMessage?: (request: ToolMessageRequest) => Promise<void>;
  spawnTask?: (request: SpawnTaskRequest) => Promise<SpawnTaskResult>;
}): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(new FilesystemTool());
  registry.register(new WebTool(options.fetchImpl));
  registry.register(new CronTool());
  registry.register(new MessageTool());
  registry.register(new SpawnTool());
  const shellOptions: { timeoutSec?: number } = {};
  if (options.shellTimeoutSec !== undefined) {
    shellOptions.timeoutSec = options.shellTimeoutSec;
  }
  registry.register(new ShellTool(shellOptions));
  return registry;
}
