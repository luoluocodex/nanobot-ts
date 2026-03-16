import path from 'node:path';

import { getChannelRegistryEntries } from '../channels/registry.js';
import { loadConfig, saveConfig } from '../config/loader.js';
import { type NanobotConfig } from '../config/schema.js';
import { ensureDir, pathExists, writeUtf8File } from '../utils/fs.js';
import { expandHomePath, resolveConfigPath, resolveWorkspacePath, type PathResolveOptions } from '../utils/paths.js';
import { HISTORY_TEMPLATE, MEMORY_TEMPLATE, WORKSPACE_FILE_TEMPLATES } from './templates.js';

/**
 * onboard 命令参数。
 */
export interface OnboardOptions extends PathResolveOptions {
  force?: boolean;
  configPath?: string;
  workspacePath?: string;
}

/**
 * onboard 执行结果。
 */
export interface OnboardResult {
  overwrittenConfig: boolean;
  createdConfig: boolean;
  configPath: string;
  workspacePath: string;
  createdWorkspaceFiles: string[];
  skippedBecauseConfigExists: boolean;
}

/**
 * 初始化配置与 workspace，保持与上游 Python 版一致的目录形态。
 */
export async function runOnboard(options: OnboardOptions = {}): Promise<OnboardResult> {
  const configPath = resolveConfigPath(options.configPath, options);
  const configExists = await pathExists(configPath);

  if (configExists && !options.force) {
    const loaded = await loadConfig(configPath, options);
    const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace, options);
    await ensureDir(workspacePath);
    return {
      overwrittenConfig: false,
      createdConfig: false,
      configPath,
      workspacePath,
      createdWorkspaceFiles: [],
      skippedBecauseConfigExists: true,
    };
  }

  const loaded = await loadConfig(configPath, options);
  const config: NanobotConfig = loaded.exists ? loaded.config : loaded.config;
  const channelConfig = config.channels as Record<string, unknown>;

  // 对齐上游 default_config 语义：为所有已注册通道补齐默认配置段。
  for (const entry of getChannelRegistryEntries()) {
    if (!(entry.name in channelConfig)) {
      channelConfig[entry.name] = entry.defaultConfig;
    }
  }

  if (options.workspacePath) {
    config.agents.defaults.workspace = expandHomePath(options.workspacePath, options);
  }

  const savedConfigPath = await saveConfig(config, configPath, options);
  const workspacePath = resolveWorkspacePath(config.agents.defaults.workspace, options);
  await ensureDir(workspacePath);

  const createdWorkspaceFiles: string[] = [];
  for (const [name, content] of Object.entries(WORKSPACE_FILE_TEMPLATES)) {
    const filePath = path.join(workspacePath, name);
    if (!(await pathExists(filePath))) {
      await writeUtf8File(filePath, content);
      createdWorkspaceFiles.push(name);
    }
  }

  const memoryDir = path.join(workspacePath, 'memory');
  await ensureDir(memoryDir);
  const memoryFile = path.join(memoryDir, 'MEMORY.md');
  if (!(await pathExists(memoryFile))) {
    await writeUtf8File(memoryFile, MEMORY_TEMPLATE);
    createdWorkspaceFiles.push('memory/MEMORY.md');
  }
  const historyFile = path.join(memoryDir, 'HISTORY.md');
  if (!(await pathExists(historyFile))) {
    await writeUtf8File(historyFile, HISTORY_TEMPLATE);
    createdWorkspaceFiles.push('memory/HISTORY.md');
  }

  return {
    overwrittenConfig: configExists && !!options.force,
    createdConfig: !configExists,
    configPath: savedConfigPath,
    workspacePath,
    createdWorkspaceFiles,
    skippedBecauseConfigExists: false,
  };
}
