import type { CronStoreRepository } from '../cron/store.js';

import { ToolRegistry } from './core/registry.js';
import { CronTool } from './impl/cron.js';
import { FilesystemTool } from './impl/filesystem.js';
import { ShellTool } from './impl/shell.js';
import { WebTool } from './impl/web.js';

/**
 * 创建默认工具注册表。
 */
export function createDefaultToolRegistry(options: {
  cronStore: CronStoreRepository;
  shellTimeoutSec?: number;
  fetchImpl?: typeof fetch;
}): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(new FilesystemTool());
  registry.register(new WebTool(options.fetchImpl));
  registry.register(new CronTool());
  const shellOptions: { timeoutSec?: number } = {};
  if (options.shellTimeoutSec !== undefined) {
    shellOptions.timeoutSec = options.shellTimeoutSec;
  }
  registry.register(new ShellTool(shellOptions));
  return registry;
}
