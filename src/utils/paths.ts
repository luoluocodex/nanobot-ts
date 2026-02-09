import os from 'node:os';
import path from 'node:path';

/**
 * 路径解析选项。
 */
export interface PathResolveOptions {
  homeDir?: string;
}

/**
 * 获取用户主目录。
 */
export function getHomeDir(options?: PathResolveOptions): string {
  return options?.homeDir ?? os.homedir();
}

/**
 * 将 `~` 开头路径展开为绝对路径。
 */
export function expandHomePath(inputPath: string, options?: PathResolveOptions): string {
  if (inputPath === '~') {
    return getHomeDir(options);
  }
  if (inputPath.startsWith('~/')) {
    return path.join(getHomeDir(options), inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

/**
 * 获取 `~/.nanobot` 数据目录路径。
 */
export function resolveDataDir(options?: PathResolveOptions): string {
  return path.join(getHomeDir(options), '.nanobot');
}

/**
 * 获取配置文件路径，默认 `~/.nanobot/config.json`。
 */
export function resolveConfigPath(configPath?: string, options?: PathResolveOptions): string {
  if (configPath) {
    return expandHomePath(configPath, options);
  }
  return path.join(resolveDataDir(options), 'config.json');
}

/**
 * 获取 workspace 路径，默认 `~/.nanobot/workspace`。
 */
export function resolveWorkspacePath(workspacePath?: string, options?: PathResolveOptions): string {
  if (workspacePath) {
    return expandHomePath(workspacePath, options);
  }
  return path.join(resolveDataDir(options), 'workspace');
}

/**
 * 获取会话持久化目录路径，默认 `~/.nanobot/sessions`。
 */
export function resolveSessionsDir(options?: PathResolveOptions): string {
  return path.join(resolveDataDir(options), 'sessions');
}

/**
 * 获取 cron 持久化文件路径，默认 `~/.nanobot/cron/jobs.json`。
 */
export function resolveCronStorePath(options?: PathResolveOptions): string {
  return path.join(resolveDataDir(options), 'cron', 'jobs.json');
}
