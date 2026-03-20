import type { CronStoreRepository } from '../cron/store.js';
import type { NanobotConfig } from '../config/schema.js';

import { ToolRegistry } from './core/registry.js';
import type { SpawnTaskRequest, SpawnTaskResult, ToolMessageRequest } from './core/types.js';
import { CronTool } from './impl/cron.js';
import { FilesystemTool } from './impl/filesystem.js';
import { registerMcpTools, type McpConnectedServerMap } from './impl/mcp.js';
import { MessageTool } from './impl/message.js';
import { ShellTool } from './impl/shell.js';
import { SpawnTool } from './impl/spawn.js';
import { WebFetchTool, WebSearchTool } from './impl/web.js';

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
  filesystemExtraAllowedDirs?: string[];
  webSearchConfig?: NanobotConfig['tools']['web']['search'];
  webProxy?: string | null;
}): ToolRegistry {
  const registry = new ToolRegistry();
  const filesystemOptions: ConstructorParameters<typeof FilesystemTool>[0] = {};
  if (options.filesystemExtraAllowedDirs) {
    filesystemOptions.extraAllowedDirs = options.filesystemExtraAllowedDirs;
  }
  registry.register(new FilesystemTool(filesystemOptions));

  const webSearchOptions: ConstructorParameters<typeof WebSearchTool>[0] = {};
  if (options.fetchImpl) {
    webSearchOptions.fetchImpl = options.fetchImpl;
  }
  if (options.webSearchConfig) {
    webSearchOptions.config = options.webSearchConfig;
  }
  if (options.webProxy !== undefined) {
    webSearchOptions.proxy = options.webProxy;
  }
  registry.register(new WebSearchTool(webSearchOptions));

  const webFetchOptions: ConstructorParameters<typeof WebFetchTool>[0] = {};
  if (options.fetchImpl) {
    webFetchOptions.fetchImpl = options.fetchImpl;
  }
  if (options.webProxy !== undefined) {
    webFetchOptions.proxy = options.webProxy;
  }
  registry.register(new WebFetchTool(webFetchOptions));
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
