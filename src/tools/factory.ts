import type { CronStoreRepository } from '../cron/store.js';

import { ToolRegistry } from './core/registry.js';
import type { SpawnTaskRequest, SpawnTaskResult, ToolMessageRequest } from './core/types.js';
import { CronTool } from './impl/cron.js';
import { FilesystemTool } from './impl/filesystem.js';
import { registerMcpTools, type McpConnectedServerMap } from './impl/mcp.js';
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
  shellPathAppend?: string;
  fetchImpl?: typeof fetch;
  publishMessage?: (request: ToolMessageRequest) => Promise<void>;
  spawnTask?: (request: SpawnTaskRequest) => Promise<SpawnTaskResult>;
  mcpServers?: Record<string, unknown>;
  mcpSessions?: McpConnectedServerMap;
}): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(new FilesystemTool());
  registry.register(new WebTool(options.fetchImpl));
  registry.register(new CronTool());
  registry.register(new MessageTool());
  registry.register(new SpawnTool());
  const shellOptions: { timeoutSec?: number; pathAppend?: string } = {};
  if (options.shellTimeoutSec !== undefined) {
    shellOptions.timeoutSec = options.shellTimeoutSec;
  }
  if (options.shellPathAppend && options.shellPathAppend.trim().length > 0) {
    shellOptions.pathAppend = options.shellPathAppend;
  }
  registry.register(new ShellTool(shellOptions));
  const mcpOptions: Parameters<typeof registerMcpTools>[0] = {};
  if (options.mcpServers) {
    mcpOptions.servers = options.mcpServers;
  }
  if (options.mcpSessions) {
    mcpOptions.sessions = options.mcpSessions;
  }
  for (const tool of registerMcpTools(mcpOptions)) {
    registry.register(tool);
  }
  return registry;
}
